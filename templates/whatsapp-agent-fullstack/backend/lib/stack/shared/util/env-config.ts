import * as dotenv from 'dotenv';

export interface EnvironmentConfig {
  account?: string;
  region?: string;
}

export interface ParamsConfig {
  envName: string;
  projectName: string;
  isProd: boolean;
}

export interface EntraIdConfig {
  enabled: boolean;
  clientId?: string;
  clientSecret?: string;
  issuerUrl?: string;
}

export interface GoogleConfig {
  enabled: boolean;
  clientId?: string;
  clientSecret?: string;
}

export type EmailMfaConfig = { enabled: false } | { enabled: true; fromEmail: string };

export const SSO_PROVIDER_NAMES = ['microsoft', 'google'] as const;
export type SsoProviderName = (typeof SSO_PROVIDER_NAMES)[number];

/** Where Cognito may send the browser back to: the frontend's routes. */
export const DEFAULT_AUTH_CALLBACK_URLS = ['http://localhost:5173/auth/callback'];
export const DEFAULT_AUTH_LOGOUT_URLS = ['http://localhost:5173/login'];

export interface CognitoConfig {
  /** Hosted UI domain prefix; set whenever SSO_PROVIDERS lists a provider. */
  domainPrefix?: string;
  entraId: EntraIdConfig;
  google?: GoogleConfig;
  emailMfa: EmailMfaConfig;
  /** AUTH_CALLBACK_URLS; defaults to DEFAULT_AUTH_CALLBACK_URLS. */
  callbackUrls?: string[];
  /** AUTH_LOGOUT_URLS; defaults to DEFAULT_AUTH_LOGOUT_URLS. */
  logoutUrls?: string[];
}

/**
 * WhatsApp settings, from .env (gitignored): the phone number ARN carries the
 * AWS account id, so it must not live in a committed file. WhatsAppFactory
 * writes them to a Parameter Store parameter the Lambdas read at runtime, so
 * they can also be edited there without a deploy.
 */
export interface WhatsAppConfig {
  phoneNumberId: string;
  businessAccountId: string;
  defaultPhonePrefix: string;
  autoReplyMessage: string;
  metaApiVersion: string;
  /**
   * Cognito group the WhatsApp API and realtime channel require. Empty when the
   * project has a single profile (WHATSAPP_REQUIRE_ADMIN=false): then any
   * signed-in user may use them, as the frontend shows them to everyone.
   */
  adminGroup: string;
  /** MEDIA_RETENTION_DAYS: files in the media bucket expire after this; unset = kept forever. */
  mediaRetentionDays?: number;
  /** MEDIA_URL_TTL_SECONDS: how long a presigned media URL works (default 900). */
  mediaUrlTtlSeconds?: number;
  /** USAGE_TIMEZONE: IANA time zone the usage days are counted in (default America/Santiago). */
  usageTimezone?: string;
}

export const AGENT_RUNTIMES = ['agentcore', 'lambda', 'none'] as const;
export type AgentRuntimeName = (typeof AGENT_RUNTIMES)[number];

export const AGENT_MEMORY_MODES = ['off', 'conversation', 'facts', 'facts_summaries'] as const;
export type AgentMemoryMode = (typeof AGENT_MEMORY_MODES)[number];

export const VOICE_PROVIDERS = ['none', 'polly'] as const;
export type VoiceProviderName = (typeof VOICE_PROVIDERS)[number];

export const RAG_PROVIDERS = ['none', 's3vectors', 'pgvector'] as const;
export type RagProviderName = (typeof RAG_PROVIDERS)[number];

export const DEFAULT_RAG_EMBEDDING_MODEL_ID = 'amazon.titan-embed-text-v2:0';
export const DEFAULT_RAG_TOP_K = 5;
export const DEFAULT_RAG_STRUCTURING_MODEL_ID = 'us.anthropic.claude-haiku-5-5';
export const DEFAULT_RAG_MIN_SCORE = 0.3;

export const DEFAULT_AGENT_MODEL_ID = 'us.anthropic.claude-haiku-5-5';
export const DEFAULT_AGENT_RATE_LIMIT_PER_HOUR = 30;
export const AGENT_BUSINESS_DESCRIPTION_MAX_LENGTH = 500;
export const HUMAN_MODE_TIMEOUT_MIN_MINUTES = 5;
export const HUMAN_MODE_TIMEOUT_MAX_MINUTES = 10080;

/**
 * The AI agent that answers WhatsApp (AgentFactory). `none` creates no agent
 * resource and leaves the fixed automatic reply in charge.
 */
export interface AgentConfig {
  /** AGENT_RUNTIME: AgentCore Runtime, a container Lambda, or no agent. */
  runtime: AgentRuntimeName;
  /** AGENT_MODEL_ID: Bedrock model id or cross-region inference profile id. */
  modelId: string;
  /** AGENT_BUSINESS_DESCRIPTION: seeds the base prompt. */
  businessDescription: string;
  /** AGENT_MEMORY_MODE: which AgentCore Memory strategies, or no memory. */
  memoryMode: AgentMemoryMode;
  /** AGENT_RATE_LIMIT_PER_HOUR: agent turns per customer per hour; null (empty) = no limit. */
  rateLimitPerHour: number | null;
  /**
   * HUMAN_MODE_TIMEOUT_MINUTES: how long a conversation left with a person may stay quiet before
   * the next customer message asks who to continue with; 0 = no limit.
   */
  humanModeTimeoutMinutes: number;
  /** AGENT_BUSINESS_API_URL: optional HTTPS API the agent tools may call. */
  businessApiUrl?: string;
  /**
   * VOICE_PROVIDER: `polly` adds voice notes (Amazon Transcribe) and audio answers
   * (Amazon Polly) and the Voz screen; `none` (the default) deploys none of it.
   */
  voiceProvider?: VoiceProviderName;
  /**
   * RAG_PROVIDER: where the knowledge base vectors live. `s3vectors` adds an S3 Vectors store, the
   * knowledge-search Lambda and the agent's search_knowledge tool; `none` (the default) deploys none of it.
   */
  ragProvider?: RagProviderName;
  /**
   * RAG_PGVECTOR_SECRET_ARN (pgvector only): the Secrets Manager secret with the Postgres connection
   * (host, port, database, user, password, sslMode). The stack never creates the database.
   */
  ragPgvectorSecretArn?: string;
  /**
   * RAG_VPC_ID, RAG_SUBNET_IDS and RAG_SECURITY_GROUP_IDS (optional, pgvector in a private database): the
   * knowledge Lambdas join an existing VPC. The stack never creates a VPC or a NAT gateway.
   */
  ragVpc?: { vpcId: string; subnetIds: string[]; securityGroupIds: string[] };
  /** RAG_EMBEDDING_MODEL_ID: Bedrock embeddings model (1024 dimensions). */
  ragEmbeddingModelId?: string;
  /** RAG_STRUCTURING_MODEL_ID: Claude model that groups a document's sections into fragments (Conocimiento tab). */
  ragStructuringModelId?: string;
  /** RAG_TOP_K: fragments the search returns at most. */
  ragTopK?: number;
  /** RAG_MIN_SCORE: similarity (0 to 1) under which a fragment is dropped. */
  ragMinScore?: number;
  /**
   * AGENT_VISION_MODEL_ID: Bedrock model (or inference profile) id that reads the images and
   * documents customers send, for the agent. Unset = files reach the agent as a placeholder.
   */
  visionModelId?: string;
  /**
   * AGENT_NARRATION_MODEL_ID: Bedrock model id that retells an answer as natural speech before
   * Polly reads it. Needs VOICE_PROVIDER=polly. Unset = the answer is read as it is.
   */
  narrationModelId?: string;
  /**
   * AGENT_INTERACTIVE_REPLIES: lets the agent offer reply buttons, a list or a location pin
   * with its answer (true); unset or false = text answers only.
   */
  interactiveReplies?: boolean;
}

/** A Bedrock model id (`anthropic.claude-...`) or inference profile id (`us.anthropic.claude-...`). */
export const BEDROCK_MODEL_ID_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+(:[0-9]+)?$/;

export interface AppConfig {
  env: EnvironmentConfig;
  params: ParamsConfig;
  cognito: CognitoConfig;
  whatsapp: WhatsAppConfig;
  /** USERS_API_ENABLED: wire the /admin/users API of the Usuarios screen. */
  usersApiEnabled: boolean;
  agent: AgentConfig;
  /** DEVELOPER_EMAILS: users the deploy puts in the hidden developer role. */
  developerEmails: string[];
}

function optionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

function requiredEnv(name: string): string {
  const value = optionalEnv(name);
  if (!value) {
    console.error(`Error: The environment variable ${name} is not defined`);
    process.exit(1);
  }
  return value;
}

function listEnv(name: string): string[] {
  return (process.env[name] ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function choiceEnv<T extends string>(name: string, choices: readonly T[], fallback: T): T {
  const value = optionalEnv(name)?.toLowerCase() ?? fallback;
  if (!(choices as readonly string[]).includes(value)) {
    console.error(`Error: ${name} must be one of ${choices.join(', ')}; got ${value}`);
    process.exit(1);
  }
  return value as T;
}

/** An optional Bedrock model or inference profile id: unset (or empty) is undefined, a malformed one fails fast. */
function optionalModelId(name: string): string | undefined {
  const value = optionalEnv(name);
  if (value !== undefined && !BEDROCK_MODEL_ID_PATTERN.test(value)) {
    console.error(`Error: ${name} must be empty or a Bedrock model or inference profile id, e.g. us.anthropic.claude-haiku-4-5`);
    process.exit(1);
  }
  return value;
}

/**
 * The agent settings. An unset AGENT_RUNTIME means no agent, so a project
 * generated before the agent existed keeps deploying exactly as it did.
 */
function agentEnv(): AgentConfig {
  const runtime = choiceEnv('AGENT_RUNTIME', AGENT_RUNTIMES, 'none');
  const memoryMode = choiceEnv('AGENT_MEMORY_MODE', AGENT_MEMORY_MODES, 'conversation');

  const modelId = optionalEnv('AGENT_MODEL_ID') ?? DEFAULT_AGENT_MODEL_ID;
  if (!BEDROCK_MODEL_ID_PATTERN.test(modelId)) {
    console.error('Error: AGENT_MODEL_ID must be a Bedrock model or inference profile id, e.g. us.anthropic.claude-haiku-5-5');
    process.exit(1);
  }

  const businessDescription = optionalEnv('AGENT_BUSINESS_DESCRIPTION') ?? '';
  if (businessDescription.length > AGENT_BUSINESS_DESCRIPTION_MAX_LENGTH) {
    console.error(`Error: AGENT_BUSINESS_DESCRIPTION must be at most ${AGENT_BUSINESS_DESCRIPTION_MAX_LENGTH} characters`);
    process.exit(1);
  }

  // Unset keeps the default; set but empty means no limit.
  const rateLimit = process.env.AGENT_RATE_LIMIT_PER_HOUR?.trim();
  if (rateLimit &&  !/^[1-9][0-9]{0,3}$/.test(rateLimit)) {
    console.error('Error: AGENT_RATE_LIMIT_PER_HOUR must be a whole number from 1 to 9999, e.g. 30');
    process.exit(1);
  }

  const humanTimeout = process.env.HUMAN_MODE_TIMEOUT_MINUTES?.trim() || '0';
  const humanModeTimeoutMinutes = Number(humanTimeout);
  if (
    !/^[0-9]{1,5}$/.test(humanTimeout) ||
    (humanModeTimeoutMinutes !== 0 &&
      (humanModeTimeoutMinutes < HUMAN_MODE_TIMEOUT_MIN_MINUTES || humanModeTimeoutMinutes > HUMAN_MODE_TIMEOUT_MAX_MINUTES))
  ) {
    console.error(
      `Error: HUMAN_MODE_TIMEOUT_MINUTES must be 0 (no limit) or a whole number from ${HUMAN_MODE_TIMEOUT_MIN_MINUTES} to ${HUMAN_MODE_TIMEOUT_MAX_MINUTES}`
    );
    process.exit(1);
  }

  const voiceProvider = choiceEnv('VOICE_PROVIDER', VOICE_PROVIDERS, 'none');

  const ragProvider = choiceEnv('RAG_PROVIDER', RAG_PROVIDERS, 'none');
  const ragPgvectorSecretArn = optionalEnv('RAG_PGVECTOR_SECRET_ARN');
  if (ragProvider === 'pgvector' && !ragPgvectorSecretArn) {
    console.error('Error: RAG_PROVIDER=pgvector needs RAG_PGVECTOR_SECRET_ARN (the Secrets Manager secret with the database connection)');
    process.exit(1);
  }
  if (ragPgvectorSecretArn && !/^arn:aws[a-z-]*:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:[A-Za-z0-9/_+=.@-]+$/.test(ragPgvectorSecretArn)) {
    console.error('Error: RAG_PGVECTOR_SECRET_ARN must be a Secrets Manager secret ARN');
    process.exit(1);
  }
  const ragVpcId = optionalEnv('RAG_VPC_ID');
  const ragSubnetIds = listEnv('RAG_SUBNET_IDS');
  const ragSecurityGroupIds = listEnv('RAG_SECURITY_GROUP_IDS');
  if (ragVpcId !== undefined) {
    if (!/^vpc-[0-9a-f]{8,17}$/.test(ragVpcId) || ragSubnetIds.length === 0) {
      console.error('Error: RAG_VPC_ID must be a vpc-... id and needs RAG_SUBNET_IDS (comma-separated subnet ids)');
      process.exit(1);
    }
    const badIds = [...ragSubnetIds.filter((id) => !/^subnet-[0-9a-f]{8,17}$/.test(id)), ...ragSecurityGroupIds.filter((id) => !/^sg-[0-9a-f]{8,17}$/.test(id))];
    if (badIds.length > 0) {
      console.error(`Error: invalid ids in RAG_SUBNET_IDS or RAG_SECURITY_GROUP_IDS: ${badIds.join(', ')}`);
      process.exit(1);
    }
  } else if (ragSubnetIds.length > 0 || ragSecurityGroupIds.length > 0) {
    console.error('Error: RAG_SUBNET_IDS and RAG_SECURITY_GROUP_IDS need RAG_VPC_ID');
    process.exit(1);
  }
  const ragEmbeddingModelId = optionalModelId('RAG_EMBEDDING_MODEL_ID') ?? DEFAULT_RAG_EMBEDDING_MODEL_ID;
  const ragStructuringModelId = optionalModelId('RAG_STRUCTURING_MODEL_ID') ?? DEFAULT_RAG_STRUCTURING_MODEL_ID;
  const ragTopKRaw = process.env.RAG_TOP_K?.trim() || String(DEFAULT_RAG_TOP_K);
  if (!/^[1-9][0-9]?$/.test(ragTopKRaw) || Number(ragTopKRaw) > 20) {
    console.error('Error: RAG_TOP_K must be a whole number from 1 to 20');
    process.exit(1);
  }
  const ragMinScoreRaw = process.env.RAG_MIN_SCORE?.trim() || String(DEFAULT_RAG_MIN_SCORE);
  const ragMinScore = Number(ragMinScoreRaw);
  if (!Number.isFinite(ragMinScore) || ragMinScore < 0 || ragMinScore > 1) {
    console.error('Error: RAG_MIN_SCORE must be a number from 0 to 1');
    process.exit(1);
  }

  const visionModelId = optionalModelId('AGENT_VISION_MODEL_ID');
  let narrationModelId = optionalModelId('AGENT_NARRATION_MODEL_ID');
  if (narrationModelId && voiceProvider !== 'polly') {
    console.warn('Warning: AGENT_NARRATION_MODEL_ID is ignored unless VOICE_PROVIDER=polly');
    narrationModelId = undefined;
  }
  const interactiveReplies = process.env.AGENT_INTERACTIVE_REPLIES?.trim().toLowerCase() === 'true';

  const businessApiUrl = optionalEnv('AGENT_BUSINESS_API_URL');
  if (businessApiUrl !== undefined && !/^https:\/\/[^\s]+$/.test(businessApiUrl)) {
    console.error('Error: AGENT_BUSINESS_API_URL must be empty or an https:// URL');
    process.exit(1);
  }

  return {
    runtime,
    modelId,
    businessDescription,
    memoryMode,
    rateLimitPerHour: rateLimit === undefined ? DEFAULT_AGENT_RATE_LIMIT_PER_HOUR : rateLimit === '' ? null : Number(rateLimit),
    humanModeTimeoutMinutes,
    businessApiUrl,
    voiceProvider,
    ragProvider,
    ragPgvectorSecretArn,
    ragVpc: ragVpcId ? { vpcId: ragVpcId, subnetIds: ragSubnetIds, securityGroupIds: ragSecurityGroupIds } : undefined,
    ragEmbeddingModelId,
    ragStructuringModelId,
    ragTopK: Number(ragTopKRaw),
    ragMinScore,
    visionModelId,
    narrationModelId,
    interactiveReplies,
  };
}

function ssoProvidersEnv(): SsoProviderName[] {
  const listed = listEnv('SSO_PROVIDERS').map((item) => item.toLowerCase());
  const unknown = listed.filter((item) => !(SSO_PROVIDER_NAMES as readonly string[]).includes(item));
  if (unknown.length > 0) {
    console.error(`Error: SSO_PROVIDERS accepts ${SSO_PROVIDER_NAMES.join(', ')} (comma-separated); got ${unknown.join(', ')}`);
    process.exit(1);
  }
  return listed as SsoProviderName[];
}

/**
 * Whether a provider listed in SSO_PROVIDERS can be created. With none of its
 * credentials set it is left out with a warning instead of failing: the first
 * deploy has to happen without them, because it is what creates the Hosted UI
 * domain whose redirect URI the provider's app registration needs.
 */
function federatedProviderReady(label: string, names: string[]): boolean {
  const missing = names.filter((name) => !optionalEnv(name));
  if (missing.length === names.length) {
    console.warn(`Warning: SSO_PROVIDERS lists ${label} but ${names.join(', ')} are empty; ${label} sign-in is not created until they are set`);
    return false;
  }
  if (missing.length > 0) {
    console.error(`Error: SSO_PROVIDERS lists ${label} but ${missing.join(', ')} is missing`);
    process.exit(1);
  }
  return true;
}

function urlListEnv(name: string, fallback: string[]): string[] {
  const urls = listEnv(name);
  const invalid = urls.filter((url) => !/^https?:\/\/[^\s]+$/.test(url));
  if (invalid.length > 0) {
    console.error(`Error: ${name} must be comma-separated http(s) URLs; got ${invalid.join(', ')}`);
    process.exit(1);
  }
  return urls.length > 0 ? urls : fallback;
}

/** AWS_REGION, or AWS_REGION_OTHER when the project was generated with the region "other". */
function regionEnv(): string | undefined {
  const region = optionalEnv('AWS_REGION');
  if (region !== 'other') return region;
  const typed = optionalEnv('AWS_REGION_OTHER');
  if (!typed || !/^[a-z]{2}(-[a-z]+)+-[0-9]$/.test(typed)) {
    console.error('Error: AWS_REGION=other needs AWS_REGION_OTHER to be a region code, e.g. eu-central-1');
    process.exit(1);
  }
  return typed;
}

export function loadEnvironment(): AppConfig {
  dotenv.config({ quiet: true });

  const envName = requiredEnv('ENV_NAME');
  const projectName = requiredEnv('PROJECT_NAME');

  const env: EnvironmentConfig = {
    account: optionalEnv('AWS_ACCOUNT_ID'),
    region: regionEnv(),
  };

  const params: ParamsConfig = {
    envName,
    projectName,
    isProd: envName === 'prod',
  };

  // Sign in with Microsoft (Entra ID) and/or Google, through the Cognito Hosted UI.
  const ssoProviders = ssoProvidersEnv();
  const entraIdEnabled =
    ssoProviders.includes('microsoft') &&
    federatedProviderReady('microsoft', ['ENTRA_ID_CLIENT_ID', 'ENTRA_ID_CLIENT_SECRET', 'ENTRA_ID_ISSUER_URL']);
  if (entraIdEnabled && !/^https:\/\/[^\s<>]+$/.test(requiredEnv('ENTRA_ID_ISSUER_URL'))) {
    console.error('Error: ENTRA_ID_ISSUER_URL must look like https://login.microsoftonline.com/<tenant-id>/v2.0');
    process.exit(1);
  }
  const googleEnabled =
    ssoProviders.includes('google') &&
    federatedProviderReady('google', ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);

  // Email OTP as a second sign-in step. Cognito sends the code through SES, so
  // the sender must be a verified SES identity in the deployment region.
  const emailMfaEnabledValue = process.env.EMAIL_MFA_ENABLED?.trim();
  if (emailMfaEnabledValue && emailMfaEnabledValue !== 'true' && emailMfaEnabledValue !== 'false') {
    console.error('Error: EMAIL_MFA_ENABLED must be true, false, empty, or undefined');
    process.exit(1);
  }
  const emailMfa: EmailMfaConfig =
    emailMfaEnabledValue === 'true'
      ? { enabled: true, fromEmail: requiredEnv('SES_FROM_EMAIL') }
      : { enabled: false };
  if (emailMfa.enabled && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailMfa.fromEmail)) {
    console.error('Error: SES_FROM_EMAIL must be an email address, e.g. no-reply@example.com');
    process.exit(1);
  }

  const cognito: CognitoConfig = {
    // Hosted UI domain prefix, only needed for federation; derived from the
    // resource-name convention so it does not require manual configuration.
    domainPrefix: ssoProviders.length > 0 ? `${projectName}-${envName}` : undefined,
    entraId: {
      enabled: entraIdEnabled,
      clientId: optionalEnv('ENTRA_ID_CLIENT_ID'),
      clientSecret: optionalEnv('ENTRA_ID_CLIENT_SECRET'),
      issuerUrl: optionalEnv('ENTRA_ID_ISSUER_URL'),
    },
    google: {
      enabled: googleEnabled,
      clientId: optionalEnv('GOOGLE_CLIENT_ID'),
      clientSecret: optionalEnv('GOOGLE_CLIENT_SECRET'),
    },
    emailMfa,
    callbackUrls: urlListEnv('AUTH_CALLBACK_URLS', DEFAULT_AUTH_CALLBACK_URLS),
    logoutUrls: urlListEnv('AUTH_LOGOUT_URLS', DEFAULT_AUTH_LOGOUT_URLS),
  };

  const whatsapp: WhatsAppConfig = {
    phoneNumberId: optionalEnv('WHATSAPP_PHONE_NUMBER_ID') ?? '',
    businessAccountId: optionalEnv('WHATSAPP_BUSINESS_ACCOUNT_ID') ?? '',
    defaultPhonePrefix: (optionalEnv('WHATSAPP_DEFAULT_PHONE_PREFIX') ?? '').replace(/^\+/, ''),
    autoReplyMessage: optionalEnv('WHATSAPP_AUTO_REPLY_MESSAGE') ?? '',
    metaApiVersion: optionalEnv('WHATSAPP_META_API_VERSION') ?? 'v20.0',
    adminGroup:
      process.env.WHATSAPP_REQUIRE_ADMIN?.trim() === 'false'
        ? ''
        : (optionalEnv('WHATSAPP_ADMIN_GROUP') ?? 'admin'),
  };
  if (whatsapp.defaultPhonePrefix && !/^[0-9]{1,3}$/.test(whatsapp.defaultPhonePrefix)) {
    console.error('Error: WHATSAPP_DEFAULT_PHONE_PREFIX must be 1 to 3 digits, e.g. 56');
    process.exit(1);
  }
  const mediaRetentionDays = optionalEnv('MEDIA_RETENTION_DAYS');
  if (mediaRetentionDays !== undefined) {
    if (!/^[1-9][0-9]{0,4}$/.test(mediaRetentionDays)) {
      console.error('Error: MEDIA_RETENTION_DAYS must be empty (keep forever) or a positive number of days, e.g. 90');
      process.exit(1);
    }
    whatsapp.mediaRetentionDays = Number(mediaRetentionDays);
  }
  const mediaUrlTtlSeconds = optionalEnv('MEDIA_URL_TTL_SECONDS');
  if (mediaUrlTtlSeconds !== undefined) {
    // SigV4 presigned URLs cannot outlive 7 days.
    if (!/^[1-9][0-9]{0,5}$/.test(mediaUrlTtlSeconds) || Number(mediaUrlTtlSeconds) > 604800) {
      console.error('Error: MEDIA_URL_TTL_SECONDS must be 1 to 604800 seconds, e.g. 900');
      process.exit(1);
    }
    whatsapp.mediaUrlTtlSeconds = Number(mediaUrlTtlSeconds);
  }

  const usageTimezone = optionalEnv('USAGE_TIMEZONE');
  if (usageTimezone !== undefined) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: usageTimezone });
    } catch {
      console.error('Error: USAGE_TIMEZONE must be an IANA time zone name, e.g. America/Santiago');
      process.exit(1);
    }
    whatsapp.usageTimezone = usageTimezone;
  }

  const usersApiEnabled = process.env.USERS_API_ENABLED?.trim() === 'true';

  const agent = agentEnv();

  const developerEmails = listEnv('DEVELOPER_EMAILS').map((email) => email.toLowerCase());
  if (developerEmails.some((email) => !/^[^\s@,]+@[^\s@,]+$/.test(email))) {
    console.error('Error: DEVELOPER_EMAILS must be a comma-separated list of emails');
    process.exit(1);
  }

  return { env, params, cognito, whatsapp, usersApiEnabled, agent, developerEmails };
}

export const config: AppConfig = loadEnvironment();
