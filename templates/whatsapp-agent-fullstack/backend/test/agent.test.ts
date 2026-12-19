import { describe, it, expect } from 'vitest';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { agentCoreName } from '../lib/construct/agentcore-runtime-construct';
import { AGENT_LAMBDA_CMD, initialPrompt, WORKER_MAX_CONCURRENCY } from '../lib/stack/agent';
import type { AgentConfig } from '../lib/stack/shared/util/env-config';
import { getTemplate, getTemplateWithAgent, TEST_PARAMS } from './helpers/setup';

const PREFIX = `${TEST_PARAMS.projectName}-${TEST_PARAMS.envName}`;
const PROFILE = 'us.anthropic.claude-sonnet-4-6';

// Each synth stages the agent image folder, so the variants are built once.
const cache = new Map<string, Template>();
function variant(name: string, agent: Partial<AgentConfig> = {}, isProd = false): Template {
  if (!cache.has(name)) {
    cache.set(name, getTemplateWithAgent(agent, isProd ? { envName: 'prod', isProd: true } : {}));
  }
  return cache.get(name)!;
}
const agentcore = () => variant('agentcore');
const lambdaVariant = () => variant('lambda', { runtime: 'lambda', memoryMode: 'facts' });

/** Every statement of every IAM policy whose logical id starts with `prefix`. */
function statementsOf(template: Template, prefix: string): Record<string, any>[] {
  return Object.entries(template.findResources('AWS::IAM::Policy'))
    .filter(([id]) => id.startsWith(prefix))
    .flatMap(([, policy]) => (policy as any).Properties.PolicyDocument.Statement);
}

const actionsOf = (statements: Record<string, any>[]): string[] =>
  statements.flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action]));

describe('AgentFactory', () => {
  describe('AGENT_RUNTIME=none', () => {
    it('creates no agent resource and leaves ws-handler on the fixed auto-reply', () => {
      for (const template of [getTemplate(), getTemplateWithAgent({ runtime: 'none' })]) {
        template.resourceCountIs('AWS::BedrockAgentCore::Runtime', 0);
        template.resourceCountIs('AWS::BedrockAgentCore::Memory', 0);
        template.resourcePropertiesCountIs('AWS::SQS::Queue', { QueueName: Match.stringLikeRegexp('agent-jobs') }, 0);
        template.resourcePropertiesCountIs('AWS::SSM::Parameter', { Name: `/${PREFIX}-agent-prompt` }, 0);
        // The agent's functions only: a project may have "agent" in its own name.
        template.resourcePropertiesCountIs('AWS::Lambda::Function', { FunctionName: Match.stringLikeRegexp(`^${PREFIX}-(whatsapp-)?agent`) }, 0);
        const wsHandler = Object.values(
          template.findResources('AWS::Lambda::Function', { Properties: { FunctionName: `${PREFIX}-whatsapp-ws-handler` } })
        )[0] as any;
        expect(Object.keys(wsHandler.Properties.Environment.Variables)).not.toContain('AGENT_JOBS_QUEUE_URL');
        expect(actionsOf(statementsOf(template, '')).filter((action) => action.startsWith('bedrock'))).toEqual([]);
      }
    });
  });

  describe('AGENT_RUNTIME=agentcore', () => {
    it('runs the agent image on AgentCore Runtime with the contract environment and traces', () => {
      const template = agentcore();
      template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
        AgentRuntimeName: agentCoreName(TEST_PARAMS.projectName, TEST_PARAMS.envName, 'agent'),
        ProtocolConfiguration: 'HTTP',
        NetworkConfiguration: { NetworkMode: 'PUBLIC' },
        EnvironmentVariables: Match.objectLike({
          MODEL_ID: PROFILE,
          MODEL_MAX_TOKENS: Match.anyValue(),
          MODEL_TEMPERATURE: Match.anyValue(),
          AGENT_MAX_TOOL_ITERATIONS: Match.anyValue(),
          AGENT_PROMPT_PARAMETER_NAME: Match.anyValue(),
          AGENT_MEMORY_ID: Match.anyValue(),
          AGENT_MEMORY_MODE: 'conversation',
          AGENT_MEMORY_FACTS_NAMESPACE: '/facts/{actorId}',
          AGENT_MEMORY_SUMMARIES_NAMESPACE: '/summaries/{actorId}/{sessionId}',
          WHATSAPP_CONVERSATIONS_TABLE_NAME: Match.anyValue(),
          WHATSAPP_MESSAGES_TABLE_NAME: Match.anyValue(),
          APPSYNC_GRAPHQL_URL: Match.anyValue(),
          WHATSAPP_ADMIN_GROUP: 'admin',
        }),
      });
      template.hasResourceProperties('AWS::Logs::DeliveryDestination', { DeliveryDestinationType: 'XRAY' });
      template.hasOutput('*', { Export: { Name: `${PREFIX}-AgentRuntimeArn` } });
      template.hasOutput('*', { Export: { Name: `${PREFIX}-AgentPromptParameterName` } });
    });

    it('wires the prompt manager: agent-config table, admin API and a write grant on the prompt', () => {
      const template = agentcore();
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: `${PREFIX}-agent-config`,
        KeySchema: [
          { AttributeName: 'config_id', KeyType: 'HASH' },
          { AttributeName: 'version', KeyType: 'RANGE' },
        ],
      });
      for (const part of ['agent', 'config', 'draft', 'publish', 'versions', '{version}', 'rollback', 'adopt', 'models']) {
        template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: part });
      }
      const actions = statementsOf(template, 'AgentFactoryConfigApi').flatMap((s) => [].concat(s.Action));
      expect(actions).toContain('ssm:PutParameter');
      expect(actions).toEqual(expect.arrayContaining(['bedrock:CreatePrompt', 'bedrock:UpdatePrompt', 'bedrock:CreatePromptVersion', 'bedrock:ListInferenceProfiles']));
      const managePrompts = statementsOf(template, 'AgentFactoryConfigApi').find((s) => s.Sid === 'ManagePrompts');
      expect([].concat(managePrompts?.Action)).toContain('bedrock:DeletePrompt');
      expect(JSON.stringify(managePrompts?.Resource)).toContain(':prompt/');
    });

    it('seeds the prompt parameter once, as the JSON the agent reads', () => {
      const parameter = Object.values(
        agentcore().findResources('AWS::SSM::Parameter', { Properties: { Name: `/${PREFIX}-agent-prompt` } })
      )[0] as any;
      const prompt = JSON.parse(parameter.Properties.Value);
      expect(Object.keys(prompt).sort()).toEqual(
        ['basePrompt', 'businessName', 'enabled', 'greeting', 'handoffMessage', 'refusal', 'timezone'].sort()
      );
      expect(prompt.enabled).toBe(true);
      expect(prompt.businessName).toBe(TEST_PARAMS.projectName);
      expect(prompt.timezone).toBe('America/Santiago');
      expect(prompt.basePrompt).toContain('Tienda de muebles en Santiago.');
      expect(parameter.Properties.Tier).toBe('Intelligent-Tiering');
    });

    it('seeds the answer limit as off when the deploy sets no limit', () => {
      const template = variant('unlimited', { rateLimitPerHour: null });
      const parameter = Object.values(
        template.findResources('AWS::SSM::Parameter', { Properties: { Name: `/${PREFIX}-agent-settings` } })
      )[0] as any;
      expect(JSON.parse(parameter.Properties.Value).rateLimit.enabled).toBe(false);
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-ws-handler`,
        Environment: { Variables: Match.objectLike({ AGENT_RATE_LIMIT_PER_HOUR: '0' }) },
      });
    });

    it('keeps the memory window and the answer limit in a parameter the web edits', () => {
      const template = agentcore();
      const parameter = Object.values(
        template.findResources('AWS::SSM::Parameter', { Properties: { Name: `/${PREFIX}-agent-settings` } })
      )[0] as any;
      const settings = JSON.parse(parameter.Properties.Value);
      expect(settings.memory).toEqual({ mode: 'window', minutes: 60 });
      expect(settings.rateLimit.enabled).toBe(true);
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-agent-settings-admin`,
        Environment: { Variables: Match.objectLike({ AGENT_SETTINGS_PARAMETER_NAME: Match.anyValue() }) },
      });
      template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: 'settings' });
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-ws-handler`,
        Environment: { Variables: Match.objectLike({ AGENT_SETTINGS_PARAMETER_NAME: Match.anyValue() }) },
      });
    });

    it('serves the Guardrails tab and lets the agent read and apply the guardrail', () => {
      const template = agentcore();
      const parameter = Object.values(
        template.findResources('AWS::SSM::Parameter', { Properties: { Name: `/${PREFIX}-agent-guardrails` } })
      )[0] as any;
      expect(JSON.parse(parameter.Properties.Value)).toEqual({ mode: 'prompt' });
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-agent-guardrails-admin`,
        Environment: {
          Variables: Match.objectLike({
            AGENT_GUARDRAIL_PARAMETER_NAME: Match.anyValue(),
            AGENT_GUARDRAIL_NAME: `${PREFIX}-agent`,
          }),
        },
      });
      template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: 'guardrails' });
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Sid: 'ManageGuardrails',
              Action: Match.arrayWith(['bedrock:CreateGuardrail', 'bedrock:CreateGuardrailVersion', 'bedrock:ApplyGuardrail']),
            }),
          ]),
        },
      });
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([Match.objectLike({ Sid: 'ApplyGuardrails', Action: 'bedrock:ApplyGuardrail' })]),
        },
      });
    });

    it('omits the business line from the base prompt when there is no description', () => {
      expect(initialPrompt('acme', '').basePrompt).not.toContain('Sobre el negocio');
    });

    it('may invoke the configured model and the Claude family through inference profiles, and read prompts', () => {
      const statements = statementsOf(agentcore(), 'AgentFactoryRuntime');
      const bySid = (sid: string) => statements.find((s) => s.Sid === sid)!;
      expect(JSON.stringify(bySid('InvokeAgentInferenceProfile').Resource)).toContain(`:inference-profile/${PROFILE}`);
      expect(JSON.stringify(bySid('InvokeAgentModelThroughProfile').Resource)).toContain(':bedrock:*::foundation-model/anthropic.claude-sonnet-4-6"');
      expect(JSON.stringify(bySid('InvokeAgentModelThroughProfile').Condition)).toContain(`inference-profile/${PROFILE}`);
      // The prompt manager may pick another Claude model: only Claude, only through this account's profiles.
      expect(JSON.stringify(bySid('InvokeClaudeInferenceProfiles').Resource)).toContain(':inference-profile/*anthropic.claude-*');
      expect(JSON.stringify(bySid('InvokeClaudeModelsThroughProfiles').Resource)).toContain('foundation-model/anthropic.claude-*');
      expect(JSON.stringify(bySid('InvokeClaudeModelsThroughProfiles').Condition)).toContain('inference-profile/*anthropic.claude-*');
      expect(actionsOf([bySid('ReadPromptManagement')])).toEqual(['bedrock:GetPrompt']);
      expect(actionsOf(statements)).not.toContain('bedrock:*');
      expect(actionsOf(statements)).not.toContain('dynamodb:DeleteItem');
      expect(actionsOf(statements)).not.toContain('dynamodb:Scan');
      expect(actionsOf(statements)).not.toContain('bedrock-agentcore:DeleteMemory');
    });

    it('scopes a bare foundation model id to that model in this region', () => {
      const statements = statementsOf(
        variant('foundation', { modelId: 'anthropic.claude-3-5-haiku-20241022-v1:0', memoryMode: 'off' }),
        'AgentFactoryRuntime'
      );
      const bedrock = statements.filter((s) => s.Sid === 'InvokeAgentModel');
      expect(bedrock).toHaveLength(1);
      expect(JSON.stringify(bedrock[0].Resource)).toContain(
        ':bedrock:us-east-1::foundation-model/anthropic.claude-3-5-haiku-20241022-v1:0"'
      );
    });

    it('queues the jobs on a FIFO queue with a dead-letter queue', () => {
      const template = agentcore();
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: `${PREFIX}-agent-jobs.fifo`,
        FifoQueue: true,
        RedrivePolicy: { maxReceiveCount: 3, deadLetterTargetArn: Match.anyValue() },
      });
      template.hasResourceProperties('AWS::SQS::Queue', { QueueName: `${PREFIX}-agent-jobs-dlq.fifo`, FifoQueue: true });
    });

    it('answers with one worker job at a time, capped in concurrency', () => {
      const template = agentcore();
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-agent-worker`,
        Timeout: 150,
        Environment: { Variables: Match.objectLike({ AGENT_RUNTIME_ARN: Match.anyValue() }) },
      });
      template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
        BatchSize: 1,
        ScalingConfig: { MaximumConcurrency: WORKER_MAX_CONCURRENCY },
      });
      const worker = actionsOf(statementsOf(template, 'WhatsAppFactoryagentworker'));
      expect(worker).toContain('bedrock-agentcore:InvokeAgentRuntime');
      expect(worker).toContain('social-messaging:SendWhatsAppMessage');
      expect(worker.filter((action) => action.startsWith('bedrock:'))).toEqual([]);
    });

    it('lets ws-handler queue jobs and read the on/off switch', () => {
      const template = agentcore();
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-ws-handler`,
        Environment: {
          Variables: Match.objectLike({
            AGENT_JOBS_QUEUE_URL: Match.anyValue(),
            AGENT_PROMPT_PARAMETER_NAME: Match.anyValue(),
            AGENT_RATE_LIMIT_PER_HOUR: '30',
          }),
        },
      });
      const wsHandler = actionsOf(statementsOf(template, 'WhatsAppFactorywshandler'));
      expect(wsHandler).toContain('sqs:SendMessage');
      expect(wsHandler).not.toContain('bedrock-agentcore:InvokeAgentRuntime');
    });
  });

  describe('Persona idle timeout and team messages', () => {
    it('seeds the Persona timeout in the settings parameter and hands the default to its readers', () => {
      const template = variant('human-timeout', { humanModeTimeoutMinutes: 120 });
      const parameter = Object.values(
        template.findResources('AWS::SSM::Parameter', { Properties: { Name: `/${PREFIX}-agent-settings` } })
      )[0] as any;
      expect(JSON.parse(parameter.Properties.Value).humanMode).toEqual({ timeoutMinutes: 120 });
      for (const name of ['whatsapp-ws-handler', 'agent-settings-admin']) {
        template.hasResourceProperties('AWS::Lambda::Function', {
          FunctionName: `${PREFIX}-${name}`,
          Environment: { Variables: Match.objectLike({ HUMAN_MODE_TIMEOUT_MINUTES: '120' }) },
        });
      }
      const defaults = JSON.parse(
        (Object.values(agentcore().findResources('AWS::SSM::Parameter', { Properties: { Name: `/${PREFIX}-agent-settings` } }))[0] as any)
          .Properties.Value
      );
      expect(defaults.humanMode).toEqual({ timeoutMinutes: 0 });
    });

    it('exposes POST /whatsapp/agent-message behind the authorizer with the queue and nothing more', () => {
      const template = agentcore();
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-agent-message`,
        Environment: {
          Variables: Match.objectLike({
            AGENT_JOBS_QUEUE_URL: Match.anyValue(),
            AGENT_PROMPT_PARAMETER_NAME: Match.anyValue(),
            AGENT_SETTINGS_PARAMETER_NAME: Match.anyValue(),
            WHATSAPP_CONVERSATIONS_TABLE_NAME: Match.anyValue(),
          }),
        },
      });
      template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: 'agent-message' });
      template.hasResourceProperties('AWS::ApiGateway::Method', {
        HttpMethod: 'POST',
        AuthorizationType: 'CUSTOM',
        Integration: Match.objectLike({ Uri: Match.anyValue() }),
        ResourceId: Match.anyValue(),
      });
      const actions = actionsOf(statementsOf(template, 'WhatsAppFactoryagentmessage'));
      expect(actions).toContain('sqs:SendMessage');
      expect(actions).toContain('social-messaging:SendWhatsAppMessage');
      expect(actions).toContain('ssm:GetParameter');
      expect(actions).not.toContain('bedrock-agentcore:InvokeAgentRuntime');
      expect(actions.filter((action) => action.startsWith('s3:'))).toEqual([]);
      expect(actions.filter((action) => action.startsWith('sqs:') && action !== 'sqs:SendMessage' && !action.startsWith('sqs:GetQueue'))).toEqual([]);
    });

    it('exposes POST /whatsapp/button-press behind the authorizer with the queue, the settings and the send permission', () => {
      const template = agentcore();
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-button-press`,
        Environment: {
          Variables: Match.objectLike({
            AGENT_JOBS_QUEUE_URL: Match.anyValue(),
            AGENT_PROMPT_PARAMETER_NAME: Match.anyValue(),
            AGENT_SETTINGS_PARAMETER_NAME: Match.anyValue(),
            WHATSAPP_CONVERSATIONS_TABLE_NAME: Match.anyValue(),
            WHATSAPP_MESSAGES_TABLE_NAME: Match.anyValue(),
          }),
        },
      });
      template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: 'button-press' });
      const actions = actionsOf(statementsOf(template, 'WhatsAppFactorybuttonpress'));
      expect(actions).toContain('sqs:SendMessage');
      expect(actions).toContain('social-messaging:SendWhatsAppMessage');
      expect(actions).toContain('ssm:GetParameter');
      expect(actions).toContain('dynamodb:PutItem');
      expect(actions).not.toContain('bedrock-agentcore:InvokeAgentRuntime');
      expect(actions.filter((action) => action.startsWith('s3:'))).toEqual([]);
      expect(actions.filter((action) => action.startsWith('sqs:') && action !== 'sqs:SendMessage' && !action.startsWith('sqs:GetQueue'))).toEqual([]);
    });

    it('does not deploy button-press without the agent', () => {
      getTemplate().resourcePropertiesCountIs(
        'AWS::Lambda::Function',
        { FunctionName: `${PREFIX}-whatsapp-button-press` },
        0
      );
    });

    it('does not deploy agent-message without the agent', () => {
      getTemplate().resourcePropertiesCountIs(
        'AWS::Lambda::Function',
        { FunctionName: `${PREFIX}-whatsapp-agent-message` },
        0
      );
    });
  });

  describe('RAG_PROVIDER', () => {
    const ragOn = () => variant('rag-s3vectors', { ragProvider: 's3vectors', ragEmbeddingModelId: 'amazon.titan-embed-text-v2:0', ragTopK: 5, ragMinScore: 0.3 });

    it('deploys no knowledge base by default: no vector bucket, no search Lambda, no tool variable', () => {
      const template = agentcore();
      template.resourceCountIs('AWS::S3Vectors::VectorBucket', 0);
      template.resourceCountIs('AWS::S3Vectors::Index', 0);
      template.resourcePropertiesCountIs('AWS::Lambda::Function', { FunctionName: `${PREFIX}-knowledge-search` }, 0);
      expect(JSON.stringify(template.toJSON())).not.toContain('KNOWLEDGE_SEARCH_FUNCTION_NAME');
    });

    it('creates the vector bucket and a 1024-dimension cosine index named after the project', () => {
      const template = ragOn();
      template.hasResourceProperties('AWS::S3Vectors::VectorBucket', { VectorBucketName: `${PREFIX}-knowledge-vectors` });
      template.hasResourceProperties('AWS::S3Vectors::Index', {
        VectorBucketName: `${PREFIX}-knowledge-vectors`,
        IndexName: `${PREFIX}-knowledge`,
        DataType: 'float32',
        Dimension: 1024,
        DistanceMetric: 'cosine',
      });
    });

    it('gives the search Lambda only query and embed permissions, and the agent only the right to invoke it', () => {
      const template = ragOn();
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-knowledge-search`,
        Environment: { Variables: Match.objectLike({ RAG_VECTOR_BUCKET: `${PREFIX}-knowledge-vectors`, RAG_TOP_K: '5', RAG_MIN_SCORE: '0.3' }) },
      });
      const searchActions = actionsOf(statementsOf(template, 'RagFactoryKnowledgeSearchLambda'));
      expect(searchActions).toEqual(expect.arrayContaining(['s3vectors:QueryVectors', 'bedrock:InvokeModel']));
      expect(searchActions.filter((action) => action.startsWith('s3vectors:') && !['s3vectors:QueryVectors', 's3vectors:GetVectors'].includes(action))).toEqual([]);
      expect(JSON.stringify(template.toJSON())).toContain('KNOWLEDGE_SEARCH_FUNCTION_NAME');
    });

    it('adds the Conocimiento backend: table, private bucket, queue with DLQ, admin and worker', () => {
      const template = ragOn();
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: `${PREFIX}-knowledge`,
        KeySchema: [
          { AttributeName: 'pk', KeyType: 'HASH' },
          { AttributeName: 'sk', KeyType: 'RANGE' },
        ],
        BillingMode: 'PAY_PER_REQUEST',
      });
      template.hasResourceProperties('AWS::S3::Bucket', {
        BucketName: `${PREFIX}-knowledge`,
        PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true, RestrictPublicBuckets: true }),
      });
      template.hasResourceProperties('AWS::SQS::Queue', { QueueName: `${PREFIX}-knowledge-jobs` });
      template.hasResourceProperties('AWS::SQS::Queue', { QueueName: `${PREFIX}-knowledge-jobs-dlq` });
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-knowledge-admin`,
        Handler: 'index.handler',
        Timeout: 29,
        Environment: { Variables: Match.objectLike({ RAG_STRUCTURING_MODEL_ID: 'us.anthropic.claude-haiku-5-5', KNOWLEDGE_QUEUE_URL: Match.anyValue() }) },
      });
      template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `${PREFIX}-knowledge-worker`, Handler: 'worker.handler', Timeout: 300 });
      template.hasResourceProperties('AWS::Lambda::EventSourceMapping', { BatchSize: 1, ScalingConfig: { MaximumConcurrency: 5 } });
    });

    it('serves the whole tab through ONE protected proxy route', () => {
      const template = ragOn();
      const proxies = Object.values(template.findResources('AWS::ApiGateway::Resource', { Properties: { PathPart: '{proxy+}' } }));
      const knowledge = Object.values(template.findResources('AWS::ApiGateway::Resource', { Properties: { PathPart: 'knowledge' } }));
      expect(knowledge).toHaveLength(1);
      expect(proxies.length).toBeGreaterThanOrEqual(2);
      const anyMethods = Object.values(template.findResources('AWS::ApiGateway::Method', { Properties: { HttpMethod: 'ANY' } })) as any[];
      const protectedAny = anyMethods.filter((method) => method.Properties.AuthorizationType === 'CUSTOM');
      expect(protectedAny).toHaveLength(1);
    });

    it('limits Bedrock for the worker to the structuring model and the vector actions to the index', () => {
      const template = ragOn();
      const statements = statementsOf(template, 'RagFactoryKnowledgeWorkerLambda');
      const json = JSON.stringify(statements);
      expect(json).toContain('anthropic.claude-haiku-5-5');
      expect(json).not.toContain('anthropic.claude-*');
      expect(actionsOf(statements)).toEqual(expect.arrayContaining(['s3vectors:PutVectors', 's3vectors:DeleteVectors', 'sqs:ReceiveMessage']));
    });

    it('adds no Conocimiento resource without RAG', () => {
      const template = agentcore();
      template.resourcePropertiesCountIs('AWS::Lambda::Function', { FunctionName: `${PREFIX}-knowledge-admin` }, 0);
      template.resourcePropertiesCountIs('AWS::DynamoDB::Table', { TableName: `${PREFIX}-knowledge` }, 0);
      template.resourcePropertiesCountIs('AWS::SQS::Queue', { QueueName: `${PREFIX}-knowledge-jobs` }, 0);
    });

    it('stays well under the 500-resource CloudFormation limit', () => {
      const count = Object.keys(ragOn().toJSON().Resources).length;
      expect(count).toBeLessThan(480);
    });

    describe('pgvector', () => {
      const SECRET = 'arn:aws:secretsmanager:us-east-1:123456789012:secret:kb-db-AbCdEf';
      const pgOn = (extra = {}, name = 'rag-pgvector') =>
        variant(name, { ragProvider: 'pgvector', ragPgvectorSecretArn: SECRET, ragEmbeddingModelId: 'amazon.titan-embed-text-v2:0', ragTopK: 5, ragMinScore: 0.3, ...extra });

      it('creates no S3 Vectors resource and no VPC, and keeps the rest of the module', () => {
        const template = pgOn();
        template.resourceCountIs('AWS::S3Vectors::VectorBucket', 0);
        template.resourceCountIs('AWS::S3Vectors::Index', 0);
        template.resourceCountIs('AWS::EC2::VPC', 0);
        template.resourceCountIs('AWS::EC2::NatGateway', 0);
        template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `${PREFIX}-knowledge-search` });
        template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `${PREFIX}-knowledge-admin` });
        template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `${PREFIX}-knowledge-worker` });
        template.hasResourceProperties('AWS::DynamoDB::Table', { TableName: `${PREFIX}-knowledge` });
        template.hasResourceProperties('AWS::SQS::Queue', { QueueName: `${PREFIX}-knowledge-jobs` });
        const environment = { Variables: Match.objectLike({ RAG_PROVIDER: 'pgvector', RAG_PGVECTOR_SECRET_ARN: SECRET }) };
        for (const name of ['knowledge-search', 'knowledge-admin', 'knowledge-worker']) {
          template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `${PREFIX}-${name}`, Environment: environment });
        }
        expect(JSON.stringify(template.toJSON())).not.toContain('RAG_VECTOR_BUCKET');
      });

      it('lets the Lambdas read exactly that secret, and only the admin write it, with no vector permission', () => {
        const template = pgOn();
        const search = statementsOf(template, 'RagFactoryKnowledgeSearchLambda');
        const admin = statementsOf(template, 'RagFactoryKnowledgeAdminLambda');
        const worker = statementsOf(template, 'RagFactoryKnowledgeWorkerLambda');
        for (const statements of [search, admin, worker]) {
          expect(actionsOf(statements)).toContain('secretsmanager:GetSecretValue');
          expect(actionsOf(statements).filter((action) => action.startsWith('s3vectors:'))).toEqual([]);
          expect(JSON.stringify(statements)).toContain(SECRET);
        }
        expect(actionsOf(admin)).toContain('secretsmanager:PutSecretValue');
        expect(actionsOf(worker)).not.toContain('secretsmanager:PutSecretValue');
        expect(actionsOf(search)).not.toContain('secretsmanager:PutSecretValue');
      });

      it('joins an existing VPC only when asked, without creating network resources', () => {
        expect(JSON.stringify(pgOn().toJSON())).not.toContain('VpcConfig');
        const template = pgOn({ ragVpc: { vpcId: 'vpc-0123456789abcdef0', subnetIds: ['subnet-0123456789abcdef0'], securityGroupIds: ['sg-0123456789abcdef0'] } }, 'rag-pgvector-vpc');
        template.hasResourceProperties('AWS::Lambda::Function', {
          FunctionName: `${PREFIX}-knowledge-admin`,
          VpcConfig: { SubnetIds: ['subnet-0123456789abcdef0'], SecurityGroupIds: ['sg-0123456789abcdef0'] },
        });
        template.resourceCountIs('AWS::EC2::VPC', 0);
        template.resourceCountIs('AWS::EC2::NatGateway', 0);
        template.resourceCountIs('AWS::EC2::Subnet', 0);
      });
    });
  });

  describe('VOICE_PROVIDER', () => {
    const voiceOn = () => variant('voice-polly', { voiceProvider: 'polly' });

    it('deploys no voice by default: no parameter, no Voz API, no Polly or Transcribe permission', () => {
      const template = agentcore();
      template.resourcePropertiesCountIs('AWS::SSM::Parameter', { Name: `/${PREFIX}-voice-settings` }, 0);
      template.resourcePropertiesCountIs('AWS::Lambda::Function', { FunctionName: `${PREFIX}-whatsapp-voice-config` }, 0);
      const policies = JSON.stringify(template.findResources('AWS::IAM::Policy'));
      expect(policies).not.toContain('polly:');
      expect(policies).not.toContain('transcribe:');
    });

    it('seeds the voice settings once and serves them to the Voz screen', () => {
      const template = voiceOn();
      const parameter = Object.values(
        template.findResources('AWS::SSM::Parameter', { Properties: { Name: `/${PREFIX}-voice-settings` } })
      )[0] as any;
      expect(JSON.parse(parameter.Properties.Value)).toEqual({
        provider: 'polly',
        replyWithAudio: 'voice_notes',
        voiceId: 'Lupe',
        engine: 'neural',
        transcribeLanguage: 'es-US',
      });
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-voice-config`,
        Environment: { Variables: Match.objectLike({ VOICE_SETTINGS_PARAMETER_NAME: Match.anyValue() }) },
      });
      template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: 'voice' });
      template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: 'preview' });
    });

    it('lets the worker transcribe voice notes and read answers aloud, scoped as far as AWS allows', () => {
      const all = JSON.stringify(
        Object.values(voiceOn().findResources('AWS::IAM::Policy')).flatMap((policy: any) => policy.Properties.PolicyDocument.Statement)
      );
      expect(all).toContain('polly:SynthesizeSpeech');
      expect(all).toContain('transcribe:StartTranscriptionJob');
      expect(all).toContain('transcription-job/wa-transcribe-*');
      const start = JSON.parse(all).find((statement: any) => [statement.Action].flat().includes('transcribe:StartTranscriptionJob'));
      expect(JSON.stringify(start.Resource)).toContain('transcription-job/wa-transcribe-*');
      expect(all).toContain('outbound/*');
    });

    it('gives the worker the longer timeout a voice note needs', () => {
      voiceOn().hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-agent-worker`,
        Timeout: 210,
      });
      agentcore().hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-agent-worker`,
        Timeout: 150,
      });
    });
  });

  describe('optional features (vision, narration, interactive replies)', () => {
    const HAIKU = 'us.anthropic.claude-haiku-4-5';
    const workerEnvironment = (template: Template): Record<string, string> =>
      (Object.values(
        template.findResources('AWS::Lambda::Function', { Properties: { FunctionName: `${PREFIX}-whatsapp-agent-worker` } })
      )[0] as any).Properties.Environment.Variables;
    const workerStatements = (template: Template) => statementsOf(template, 'WhatsAppFactoryagentworker');

    it('are all off by default: no variable, no extra Bedrock or S3 permission, same timeout', () => {
      const template = agentcore();
      const environment = workerEnvironment(template);
      expect(Object.keys(environment)).not.toContain('AGENT_VISION_MODEL_ID');
      expect(Object.keys(environment)).not.toContain('AGENT_NARRATION_MODEL_ID');
      expect(workerStatements(template).filter((s) => String(s.Sid ?? '').startsWith('Invoke'))).toEqual([]);
      expect(actionsOf(workerStatements(template))).not.toContain('s3:GetObject');
      template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
        EnvironmentVariables: Match.not(Match.objectLike({ AGENT_INTERACTIVE_REPLIES: Match.anyValue() })),
      });
    });

    it('vision gives the worker the model, read access to the received files and exactly that model to invoke', () => {
      const template = variant('vision', { visionModelId: HAIKU });
      expect(workerEnvironment(template).AGENT_VISION_MODEL_ID).toBe(HAIKU);
      expect(workerEnvironment(template).WHATSAPP_MEDIA_BUCKET_NAME).toBeDefined();
      template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `${PREFIX}-whatsapp-agent-worker`, Timeout: 180 });
      const statements = workerStatements(template);
      const bySid = (sid: string) => statements.find((s) => s.Sid === sid)!;
      expect(JSON.stringify(bySid('InvokeVisionInferenceProfile').Resource)).toContain(`:inference-profile/${HAIKU}`);
      expect(JSON.stringify(bySid('InvokeVisionModelThroughProfile').Resource)).toContain(':bedrock:*::foundation-model/anthropic.claude-haiku-4-5"');
      expect(JSON.stringify(bySid('InvokeVisionModelThroughProfile').Condition)).toContain(`inference-profile/${HAIKU}`);
      const reads = statements.filter((s) => actionsOf([s]).includes('s3:GetObject'));
      expect(reads).toHaveLength(1);
      expect(JSON.stringify(reads[0].Resource)).toContain('media/*');
      expect(actionsOf(statements)).not.toContain('bedrock:*');
      expect(actionsOf(statements)).not.toContain('s3:PutObject');
      expect(JSON.stringify(statements)).not.toContain('PostWhatsAppMessageMedia');
    });

    it('vision works together with voice: one read statement and the longer timeout', () => {
      const template = variant('vision-voice', { visionModelId: HAIKU, voiceProvider: 'polly' });
      expect(workerEnvironment(template).AGENT_VISION_MODEL_ID).toBe(HAIKU);
      template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `${PREFIX}-whatsapp-agent-worker`, Timeout: 210 });
    });

    it('narration needs the polly voice and invokes exactly its own model', () => {
      const template = variant('narration', { voiceProvider: 'polly', narrationModelId: HAIKU });
      expect(workerEnvironment(template).AGENT_NARRATION_MODEL_ID).toBe(HAIKU);
      template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `${PREFIX}-whatsapp-agent-worker`, Timeout: 240 });
      const statements = workerStatements(template);
      expect(JSON.stringify(statements.find((s) => s.Sid === 'InvokeNarrationInferenceProfile')!.Resource)).toContain(`:inference-profile/${HAIKU}`);
      expect(statements.some((s) => String(s.Sid).startsWith('InvokeVision'))).toBe(false);
    });

    it('narration without the polly voice does nothing', () => {
      const template = variant('narration-no-voice', { narrationModelId: HAIKU });
      expect(Object.keys(workerEnvironment(template))).not.toContain('AGENT_NARRATION_MODEL_ID');
      expect(workerStatements(template).some((s) => String(s.Sid).startsWith('InvokeNarration'))).toBe(false);
    });

    it('a foundation model id is scoped to that model in this region', () => {
      const template = variant('vision-foundation', { visionModelId: 'anthropic.claude-3-5-haiku-20241022-v1:0' });
      const statement = workerStatements(template).find((s) => s.Sid === 'InvokeVisionModel')!;
      expect(JSON.stringify(statement.Resource)).toContain(':bedrock:us-east-1::foundation-model/anthropic.claude-3-5-haiku-20241022-v1:0"');
    });

    it('interactive replies reach the agent runtime and the Lambda variant', () => {
      variant('interactive', { interactiveReplies: true }).hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
        EnvironmentVariables: Match.objectLike({ AGENT_INTERACTIVE_REPLIES: 'true' }),
      });
      variant('interactive-lambda', { runtime: 'lambda', interactiveReplies: true }).hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-agent`,
        Environment: { Variables: Match.objectLike({ AGENT_INTERACTIVE_REPLIES: 'true' }) },
      });
    });
  });

  describe('memory', () => {
    it('conversation keeps only the short-term events, 30 days, deleted outside prod', () => {
      const template = agentcore();
      template.hasResource('AWS::BedrockAgentCore::Memory', {
        Properties: Match.objectLike({ EventExpiryDuration: 30, Name: agentCoreName(TEST_PARAMS.projectName, 'dev', 'agent_memory') }),
        DeletionPolicy: 'Delete',
      });
      const memory = Object.values(template.findResources('AWS::BedrockAgentCore::Memory'))[0] as any;
      expect(memory.Properties.MemoryStrategies ?? []).toEqual([]);
    });

    it('facts and facts_summaries add the long-term strategies', () => {
      const strategies = (template: Template) =>
        ((Object.values(template.findResources('AWS::BedrockAgentCore::Memory'))[0] as any).Properties.MemoryStrategies ?? []).map(
          (strategy: Record<string, unknown>) => Object.keys(strategy)[0]
        );
      expect(strategies(lambdaVariant())).toEqual(['SemanticMemoryStrategy', 'UserPreferenceMemoryStrategy']);
      expect(strategies(variant('summaries', { memoryMode: 'facts_summaries' }))).toEqual([
        'SemanticMemoryStrategy',
        'UserPreferenceMemoryStrategy',
        'SummaryMemoryStrategy',
      ]);
    });

    it('gives the worker the image tag, so a new build opens new runtime sessions', () => {
      agentcore().hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-agent-worker`,
        Environment: { Variables: Match.objectLike({ AGENT_RUNTIME_ARN: Match.anyValue(), AGENT_IMAGE_TAG: Match.anyValue() }) },
      });
    });

    it('lets the agent list and delete the events of a failed turn, only on its memory', () => {
      const memoryStatements = (template: Template, prefix: string) =>
        statementsOf(template, prefix).filter((s) => actionsOf([s]).includes('bedrock-agentcore:DeleteEvent'));
      for (const [template, prefix] of [
        [agentcore(), 'AgentFactoryRuntime'],
        [lambdaVariant(), 'AgentFactoryAgentFunction'],
      ] as const) {
        const granted = actionsOf(statementsOf(template, prefix));
        expect(granted).toContain('bedrock-agentcore:ListEvents');
        expect(granted).toContain('bedrock-agentcore:DeleteEvent');
        const statements = memoryStatements(template, prefix);
        expect(statements.length).toBeGreaterThan(0);
        for (const statement of statements) {
          expect(JSON.stringify(statement.Resource)).toContain('Memory');
          expect(JSON.stringify(statement.Resource)).not.toBe('"*"');
        }
      }
    });

    it('off creates no memory and no memory permission', () => {
      const template = variant('foundation', { modelId: 'anthropic.claude-3-5-haiku-20241022-v1:0', memoryMode: 'off' });
      template.resourceCountIs('AWS::BedrockAgentCore::Memory', 0);
      const runtime = Object.values(template.findResources('AWS::BedrockAgentCore::Runtime'))[0] as any;
      expect(Object.keys(runtime.Properties.EnvironmentVariables)).not.toContain('AGENT_MEMORY_ID');
      expect(actionsOf(statementsOf(template, 'AgentFactoryRuntime'))).not.toContain('bedrock-agentcore:CreateEvent');
    });

    it('is retained in prod', () => {
      variant('prod', {}, true).hasResource('AWS::BedrockAgentCore::Memory', {
        DeletionPolicy: 'Retain',
        UpdateReplacePolicy: 'Retain',
      });
    });
  });

  describe('AGENT_RUNTIME=lambda', () => {
    it('runs the same image as an ARM64 container Lambda with the handler command', () => {
      const template = lambdaVariant();
      template.resourceCountIs('AWS::BedrockAgentCore::Runtime', 0);
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-agent`,
        PackageType: 'Image',
        Architectures: ['arm64'],
        MemorySize: 2048,
        Timeout: 120,
        ImageConfig: { Command: AGENT_LAMBDA_CMD },
        Environment: { Variables: Match.objectLike({ MODEL_ID: PROFILE, AGENT_MEMORY_MODE: 'facts' }) },
      });
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-agent-worker`,
        Environment: { Variables: Match.objectLike({ AGENT_FUNCTION_NAME: Match.anyValue() }) },
      });
      expect(actionsOf(statementsOf(template, 'WhatsAppFactoryagentworker'))).toContain('lambda:InvokeFunction');
      template.hasOutput('*', { Export: { Name: `${PREFIX}-AgentFunctionName` } });
    });

    it('grants the agent function the model, its memory and the prompt', () => {
      const actions = actionsOf(statementsOf(lambdaVariant(), 'AgentFactoryAgentFunction'));
      expect(actions).toContain('bedrock:InvokeModel');
      expect(actions).toContain('bedrock-agentcore:RetrieveMemoryRecords');
      expect(actions).toContain('ssm:GetParameter');
      expect(actions).toContain('appsync:GraphQL');
    });
  });

  it('keeps AgentCore names valid for long project names', () => {
    const name = agentCoreName('a-very-long-project-name-for-tests', 'staging', 'agent_memory');
    expect(name.length).toBeLessThanOrEqual(48);
    expect(name).toMatch(/^[a-zA-Z][a-zA-Z0-9_]*_staging_agent_memory$/);
  });
});
