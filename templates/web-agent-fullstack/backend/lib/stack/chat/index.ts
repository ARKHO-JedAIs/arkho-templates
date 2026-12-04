import { CfnOutput, Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as appsync from 'aws-cdk-lib/aws-appsync';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Code } from 'aws-cdk-lib/aws-lambda';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { AppSyncConstruct } from '../../construct/appsync-construct';
import { DynamoConstruct } from '../../construct/dynamo-construct';
import { LambdaConstruct } from '../../construct/lambda-construct';
import { S3Construct } from '../../construct/s3-construct';
import { AccessFactory } from '../access';
import { ApiFactory } from '../api';
import { CognitoFactory } from '../cognito';
import { LayerFactory } from '../layer';
import { ChatConfig, ParamsConfig } from '../shared/util/env-config';
import { PYTHON_RUNTIME } from '../shared/util/runtime';

export interface ChatFactoryProps {
  params: ParamsConfig;
  chat: ChatConfig;
  layerFactory: LayerFactory;
  cognitoFactory: CognitoFactory;
  apiFactory: ApiFactory;
  /** Roles and permissions: every function reads them, the realtime channel is authorized by them. */
  access: AccessFactory;
}

const SCHEMA_FILE = 'src/graphql/schema.graphql';
/** The AppSync mutation every chat event goes through. */
export const PUBLISH_EVENT_FIELD = 'publishEvent';
/** The prefix of a user's channel: `chat-<Cognito sub>`. */
export const CHANNEL_PREFIX = 'chat-';

/** Index of the messages by message id: updating one message (a transcript, a failure). */
export const MESSAGE_ID_INDEX = 'by-message-id';
/** Reserved sort key of the per-user counters in the conversations table. */
export const PROFILE_KEY = '#profile';

// Local resolver: the arguments are returned as the mutation result, which is
// what AppSync forwards to the subscribers of the event id.
const PUBLISH_EVENT_REQUEST = `
{
  "version": "2018-05-29",
  "payload": {
    "id": $util.toJson($ctx.args.id),
    "type": $util.toJson($ctx.args.type),
    "message": $util.toJson($ctx.args.message),
    "payload": $util.toJson($ctx.args.payload),
    "timestamp": $util.toJson($util.time.nowISO8601())
  }
}
`;
const PING_REQUEST = `{ "version": "2018-05-29", "payload": "pong" }`;
const RESOLVER_RESPONSE = `
#if($ctx.error)
  $util.error($ctx.error.message, $ctx.error.type)
#end
$util.toJson($ctx.result)
`;
// Runs when a client subscribes to `onEvent`: the Lambda authorizer
// (access/appsync-authorizer) puts the Cognito sub in the resolver context, and
// the only channel a user may listen to is their own, `chat-<sub>`.
const SUBSCRIBE_REQUEST = `
#set($sub = $util.defaultIfNull($ctx.identity.resolverContext.sub, ""))
#if($sub == "" || $ctx.args.id != "${CHANNEL_PREFIX}$sub")
  $util.unauthorized()
#end
{ "version": "2018-05-29", "payload": {} }
`;
const SUBSCRIBE_RESPONSE = `$util.toJson(null)`;

/** One Lambda of the module, from its folder under src/lambda/chat. */
export interface ChatFunction {
  name: string;
  description: string;
  routes?: { path: string; method: string }[];
  tables: 'read' | 'write';
  /** The usage table ("Uso y costos"): `read` serves the page, `write` records events. */
  usage?: 'read' | 'write';
  /** What the function does in the media bucket. */
  media?: 'presign-upload' | 'presign-read' | 'read-uploads' | 'delete' | 'agent';
  timeoutSeconds?: number;
}

/** Default lifetime of a presigned media URL (MEDIA_URL_TTL_SECONDS). */
export const DEFAULT_MEDIA_URL_TTL_SECONDS = 900;
export const DEFAULT_MAX_AUDIO_SECONDS = 120;
export const DEFAULT_USAGE_TIMEZONE = 'America/Santiago';
export const UPLOAD_PREFIX = 'uploads/';
export const REPLY_PREFIX = 'replies/';

// One Lambda per folder under src/lambda/chat. `routes` expose it on the REST
// API behind the authorizer; the agent worker has none, SQS invokes it.
const FUNCTIONS: ChatFunction[] = [
  { name: 'list-conversations', description: 'Lists the signed-in user\'s chats', routes: [{ path: '/chat/conversations', method: 'GET' }], tables: 'read' },
  {
    name: 'get-messages',
    description: 'Returns one page of one of the user\'s chats',
    routes: [{ path: '/chat/conversations/{chatId}/messages', method: 'GET' }],
    tables: 'read',
    media: 'presign-read',
  },
  {
    name: 'send-message',
    description: 'Stores what the user writes and queues it for the AI agent',
    routes: [{ path: '/chat/messages', method: 'POST' }],
    tables: 'write',
    media: 'read-uploads',
  },
  {
    name: 'delete-conversation',
    description: 'Deletes one of the user\'s chats with its messages and files',
    routes: [{ path: '/chat/conversations/{chatId}', method: 'DELETE' }],
    tables: 'write',
    media: 'delete',
  },
  {
    name: 'upload-url',
    description: 'Presigns the upload of the files a message carries',
    routes: [{ path: '/chat/uploads', method: 'POST' }],
    tables: 'read',
    media: 'presign-upload',
  },
  { name: 'client-config', description: 'What the chat may offer: voice notes, voice answers, images and files', routes: [{ path: '/chat/voice-config', method: 'GET' }], tables: 'read' },
  { name: 'usage-metrics', description: 'Usage of the assistant and its estimated cost, per day', routes: [{ path: '/chat/usage', method: 'GET' }], tables: 'read', usage: 'read' },
];

/**
 * The web chat, in one module so the rest of the backend stays as the
 * aws-cdk-serverless-backend template ships it.
 *
 * A signed-in user writes to the AI agent through the REST API; each chat and
 * its messages live in DynamoDB under the user's Cognito `sub`, the files in a
 * private bucket the browser reaches only through presigned URLs. The agent's
 * answers come back as events on an AppSync API (one channel per user,
 * `chat-<sub>`, enforced by a subscription resolver), so the front shows them
 * live. The agent itself (queue, worker, runtime) is AgentFactory's.
 */
export class ChatFactory extends Construct {
  public readonly conversationsTable: DynamoConstruct;
  public readonly usageTable: DynamoConstruct;
  public readonly messagesTable: DynamoConstruct;
  public readonly eventsApi: AppSyncConstruct;
  public readonly mediaBucket: S3Construct;
  public readonly functions: Record<string, LambdaConstruct> = {};

  private readonly prefix: string;
  private readonly chat: ChatConfig;
  private readonly layerFactory: LayerFactory;
  private readonly apiFactory: ApiFactory;
  private readonly access: AccessFactory;
  private readonly logging: { logRetention: RetentionDays; removalPolicy: RemovalPolicy };

  constructor(scope: Construct, id: string, props: ChatFactoryProps) {
    super(scope, id);

    const { params, chat, layerFactory, cognitoFactory, apiFactory, access } = props;
    const { envName, projectName, isProd } = params;
    const prefix = `${projectName}-${envName}`;
    this.prefix = prefix;
    this.chat = chat;
    this.layerFactory = layerFactory;
    this.apiFactory = apiFactory;
    this.access = access;

    // One item per user and chat; the PROFILE_KEY item holds the user's hourly counter.
    this.conversationsTable = new DynamoConstruct(this, 'ConversationsTable', {
      params,
      tableConfig: {
        tableName: `${prefix}-chat-conversations`,
        partitionKey: { name: 'user_id', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'chat_id', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      },
    });

    // One item per billable event (an agent answer, a message), partitioned by
    // local day; DynamoDB removes them after 400 days.
    this.usageTable = new DynamoConstruct(this, 'UsageTable', {
      params,
      tableConfig: {
        tableName: `${prefix}-chat-usage`,
        partitionKey: { name: 'day', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'id', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        timeToLiveAttribute: 'expires_at',
      },
    });

    // The messages of a chat: conversation_id is `<user_id>#<chat_id>`.
    this.messagesTable = new DynamoConstruct(this, 'MessagesTable', {
      params,
      tableConfig: {
        tableName: `${prefix}-chat-messages`,
        partitionKey: { name: 'conversation_id', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'date', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        globalSecondaryIndexes: [
          {
            indexName: MESSAGE_ID_INDEX,
            partitionKey: { name: 'message_id', type: dynamodb.AttributeType.STRING },
            projectionType: dynamodb.ProjectionType.KEYS_ONLY,
          },
        ],
      },
    });

    this.eventsApi = new AppSyncConstruct(this, 'EventsApi', {
      params,
      apiName: `${prefix}-chat-events`,
      schemaPath: SCHEMA_FILE,
      defaultAuthorization: {
        authorizationType: appsync.AuthorizationType.USER_POOL,
        userPoolConfig: { userPool: cognitoFactory.cognitoConstruct.userPool },
      },
      additionalAuthorizationModes: [
        { authorizationType: appsync.AuthorizationType.IAM },
        {
          authorizationType: appsync.AuthorizationType.LAMBDA,
          lambdaAuthorizerConfig: {
            handler: access.realtimeAuthorizer.function,
            resultsCacheTtl: Duration.minutes(5),
          },
        },
      ],
    });
    const events = this.eventsApi.addNoneDataSource('Events', {
      description: 'Local data source: events are only forwarded to their subscribers',
    });
    events.createResolver('PublishEvent', {
      typeName: 'Mutation',
      fieldName: PUBLISH_EVENT_FIELD,
      requestMappingTemplate: appsync.MappingTemplate.fromString(PUBLISH_EVENT_REQUEST),
      responseMappingTemplate: appsync.MappingTemplate.fromString(RESOLVER_RESPONSE),
    });
    events.createResolver('Subscribe', {
      typeName: 'Subscription',
      fieldName: 'onEvent',
      requestMappingTemplate: appsync.MappingTemplate.fromString(SUBSCRIBE_REQUEST),
      responseMappingTemplate: appsync.MappingTemplate.fromString(SUBSCRIBE_RESPONSE),
    });
    events.createResolver('Ping', {
      typeName: 'Query',
      fieldName: 'ping',
      requestMappingTemplate: appsync.MappingTemplate.fromString(PING_REQUEST),
      responseMappingTemplate: appsync.MappingTemplate.fromString(RESOLVER_RESPONSE),
    });

    // The files users upload and the voice answers. Private: the web only gets presigned URLs.
    this.mediaBucket = new S3Construct(this, 'MediaBucket', {
      params,
      bucketConfig: {
        bucketName: `${prefix}-chat-media`,
        encryption: { type: 's3Managed' },
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        // The browser PUTs to presigned URLs, which carry their own
        // authorization, so the origin is not what protects the bucket.
        cors: [
          {
            allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET, s3.HttpMethods.HEAD],
            allowedOrigins: ['*'],
            allowedHeaders: ['*'],
            maxAge: 3000,
          },
        ],
        lifecycleRules: [
          { id: 'AbortIncompleteUploads', abortIncompleteMultipartUploadAfter: Duration.days(1) },
          ...(chat.mediaRetentionDays ? [{ id: 'ExpireMedia', expiration: Duration.days(chat.mediaRetentionDays) }] : []),
        ],
      },
    });

    this.logging = {
      logRetention: RetentionDays.ONE_MONTH,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    };

    for (const definition of FUNCTIONS) {
      this.addFunction(definition);
    }

    new CfnOutput(this, 'ChatEventsGraphqlUrl', {
      value: this.eventsApi.graphqlUrl,
      description: 'VITE_APPSYNC_URL of the frontend',
      exportName: `${prefix}-ChatEventsGraphqlUrl`,
    });
    new CfnOutput(this, 'ChatMediaBucketName', {
      value: this.mediaBucket.bucketName,
      description: 'Private bucket of the files users upload and the voice answers',
      exportName: `${prefix}-ChatMediaBucketName`,
    });
  }

  /**
   * One more Lambda of the module, named `<prefix>-chat-<name>`, with the
   * same environment and grants as the built-in ones plus `environment`. Other
   * modules (the AI agent's worker) use it to live next to the chat code.
   */
  public addFunction(definition: ChatFunction, environment: Record<string, string> = {}): LambdaConstruct {
    const { chat } = this;
    const fn = new LambdaConstruct(this, `${definition.name}-lambda`, {
      functionName: `${this.prefix}-chat-${definition.name}`,
      description: definition.description,
      code: Code.fromAsset(`src/lambda/chat/${definition.name}`),
      handler: 'index.handler',
      runtime: PYTHON_RUNTIME,
      layers: [this.layerFactory.pythonCommonLayer.layer],
      timeout: Duration.seconds(definition.timeoutSeconds ?? 30),
      environment: {
        CHAT_CONVERSATIONS_TABLE_NAME: this.conversationsTable.tableName,
        CHAT_MESSAGES_TABLE_NAME: this.messagesTable.tableName,
        ...(definition.usage
          ? {
              CHAT_USAGE_TABLE_NAME: this.usageTable.tableName,
              USAGE_TIMEZONE: chat.usageTimezone ?? DEFAULT_USAGE_TIMEZONE,
            }
          : {}),
        APPSYNC_GRAPHQL_URL: this.eventsApi.graphqlUrl,
        CHAT_MAX_AUDIO_SECONDS: String(chat.maxAudioSeconds ?? DEFAULT_MAX_AUDIO_SECONDS),
        ...(definition.media
          ? {
              CHAT_MEDIA_BUCKET_NAME: this.mediaBucket.bucketName,
              MEDIA_URL_TTL_SECONDS: String(chat.mediaUrlTtlSeconds ?? DEFAULT_MEDIA_URL_TTL_SECONDS),
            }
          : {}),
        ...environment,
      },
      logging: this.logging,
    });
    this.functions[definition.name] = fn;
    this.access.grantRead(fn.function);

    if (definition.tables === 'write') {
      this.conversationsTable.table.grantReadWriteData(fn.function);
      this.messagesTable.table.grantReadWriteData(fn.function);
    } else {
      this.conversationsTable.table.grantReadData(fn.function);
      this.messagesTable.table.grantReadData(fn.function);
    }
    if (definition.usage === 'read') this.usageTable.table.grantReadData(fn.function);
    if (definition.usage === 'write') this.usageTable.table.grantWriteData(fn.function);
    this.eventsApi.grantMutation(fn.function, PUBLISH_EVENT_FIELD);
    this.grantMedia(fn, definition.media);

    for (const route of definition.routes ?? []) {
      this.apiFactory.restApi.addRoute({ path: route.path, method: route.method, lambda: fn.function });
    }
    return fn;
  }

  /**
   * Least privilege per function: the upload URL only signs writes under
   * `uploads/`, get-messages only signs reads, send-message checks an upload
   * exists (and signs its read), delete-conversation removes both prefixes
   * and the agent worker reads the uploads and writes the voice answers.
   */
  private grantMedia(fn: LambdaConstruct, access: ChatFunction['media']): void {
    if (!access) return;
    const bucket = this.mediaBucket.bucket;
    const uploads = bucket.arnForObjects(`${UPLOAD_PREFIX}*`);
    const replies = bucket.arnForObjects(`${REPLY_PREFIX}*`);
    const role = fn.function;
    const allow = (actions: string[], resources: string[]) =>
      role.addToRolePolicy(new iam.PolicyStatement({ actions, resources }));
    if (access === 'presign-upload') allow(['s3:PutObject'], [uploads]);
    else if (access === 'presign-read') allow(['s3:GetObject'], [uploads, replies]);
    else if (access === 'read-uploads') allow(['s3:GetObject'], [uploads]);
    else if (access === 'delete') allow(['s3:DeleteObject'], [uploads, replies]);
    else {
      allow(['s3:GetObject'], [uploads, replies]);
      allow(['s3:PutObject'], [replies]);
    }
  }
}
