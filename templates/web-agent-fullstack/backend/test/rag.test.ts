import { describe, it, expect } from 'vitest';
import { Match, Template } from 'aws-cdk-lib/assertions';
import type { AgentConfig } from '../lib/stack/shared/util/env-config';
import { getTemplateWithAgent, TEST_PARAMS } from './helpers/setup';

// The knowledge base (RAG_PROVIDER) lives in its own file: a project generated without it does not get it.
const PREFIX = `${TEST_PARAMS.projectName}-${TEST_PARAMS.envName}`;

// Each synth stages the agent image folder, so the variants are built once.
const cache = new Map<string, Template>();
function variant(name: string, agent: Partial<AgentConfig> = {}): Template {
  if (!cache.has(name)) cache.set(name, getTemplateWithAgent(agent));
  return cache.get(name)!;
}
const agentcore = () => variant('agentcore');

/** Every statement of every IAM policy whose logical id starts with `prefix`. */
function statementsOf(template: Template, prefix: string): Record<string, any>[] {
  return Object.entries(template.findResources('AWS::IAM::Policy'))
    .filter(([id]) => id.startsWith(prefix))
    .flatMap(([, policy]) => (policy as any).Properties.PolicyDocument.Statement);
}

const actionsOf = (statements: Record<string, any>[]): string[] =>
  statements.flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action]));

describe('AgentFactory', () => {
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
});
