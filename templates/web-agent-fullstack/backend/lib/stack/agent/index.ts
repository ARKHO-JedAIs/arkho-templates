import { CfnOutput, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as agentcore from 'aws-cdk-lib/aws-bedrockagentcore';
import { DockerImageAsset, Platform } from 'aws-cdk-lib/aws-ecr-assets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import { AgentCoreMemoryConstruct } from '../../construct/agentcore-memory-construct';
import { agentCoreName, AgentCoreRuntimeConstruct } from '../../construct/agentcore-runtime-construct';
import { SsmParametersConstruct } from '../../construct/ssm-parameters-construct';
import { AgentConfig, AgentMemoryMode, DEFAULT_AGENT_RATE_LIMIT_PER_HOUR, ParamsConfig } from '../shared/util/env-config';
import { ChatFactory, DEFAULT_USAGE_TIMEZONE } from '../chat';
import { AccessFactory } from '../access';
import { ApiFactory } from '../api';
import { LayerFactory } from '../layer';
import { AgentConfigApi } from './config-api';
import { RagFactory } from '../rag';

export interface AgentFactoryProps {
  params: ParamsConfig;
  agent: AgentConfig;
  chatFactory: ChatFactory;
  /** RAG_PROVIDER=s3vectors or pgvector: the agent gets the search_knowledge tool and may invoke its Lambda. */
  ragFactory?: RagFactory;
  /** USAGE_TIMEZONE: the zone the agent reads dates in, the same one Uso y costos groups days by. */
  timezone?: string;
  /** Set together, the prompt manager API (AgentConfigApi) is wired. */
  configApi?: { layerFactory: LayerFactory; apiFactory: ApiFactory; access: AccessFactory };
}

/** Build context of the agent image: backend/src/agent (Dockerfile, app and Lambda handler). */
export const AGENT_DIRECTORY = 'src/agent';
/** The Lambda variant runs the same image with this command (awslambdaric). */
export const AGENT_LAMBDA_CMD = ['lambda_handler.handler'];

const PROMPT_KEY = 'agentPrompt';
const SETTINGS_KEY = 'agentSettings';
const GUARDRAIL_KEY = 'agentGuardrails';
const VOICE_KEY = 'voiceSettings';
const DEFAULT_MEMORY_WINDOW_MINUTES = 60;
const MODEL_MAX_TOKENS = 1024;
const MODEL_TEMPERATURE = 0.3;
const MAX_TOOL_ITERATIONS = 5;
const MEMORY_EXPIRATION = Duration.days(30);

const AGENT_LAMBDA_MEMORY_MB = 2048;
const AGENT_LAMBDA_TIMEOUT = Duration.seconds(120);
/** Longer than the agent call (worker read timeout ~110 s / Lambda 120 s) plus the send. */
const WORKER_TIMEOUT_SECONDS = 150;
// A voice note waits for Amazon Transcribe (up to 60 s) before the agent runs.
const VOICE_WORKER_TIMEOUT_SECONDS = 210;
// Reading a received file adds one Bedrock call (30 s at most) before the agent runs.
const VISION_WORKER_TIMEOUT_SECONDS = 180;
// A narration (40 s at most) goes between the agent's answer and the audio.
const NARRATION_WORKER_TIMEOUT_SECONDS = 240;
const TRANSCRIBE_JOB_NAME_PREFIX = 'chat-transcribe-';

// Polly has no Chilean Spanish: es-US Lupe (neural) is the closest neutral voice.
const DEFAULT_VOICE_SETTINGS = {
  provider: 'polly',
  replyWithAudio: 'voice_notes',
  voiceId: 'Lupe',
  engine: 'neural',
  transcribeLanguage: 'es-US',
};
/** Concurrent agent turns at most: protects the Bedrock quotas of the account. */
export const WORKER_MAX_CONCURRENCY = 10;

/** Long-term memory namespaces; the agent retrieves from the same paths. */
export const MEMORY_NAMESPACES = {
  facts: '/facts/{actorId}',
  preferences: '/preferences/{actorId}',
  summaries: '/summaries/{actorId}/{sessionId}',
};

// Cross-region inference profile ids start with a geography; a bare id is a
// foundation model invoked in this region.
const INFERENCE_PROFILE_GEOGRAPHIES = ['us', 'us-gov', 'eu', 'apac', 'jp', 'au', 'ca', 'global'];

/** The extraction strategies of each memory mode; `off` creates no memory at all. */
function memoryStrategies(mode: AgentMemoryMode): agentcore.IMemoryStrategy[] {
  const facts = [
    agentcore.MemoryStrategy.usingSemantic({
      strategyName: 'user_facts',
      description: 'Facts the user shared, across conversations',
      namespaces: [MEMORY_NAMESPACES.facts],
    }),
    agentcore.MemoryStrategy.usingUserPreference({
      strategyName: 'user_preferences',
      description: 'Preferences of the user, across conversations',
      namespaces: [MEMORY_NAMESPACES.preferences],
    }),
  ];
  if (mode === 'facts') return facts;
  if (mode === 'facts_summaries') {
    return [
      ...facts,
      agentcore.MemoryStrategy.usingSummarization({
        strategyName: 'conversation_summaries',
        description: 'Summary of each conversation',
        namespaces: [MEMORY_NAMESPACES.summaries],
      }),
    ];
  }
  return [];
}

/**
 * The base prompt the agent starts from, in Spanish: the users write in
 * Spanish and the admins edit it from Parameter Store.
 */
export function initialPrompt(
  businessName: string,
  businessDescription: string,
  timezone: string = DEFAULT_USAGE_TIMEZONE
): Record<string, unknown> {
  const about = businessDescription.trim();
  const basePrompt = [
    `Eres el asistente virtual de ${businessName}, en un chat web.`,
    ...(about ? [`Sobre el negocio: ${about}`] : []),
    'Responde siempre en español, con amabilidad y de forma breve y clara.',
    `Responde solo sobre ${businessName} y sus productos o servicios. Si te preguntan otra cosa, indica con cortesía que solo puedes ayudar con eso.`,
    'No inventes precios, stock, plazos ni políticas: si no tienes el dato, dilo.',
    'Nunca pidas contraseñas ni datos de tarjetas.',
    'Si no puedes ayudar con algo, dilo con claridad y sugiere qué puede hacer el usuario.',
  ].join('\n');
  return {
    enabled: true,
    basePrompt,
    businessName,
    greeting: `¡Hola! Soy el asistente virtual de ${businessName}. ¿En qué te puedo ayudar?`,
    refusal: `Solo puedo ayudarte con consultas sobre ${businessName}. ¿Hay algo en lo que te pueda ayudar?`,
    timezone,
  };
}

/**
 * The AI agent that answers the web chat, wired only when AGENT_RUNTIME is
 * agentcore or lambda.
 *
 * send-message queues each user message (FIFO, one group per chat so a
 * chat's turns run in order) on `agent-jobs`; `chat-agent-worker`
 * takes one job at a time, at most WORKER_MAX_CONCURRENCY at once, invokes the
 * agent and publishes its reply on the user's realtime channel. The agent itself is the image
 * built from backend/agent, run by AgentCore Runtime or by a container Lambda
 * (same image, other command). Its base prompt lives in the `agent-prompt`
 * parameter and, unless AGENT_MEMORY_MODE=off, it remembers through AgentCore
 * Memory.
 */
export class AgentFactory extends Construct {
  public readonly promptParameter: SsmParametersConstruct;
  public readonly memory?: AgentCoreMemoryConstruct;
  public readonly runtime?: AgentCoreRuntimeConstruct;
  public readonly agentFunction?: lambda.DockerImageFunction;
  public readonly image: DockerImageAsset;
  public readonly jobsQueue: sqs.Queue;
  public readonly jobsDeadLetterQueue: sqs.Queue;

  constructor(scope: Construct, id: string, props: AgentFactoryProps) {
    super(scope, id);

    const { params, agent, chatFactory, configApi, ragFactory } = props;
    const { envName, projectName, isProd } = params;
    const prefix = `${projectName}-${envName}`;
    const removalPolicy = isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    // CloudFormation only rewrites a parameter when its template value
    // changes, so the edits made in Parameter Store survive every deploy that
    // does not change the seed (.env AGENT_BUSINESS_DESCRIPTION).
    this.promptParameter = new SsmParametersConstruct(this, 'Parameters', {
      params,
      parameterConfigs: [
        {
          key: PROMPT_KEY,
          parameterName: `/${prefix}-agent-prompt`,
          simpleName: false,
          stringValue: JSON.stringify(initialPrompt(projectName, agent.businessDescription, props.timezone), null, 2),
          dataType: ssm.ParameterDataType.TEXT,
          // Standard pricing until an edited prompt outgrows 4 KB.
          tier: ssm.ParameterTier.INTELLIGENT_TIERING,
          description: 'AI agent: base prompt, greeting, refusal, on/off',
        },
        {
          key: SETTINGS_KEY,
          parameterName: `/${prefix}-agent-settings`,
          simpleName: false,
          // The seed only: the web edits it from here on (Agente IA), and a deploy
          // that changes this value (or AGENT_RATE_LIMIT_PER_HOUR) overwrites those edits.
          stringValue: JSON.stringify({
            memory: { mode: 'window', minutes: DEFAULT_MEMORY_WINDOW_MINUTES },
            rateLimit: {
              enabled: agent.rateLimitPerHour !== null,
              perHour: agent.rateLimitPerHour ?? DEFAULT_AGENT_RATE_LIMIT_PER_HOUR,
            },
          }),
          dataType: ssm.ParameterDataType.TEXT,
          description: 'AI agent: memory window and answer limit, edited from the web',
        },
        {
          key: GUARDRAIL_KEY,
          parameterName: `/${prefix}-agent-guardrails`,
          simpleName: false,
          // The seed only: the Guardrails tab edits it (protection type, pre-filter switches and the guardrail version in use).
          stringValue: JSON.stringify({ mode: 'prompt' }),
          dataType: ssm.ParameterDataType.TEXT,
          description: 'AI agent: protection type and guardrail settings, edited from the web',
        },
        ...(agent.voiceProvider === 'polly'
          ? [
              {
                key: VOICE_KEY,
                parameterName: `/${prefix}-voice-settings`,
                simpleName: false,
                // The seed only: the Voz screen edits it; a deploy that changes it overwrites those edits.
                stringValue: JSON.stringify(DEFAULT_VOICE_SETTINGS),
                dataType: ssm.ParameterDataType.TEXT,
                description: 'AI agent voice: provider, Polly voice and engine, Transcribe language, when to answer by audio',
              },
            ]
          : []),
      ],
    });
    const promptParameterName = this.promptParameter.getParameterName(PROMPT_KEY);
    const settingsParameterName = this.promptParameter.getParameterName(SETTINGS_KEY);
    const guardrailParameterName = this.promptParameter.getParameterName(GUARDRAIL_KEY);
    const voiceOn = agent.voiceProvider === 'polly';
    const voiceParameterName = voiceOn ? this.promptParameter.getParameterName(VOICE_KEY) : '';
    const visionModelId = agent.visionModelId ?? '';
    const narrationModelId = voiceOn ? agent.narrationModelId ?? '' : '';
    const workerTimeoutSeconds = Math.max(
      voiceOn ? VOICE_WORKER_TIMEOUT_SECONDS : WORKER_TIMEOUT_SECONDS,
      visionModelId ? VISION_WORKER_TIMEOUT_SECONDS : 0,
      narrationModelId ? NARRATION_WORKER_TIMEOUT_SECONDS : 0
    );

    if (agent.memoryMode !== 'off') {
      this.memory = new AgentCoreMemoryConstruct(this, 'Memory', {
        params,
        memoryConfig: {
          memoryName: agentCoreName(projectName, envName, 'agent_memory'),
          description: `Web chat agent memory (${agent.memoryMode})`,
          expirationDuration: MEMORY_EXPIRATION,
          memoryStrategies: memoryStrategies(agent.memoryMode),
        },
      });
    }

    const environment: Record<string, string> = {
      MODEL_ID: agent.modelId,
      MODEL_MAX_TOKENS: String(MODEL_MAX_TOKENS),
      MODEL_TEMPERATURE: String(MODEL_TEMPERATURE),
      AGENT_MAX_TOOL_ITERATIONS: String(MAX_TOOL_ITERATIONS),
      AGENT_PROMPT_PARAMETER_NAME: promptParameterName,
      AGENT_GUARDRAIL_PARAMETER_NAME: guardrailParameterName,
      AGENT_MEMORY_MODE: agent.memoryMode,
      ...(this.memory
        ? {
            AGENT_MEMORY_ID: this.memory.memoryId,
            AGENT_MEMORY_FACTS_NAMESPACE: MEMORY_NAMESPACES.facts,
            AGENT_MEMORY_PREFERENCES_NAMESPACE: MEMORY_NAMESPACES.preferences,
            AGENT_MEMORY_SUMMARIES_NAMESPACE: MEMORY_NAMESPACES.summaries,
          }
        : {}),
      ...(agent.businessApiUrl ? { AGENT_BUSINESS_API_URL: agent.businessApiUrl } : {}),
      ...(ragFactory ? { KNOWLEDGE_SEARCH_FUNCTION_NAME: ragFactory.searchFunction.function.functionName } : {}),
    };

    // One asset for both variants: `cdk deploy` builds and pushes it (Docker
    // required); synth only stages the folder.
    this.image = new DockerImageAsset(this, 'AgentImage', {
      directory: AGENT_DIRECTORY,
      platform: Platform.LINUX_ARM64,
      exclude: ['**/__pycache__', '**/*.pyc', '.venv', '.pytest_cache', '.env'],
    });

    let agentRole: iam.IRole;
    let invokeTarget: Record<string, string>;
    if (agent.runtime === 'agentcore') {
      this.runtime = new AgentCoreRuntimeConstruct(this, 'Runtime', {
        params,
        runtimeConfig: {
          runtimeName: agentCoreName(projectName, envName, 'agent'),
          description: 'Web chat AI agent (backend/src/agent)',
          ecrRepository: this.image.repository,
          imageTag: this.image.imageTag,
          environmentVariables: environment,
          tracingEnabled: true,
        },
      });
      agentRole = this.runtime.role;
      // The image tag changes with each agent build: the worker opens its runtime sessions with it,
      // since a live AgentCore session keeps running the code it started with.
      invokeTarget = {
        AGENT_RUNTIME_ARN: this.runtime.agentRuntimeArn,
        AGENT_IMAGE_TAG: this.image.imageTag,
        AGENT_MODEL_ID: agent.modelId,
      };
    } else {
      const functionName = `${prefix}-agent`;
      this.agentFunction = new lambda.DockerImageFunction(this, 'AgentFunction', {
        functionName,
        description: 'Web chat AI agent (backend/src/agent, Lambda variant)',
        code: lambda.DockerImageCode.fromEcr(this.image.repository, {
          tagOrDigest: this.image.imageTag,
          cmd: AGENT_LAMBDA_CMD,
        }),
        architecture: lambda.Architecture.ARM_64,
        memorySize: AGENT_LAMBDA_MEMORY_MB,
        timeout: AGENT_LAMBDA_TIMEOUT,
        environment,
        logGroup: new LogGroup(this, 'AgentFunctionLogGroup', {
          logGroupName: `/aws/lambda/${functionName}`,
          retention: RetentionDays.ONE_MONTH,
          removalPolicy,
        }),
      });
      agentRole = this.agentFunction.role!;
      invokeTarget = { AGENT_FUNCTION_NAME: this.agentFunction.functionName, AGENT_MODEL_ID: agent.modelId };
    }

    this.grantAgent(agentRole, agent.modelId);
    this.promptParameter.grantRead(agentRole, PROMPT_KEY, GUARDRAIL_KEY);
    // Applying a guardrail to the model call needs this on the guardrail, whichever version is in use.
    agentRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ApplyGuardrails',
        actions: ['bedrock:ApplyGuardrail'],
        resources: [`arn:${Stack.of(this).partition}:bedrock:${Stack.of(this).region}:${Stack.of(this).account}:guardrail/*`],
      })
    );
    this.memory?.grantAgentUse(agentRole);
    ragFactory?.grantAgentSearch(agentRole);

    this.jobsDeadLetterQueue = new sqs.Queue(this, 'JobsDeadLetterQueue', {
      queueName: `${prefix}-agent-jobs-dlq.fifo`,
      fifo: true,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    // FIFO: one message group per chat keeps its turns in order and one at a
    // time, and the first message id deduplicates a redelivery.
    // AWS recommends a visibility timeout of six times the function timeout.
    this.jobsQueue = new sqs.Queue(this, 'JobsQueue', {
      queueName: `${prefix}-agent-jobs.fifo`,
      fifo: true,
      visibilityTimeout: Duration.seconds(workerTimeoutSeconds * 6),
      retentionPeriod: Duration.hours(24),
      enforceSSL: true,
      deadLetterQueue: { queue: this.jobsDeadLetterQueue, maxReceiveCount: 2 },
    });

    const worker = chatFactory.addFunction(
      {
        name: 'agent-worker',
        description: 'Answers queued chat messages with the AI agent',
        tables: 'write',
        usage: 'write',
        // Voice and vision read the uploaded files; voice also stores the audio answers.
        ...(voiceOn ? { media: 'agent' as const } : visionModelId ? { media: 'read-uploads' as const } : {}),
        timeoutSeconds: workerTimeoutSeconds,
      },
      {
        ...invokeTarget,
        ...(voiceOn ? { VOICE_SETTINGS_PARAMETER_NAME: voiceParameterName } : {}),
        ...(visionModelId ? { AGENT_VISION_MODEL_ID: visionModelId } : {}),
        ...(narrationModelId ? { AGENT_NARRATION_MODEL_ID: narrationModelId } : {}),
      }
    );
    if (voiceOn) this.addVoice(worker.function, chatFactory, voiceParameterName, prefix);
    // Bedrock invoke for exactly these models, one statement set each (a Sid is unique in a policy).
    for (const [sidPrefix, modelId] of [['Vision', visionModelId], ['Narration', narrationModelId]] as const) {
      if (!modelId) continue;
      for (const statement of bedrockInvokeStatements(Stack.of(this), modelId, sidPrefix)) {
        worker.function.addToRolePolicy(statement);
      }
    }
    // Maximum concurrency on the event source instead of reserved concurrency:
    // it caps the agent turns without throttling the poller or reserving
    // account capacity.
    worker.function.addEventSource(
      new SqsEventSource(this.jobsQueue, { batchSize: 1, maxConcurrency: WORKER_MAX_CONCURRENCY })
    );
    if (this.runtime) {
      this.runtime.grantInvokeRuntime(worker.function);
    } else {
      this.agentFunction!.grantInvoke(worker.function);
    }

    // send-message queues the turns and checks the switch and the limit; it, the upload URL and the
    // client config also decide what the chat may offer (the vision model, the voice settings).
    const sendMessage = chatFactory.functions['send-message'].function;
    sendMessage.addEnvironment('AGENT_JOBS_QUEUE_URL', this.jobsQueue.queueUrl);
    sendMessage.addEnvironment('AGENT_PROMPT_PARAMETER_NAME', promptParameterName);
    sendMessage.addEnvironment('AGENT_SETTINGS_PARAMETER_NAME', settingsParameterName);
    sendMessage.addEnvironment('AGENT_RATE_LIMIT_PER_HOUR', String(agent.rateLimitPerHour ?? 0));
    this.jobsQueue.grantSendMessages(sendMessage);
    this.promptParameter.grantRead(sendMessage, PROMPT_KEY, SETTINGS_KEY);
    for (const name of ['send-message', 'upload-url', 'client-config']) {
      const fn = chatFactory.functions[name].function;
      if (visionModelId) fn.addEnvironment('AGENT_VISION_MODEL_ID', visionModelId);
      if (voiceOn) {
        fn.addEnvironment('VOICE_SETTINGS_PARAMETER_NAME', voiceParameterName);
        this.promptParameter.grantRead(fn, VOICE_KEY);
      }
    }

    if (configApi) {
      new AgentConfigApi(this, 'ConfigApi', {
        params,
        ...configApi,
        promptParameter: this.promptParameter,
        promptKey: PROMPT_KEY,
        settingsKey: SETTINGS_KEY,
        guardrailKey: GUARDRAIL_KEY,
        longTermMemoryMode: agent.memoryMode,
        rateLimitPerHour: agent.rateLimitPerHour,
        defaultModel: { id: agent.modelId, temperature: MODEL_TEMPERATURE, maxTokens: MODEL_MAX_TOKENS },
      });
    }

    new CfnOutput(this, 'AgentPromptParameterName', {
      value: promptParameterName,
      description: 'Parameter Store JSON with the AI agent base prompt and on/off switch',
      exportName: `${prefix}-AgentPromptParameterName`,
    });
    if (this.runtime) {
      new CfnOutput(this, 'AgentRuntimeArn', {
        value: this.runtime.agentRuntimeArn,
        description: 'Bedrock AgentCore runtime of the web chat AI agent',
        exportName: `${prefix}-AgentRuntimeArn`,
      });
    } else {
      new CfnOutput(this, 'AgentFunctionName', {
        value: this.agentFunction!.functionName,
        description: 'Lambda function of the web chat AI agent',
        exportName: `${prefix}-AgentFunctionName`,
      });
    }
    if (this.memory) {
      new CfnOutput(this, 'AgentMemoryId', {
        value: this.memory.memoryId,
        description: 'AgentCore Memory of the web chat AI agent',
        exportName: `${prefix}-AgentMemoryId`,
      });
    }
    new CfnOutput(this, 'AgentJobsDeadLetterQueueUrl', {
      value: this.jobsDeadLetterQueue.queueUrl,
      description: 'Agent jobs that failed twice (the worker could not even start them)',
      exportName: `${prefix}-AgentJobsDeadLetterQueueUrl`,
    });
  }

  /**
   * Voice (VOICE_PROVIDER=polly): the worker transcribes the user's voice notes with
   * Amazon Transcribe and reads answers aloud with Amazon Polly, and the Voz
   * screen API (voice-config) edits the settings in Parameter Store.
   *
   * Polly and Transcribe have no resource-level permissions for these actions,
   * so they are on `*`; reading and deleting a transcription job is scoped to
   * the jobs this worker names (`chat-transcribe-*`).
   */
  private addVoice(worker: lambda.Function, chatFactory: ChatFactory, parameterName: string, prefix: string): void {
    const stack = Stack.of(this);
    this.promptParameter.grantRead(worker, VOICE_KEY);
    worker.addToRolePolicy(new iam.PolicyStatement({ sid: 'ReadAnswersAloud', actions: ['polly:SynthesizeSpeech'], resources: ['*'] }));
    worker.addToRolePolicy(new iam.PolicyStatement({ sid: 'StartAudioTranscriptions', actions: ['transcribe:StartTranscriptionJob'], resources: ['*'] }));
    worker.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ReadAudioTranscriptions',
        actions: ['transcribe:GetTranscriptionJob', 'transcribe:DeleteTranscriptionJob'],
        resources: [`arn:${stack.partition}:transcribe:${stack.region}:${stack.account}:transcription-job/${TRANSCRIBE_JOB_NAME_PREFIX}*`],
      })
    );
    // Transcribe reads the voice note with the worker's own permissions (the `agent` media grant).
    const config = chatFactory.addFunction(
      {
        name: 'voice-config',
        description: 'The Voz screen: voice settings, Spanish Polly voices and a sample to listen to',
        routes: [
          { path: '/admin/voice', method: 'GET' },
          { path: '/admin/voice', method: 'PUT' },
          { path: '/admin/voice/preview', method: 'POST' },
        ],
        tables: 'read',
        usage: 'write',
      },
      { VOICE_SETTINGS_PARAMETER_NAME: parameterName }
    );
    this.promptParameter.grantRead(config.function, VOICE_KEY);
    this.promptParameter.grantWrite(config.function, VOICE_KEY);
    config.function.addToRolePolicy(
      new iam.PolicyStatement({ sid: 'ListAndPreviewVoices', actions: ['polly:DescribeVoices', 'polly:SynthesizeSpeech'], resources: ['*'] })
    );
    new CfnOutput(this, 'VoiceSettingsParameterName', {
      value: parameterName,
      description: 'Parameter Store JSON with the voice settings the Voz screen edits',
      exportName: `${prefix}-VoiceSettingsParameterName`,
    });
  }

  /** What the agent's own code needs: the model (and the Claude family the prompt manager may pick). */
  private grantAgent(role: iam.IRole, modelId: string): void {
    for (const statement of [...bedrockInvokeStatements(Stack.of(this), modelId), ...claudeFamilyStatements(Stack.of(this))]) {
      role.addToPrincipalPolicy(statement);
    }
  }
}

/**
 * Bedrock InvokeModel scoped to the configured model. Bedrock has no grant
 * API; an inference profile needs both the profile in this account and the
 * foundation model it routes to in every region of the profile (a global
 * profile's model ARN has no region), and the condition keeps that second leg
 * usable only through this profile.
 */
/**
 * The prompt manager lets a developer pick any Claude model (an inference
 * profile of the account) and stores the instructions in Bedrock Prompt
 * Management: invoke on the Claude family through its profiles, and read the
 * prompts of this account.
 */
export function claudeFamilyStatements(stack: Stack): iam.PolicyStatement[] {
  const { account, partition, region } = stack;
  const actions = ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'];
  const profiles = `arn:${partition}:bedrock:${region}:${account}:inference-profile/*anthropic.claude-*`;
  return [
    new iam.PolicyStatement({ sid: 'InvokeClaudeInferenceProfiles', actions, resources: [profiles] }),
    new iam.PolicyStatement({
      sid: 'InvokeClaudeModelsThroughProfiles',
      actions,
      resources: [`arn:${partition}:bedrock:*::foundation-model/anthropic.claude-*`],
      conditions: { StringLike: { 'bedrock:InferenceProfileArn': profiles } },
    }),
    new iam.PolicyStatement({
      sid: 'ReadPromptManagement',
      actions: ['bedrock:GetPrompt'],
      resources: [`arn:${partition}:bedrock:${region}:${account}:prompt/*`],
    }),
  ];
}

export function bedrockInvokeStatements(stack: Stack, modelId: string, sidPrefix = 'Agent'): iam.PolicyStatement[] {
  const { account, partition, region } = stack;
  const actions = ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'];
  const [geography, ...rest] = modelId.split('.');
  if (!INFERENCE_PROFILE_GEOGRAPHIES.includes(geography) || rest.length < 2) {
    return [
      new iam.PolicyStatement({
        sid: `Invoke${sidPrefix}Model`,
        actions,
        resources: [`arn:${partition}:bedrock:${region}::foundation-model/${modelId}`],
      }),
    ];
  }
  const profileArn = `arn:${partition}:bedrock:${region}:${account}:inference-profile/${modelId}`;
  return [
    new iam.PolicyStatement({ sid: `Invoke${sidPrefix}InferenceProfile`, actions, resources: [profileArn] }),
    new iam.PolicyStatement({
      sid: `Invoke${sidPrefix}ModelThroughProfile`,
      actions,
      resources: [`arn:${partition}:bedrock:*::foundation-model/${rest.join('.')}`],
      conditions: { StringLike: { 'bedrock:InferenceProfileArn': profileArn } },
    }),
  ];
}
