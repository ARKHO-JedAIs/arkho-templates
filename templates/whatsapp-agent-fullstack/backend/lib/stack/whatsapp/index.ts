import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CfnOutput, Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as appsync from 'aws-cdk-lib/aws-appsync';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Code } from 'aws-cdk-lib/aws-lambda';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import { AppSyncConstruct } from '../../construct/appsync-construct';
import { DynamoConstruct } from '../../construct/dynamo-construct';
import { LambdaConstruct } from '../../construct/lambda-construct';
import { S3Construct } from '../../construct/s3-construct';
import { SnsConstruct } from '../../construct/sns-construct';
import { SsmParametersConstruct } from '../../construct/ssm-parameters-construct';
import { AccessFactory } from '../access';
import { ApiFactory } from '../api';
import { CognitoFactory } from '../cognito';
import { LayerFactory } from '../layer';
import { ParamsConfig, WhatsAppConfig } from '../shared/util/env-config';
import { PYTHON_RUNTIME } from '../shared/util/runtime';

export interface WhatsAppFactoryProps {
  params: ParamsConfig;
  whatsapp: WhatsAppConfig;
  layerFactory: LayerFactory;
  cognitoFactory: CognitoFactory;
  apiFactory: ApiFactory;
  /** Roles and permissions: every function reads them, the realtime channel is authorized by them. */
  access?: AccessFactory;
}

const SCHEMA_FILE = 'src/graphql/schema.graphql';
// The subscription directive in the schema that WhatsAppFactory narrows to the
// admin group when one is configured.
const SUBSCRIBERS_MARKER = '@aws_cognito_user_pools # subscribers';
const CONFIGURATION_KEY = 'whatsappConfiguration';
/** The AppSync mutation every WhatsApp event goes through. */
export const PUBLISH_EVENT_FIELD = 'publishEvent';

/** Index of the conversations by recency: every item carries inbox = "all". */
export const INBOX_INDEX = 'by-recent';
/** Index of the messages by WhatsApp message id: delivery statuses and dedupe. */
export const MESSAGE_ID_INDEX = 'by-message-id';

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

/** One Lambda of the module, from its folder under src/lambda/whatsapp. */
export interface WhatsAppFunction {
  name: string;
  description: string;
  routes?: { path: string; method: string }[];
  tables: 'read' | 'write';
  sends?: boolean;
  /**
   * The usage table ("Uso y costos"): `read` serves the page; a function that
   * `sends` records its messages without asking, so `write` is implied.
   */
  usage?: 'read' | 'write';
  readsTemplates?: boolean;
  /** Creates, edits and deletes templates (and their header samples). */
  managesTemplates?: boolean;
  /** What the function does in the media bucket. */
  media?: 'download' | 'presign-read' | 'presign-upload' | 'send' | 'read-upload' | 'read-inbound';
  timeoutSeconds?: number;
}

/** Default lifetime of a presigned media URL (MEDIA_URL_TTL_SECONDS). */
export const DEFAULT_MEDIA_URL_TTL_SECONDS = 900;
export const DEFAULT_USAGE_TIMEZONE = 'America/Santiago';
const INBOUND_MEDIA_PREFIX = 'media/';
const OUTBOUND_MEDIA_PREFIX = 'outbound/';

// One Lambda per folder under src/lambda/whatsapp. `routes` expose it on the
// REST API behind the authorizer; ws-handler has none, SNS invokes it.
const FUNCTIONS: WhatsAppFunction[] = [
  // A video download runs inside the invocation, hence the longer timeout.
  { name: 'ws-handler', description: 'Receives WhatsApp messages and statuses from End User Messaging Social (SNS)', tables: 'write', sends: true, media: 'download', timeoutSeconds: 90 },
  { name: 'get-conversations', description: 'Lists or searches the WhatsApp conversations', routes: [{ path: '/whatsapp/conversations', method: 'GET' }], tables: 'read' },
  { name: 'mark-read', description: 'Resets the unread counter of a WhatsApp conversation', routes: [{ path: '/whatsapp/conversations/{phone}/read', method: 'PUT' }], tables: 'write' },
  { name: 'get-messages', description: 'Returns one WhatsApp conversation', routes: [{ path: '/whatsapp/messages', method: 'GET' }], tables: 'read', media: 'presign-read' },
  { name: 'send-message', description: 'Sends a WhatsApp text or media message from the web', routes: [{ path: '/whatsapp/messages', method: 'POST' }], tables: 'write', sends: true, media: 'send' },
  { name: 'media-upload-url', description: 'Presigns the upload of a file to send through WhatsApp', routes: [{ path: '/whatsapp/media/upload-url', method: 'POST' }], tables: 'read', media: 'presign-upload' },
  { name: 'get-templates', description: 'Lists the WhatsApp templates with their status', routes: [{ path: '/whatsapp/templates', method: 'GET' }], tables: 'read', readsTemplates: true },
  // A template with an image, video or document header carries a file.
  { name: 'send-template', description: 'Sends an approved WhatsApp template', routes: [{ path: '/whatsapp/templates/send', method: 'POST' }], tables: 'write', sends: true, readsTemplates: true, media: 'send' },
  {
    name: 'templates-admin',
    description: 'Creates, edits and deletes WhatsApp templates and uploads their header samples',
    routes: [
      { path: '/whatsapp/templates', method: 'POST' },
      { path: '/whatsapp/templates', method: 'DELETE' },
      { path: '/whatsapp/templates/{metaTemplateId}', method: 'PUT' },
      { path: '/whatsapp/templates/media', method: 'POST' },
    ],
    tables: 'read',
    managesTemplates: true,
    media: 'read-upload',
  },
  { name: 'usage-metrics', description: 'Usage of the assistant and its estimated cost, per day', routes: [{ path: '/whatsapp/usage', method: 'GET' }], tables: 'read', usage: 'read' },
  { name: 'put-control', description: 'Hands a conversation to a person or back to the automatic replies', routes: [{ path: '/whatsapp/control', method: 'PUT' }], tables: 'write' },
];

/**
 * The schema file with its subscription narrowed, written to a temp file
 * because AppSync reads the schema from a path.
 *
 * With a realtime authorizer (AccessFactory) the subscription takes the
 * AWS_LAMBDA mode: the function checks the `whatsapp` permission, so any role
 * given the inbox gets live updates. Without one it is narrowed to the admin
 * group, or open to every signed-in user when there is none.
 */
export function schemaFor(adminGroup: string, lambdaAuthorizer = false): string {
  let schema = readFileSync(SCHEMA_FILE, 'utf-8');
  if (!schema.includes(SUBSCRIBERS_MARKER)) {
    throw new Error(`${SCHEMA_FILE} lost its "${SUBSCRIBERS_MARKER}" marker`);
  }
  let directive = adminGroup
    ? `@aws_cognito_user_pools(cognito_groups: [${JSON.stringify(adminGroup)}])`
    : '@aws_cognito_user_pools';
  if (lambdaAuthorizer) {
    directive = '@aws_lambda';
    // The fields a Lambda-authorized subscriber reads need the mode too.
    schema = schema
      .replace('type Event @aws_iam @aws_cognito_user_pools {', 'type Event @aws_iam @aws_cognito_user_pools @aws_lambda {')
      .replace('ping: String! @aws_iam @aws_cognito_user_pools', 'ping: String! @aws_iam @aws_cognito_user_pools @aws_lambda');
  }
  const path = join(mkdtempSync(join(tmpdir(), 'whatsapp-schema-')), 'schema.graphql');
  writeFileSync(path, schema.replace(SUBSCRIBERS_MARKER, directive));
  return path;
}

/**
 * Everything WhatsApp, in one module so the rest of the backend stays as the
 * aws-cdk-serverless-backend template ships it.
 *
 * Inbound: the WABA (created from the End User Messaging Social console) sends
 * its notifications to the ws-handler SNS topic. A failed notification is
 * retried by Lambda and, after the retries, lands in a dead-letter queue
 * instead of being lost. Outbound: the functions call
 * socialmessaging:SendWhatsAppMessage with their IAM role, so no Meta token is
 * stored. Conversations and messages live in DynamoDB; every change is
 * announced on the AppSync events API the front subscribes to. Files received
 * and sent live in the private media bucket; the web only gets presigned URLs.
 */
export class WhatsAppFactory extends Construct {
  public readonly conversationsTable: DynamoConstruct;
  public readonly usageTable: DynamoConstruct;
  public readonly messagesTable: DynamoConstruct;
  public readonly topic: SnsConstruct;
  public readonly deadLetterQueue: sqs.Queue;
  public readonly eventsApi: AppSyncConstruct;
  public readonly mediaBucket: S3Construct;
  public readonly functions: Record<string, LambdaConstruct> = {};
  /** The whatsapp-configuration parameter (phone number id, WABA, auto reply). */
  public readonly parameters: SsmParametersConstruct;

  private readonly prefix: string;
  private readonly whatsapp: WhatsAppConfig;
  private readonly layerFactory: LayerFactory;
  private readonly apiFactory: ApiFactory;
  private readonly access?: AccessFactory;
  private readonly logging: { logRetention: RetentionDays; removalPolicy: RemovalPolicy };
  private readonly statements: Record<'send' | 'getMedia' | 'postMedia' | 'templates' | 'manageTemplates', iam.PolicyStatement>;

  constructor(scope: Construct, id: string, props: WhatsAppFactoryProps) {
    super(scope, id);

    const { params, whatsapp, layerFactory, cognitoFactory, apiFactory, access } = props;
    const { envName, projectName, isProd } = params;
    const { account, partition, region } = Stack.of(this);
    const prefix = `${projectName}-${envName}`;
    this.prefix = prefix;
    this.whatsapp = whatsapp;
    this.layerFactory = layerFactory;
    this.apiFactory = apiFactory;
    this.access = access;

    this.conversationsTable = new DynamoConstruct(this, 'ConversationsTable', {
      params,
      tableConfig: {
        tableName: `${prefix}-whatsapp-conversations`,
        partitionKey: { name: 'phone', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        globalSecondaryIndexes: [
          {
            indexName: INBOX_INDEX,
            partitionKey: { name: 'inbox', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'last_message_at', type: dynamodb.AttributeType.STRING },
          },
        ],
      },
    });

    // One item per billable event (an agent answer, a message, a template),
    // partitioned by local day; DynamoDB removes them after 400 days.
    this.usageTable = new DynamoConstruct(this, 'UsageTable', {
      params,
      tableConfig: {
        tableName: `${prefix}-whatsapp-usage`,
        partitionKey: { name: 'day', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'id', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        timeToLiveAttribute: 'expires_at',
      },
    });

    this.messagesTable = new DynamoConstruct(this, 'MessagesTable', {
      params,
      tableConfig: {
        tableName: `${prefix}-whatsapp-messages`,
        partitionKey: { name: 'phone', type: dynamodb.AttributeType.STRING },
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

    // The keys are the ones src/layer/.../common/whatsapp/config.py reads.
    const parameters = (this.parameters = new SsmParametersConstruct(this, 'Parameters', {
      params,
      parameterConfigs: [
        {
          key: CONFIGURATION_KEY,
          parameterName: `/${prefix}-whatsapp-configuration`,
          simpleName: false,
          stringValue: JSON.stringify({
            origination_phone_number_id: whatsapp.phoneNumberId,
            whatsapp_business_account_id: whatsapp.businessAccountId,
            meta_api_version: whatsapp.metaApiVersion,
            default_phone_prefix: whatsapp.defaultPhonePrefix,
            auto_reply_message: whatsapp.autoReplyMessage,
          }),
          dataType: ssm.ParameterDataType.TEXT,
          description: 'WhatsApp configuration: phone number id, WABA id, default prefix, auto reply',
        },
      ],
    }));

    this.eventsApi = new AppSyncConstruct(this, 'EventsApi', {
      params,
      apiName: `${prefix}-whatsapp-events`,
      schemaPath: schemaFor(whatsapp.adminGroup, Boolean(access)),
      defaultAuthorization: {
        authorizationType: appsync.AuthorizationType.USER_POOL,
        userPoolConfig: { userPool: cognitoFactory.cognitoConstruct.userPool },
      },
      additionalAuthorizationModes: [
        { authorizationType: appsync.AuthorizationType.IAM },
        ...(access
          ? [
              {
                authorizationType: appsync.AuthorizationType.LAMBDA,
                lambdaAuthorizerConfig: {
                  handler: access.realtimeAuthorizer.function,
                  resultsCacheTtl: Duration.minutes(5),
                },
              },
            ]
          : []),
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
    events.createResolver('Ping', {
      typeName: 'Query',
      fieldName: 'ping',
      requestMappingTemplate: appsync.MappingTemplate.fromString(PING_REQUEST),
      responseMappingTemplate: appsync.MappingTemplate.fromString(RESOLVER_RESPONSE),
    });

    // Received and sent files. Private: the web only gets presigned URLs.
    this.mediaBucket = new S3Construct(this, 'MediaBucket', {
      params,
      bucketConfig: {
        bucketName: `${prefix}-whatsapp-media`,
        encryption: { type: 's3Managed' },
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        // The browser PUTs to presigned URLs, which carry their own
        // authorization, so the origin is not what protects the bucket.
        cors: [
          {
            allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET, s3.HttpMethods.HEAD],
            allowedOrigins: apiFactory.corsOrigins,
            allowedHeaders: ['*'],
            maxAge: 3000,
          },
        ],
        lifecycleRules: [
          { id: 'AbortIncompleteUploads', abortIncompleteMultipartUploadAfter: Duration.days(1) },
          ...(whatsapp.mediaRetentionDays
            ? [{ id: 'ExpireMedia', expiration: Duration.days(whatsapp.mediaRetentionDays) }]
            : []),
        ],
      },
    });
    const mediaBucket = this.mediaBucket.bucket;
    // GetWhatsAppMessageMedia / PostWhatsAppMessageMedia act with the caller's
    // credentials (the role grants below). AWS does not document whether the
    // service also needs a bucket policy, so it is allowed on the two prefixes,
    // only on behalf of this account; remove it once a deploy proves it unused.
    mediaBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowEndUserMessagingSocialMedia',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal('social-messaging.amazonaws.com')],
        actions: ['s3:PutObject', 's3:GetObject'],
        resources: [
          mediaBucket.arnForObjects(`${INBOUND_MEDIA_PREFIX}*`),
          mediaBucket.arnForObjects(`${OUTBOUND_MEDIA_PREFIX}*`),
        ],
        conditions: { StringEquals: { 'aws:SourceAccount': account } },
      })
    );

    this.logging = {
      logRetention: RetentionDays.ONE_MONTH,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    };

    // The phone numbers and the WABA are created from the console, so their ids
    // are unknown at synth time: the scope is every one of this account.
    const sendStatement = new iam.PolicyStatement({
      actions: ['social-messaging:SendWhatsAppMessage'],
      resources: [`arn:${partition}:social-messaging:${region}:${account}:phone-number-id/*`],
    });
    const getMediaStatement = new iam.PolicyStatement({
      actions: ['social-messaging:GetWhatsAppMessageMedia'],
      resources: [`arn:${partition}:social-messaging:${region}:${account}:phone-number-id/*`],
    });
    const postMediaStatement = new iam.PolicyStatement({
      actions: ['social-messaging:PostWhatsAppMessageMedia'],
      resources: [`arn:${partition}:social-messaging:${region}:${account}:phone-number-id/*`],
    });
    const templatesStatement = new iam.PolicyStatement({
      actions: ['social-messaging:ListWhatsAppMessageTemplates', 'social-messaging:GetWhatsAppMessageTemplate'],
      resources: [`arn:${partition}:social-messaging:${region}:${account}:waba/*`],
    });
    // Service Authorization Reference: these four take only the waba resource
    // type and list no dependent actions.
    const manageTemplatesStatement = new iam.PolicyStatement({
      actions: [
        'social-messaging:CreateWhatsAppMessageTemplate',
        'social-messaging:UpdateWhatsAppMessageTemplate',
        'social-messaging:DeleteWhatsAppMessageTemplate',
        'social-messaging:CreateWhatsAppMessageTemplateMedia',
      ],
      resources: [`arn:${partition}:social-messaging:${region}:${account}:waba/*`],
    });

    this.statements = {
      send: sendStatement,
      getMedia: getMediaStatement,
      postMedia: postMediaStatement,
      templates: templatesStatement,
      manageTemplates: manageTemplatesStatement,
    };

    for (const definition of FUNCTIONS) {
      this.addFunction(definition);
    }

    // SNS invokes the ws-handler asynchronously: a raised error makes Lambda
    // retry it twice, and what still fails is kept here (14 days) instead of
    // being lost. Redrive it once the cause is fixed.
    this.deadLetterQueue = new sqs.Queue(this, 'WsHandlerDeadLetterQueue', {
      queueName: `${prefix}-whatsapp-ws-handler-dlq`,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    this.functions['ws-handler'].function.configureAsyncInvoke({
      retryAttempts: 2,
      onFailure: new SqsDestination(this.deadLetterQueue),
    });

    // End User Messaging Social does not support FIFO topics.
    this.topic = new SnsConstruct(this, 'WsHandlerTopic', {
      params,
      topicConfig: {
        topicName: `${prefix}-whatsapp-ws-handler`,
        displayName: 'WhatsApp messages and events for the ws-handler Lambda',
        enforceSSL: true,
      },
    });
    this.topic.addLambdaSubscription(this.functions['ws-handler'].function);
    // The service publishes the WABA notifications itself, so the permission is
    // a topic policy for its principal, scoped to this account.
    this.topic.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowEndUserMessagingSocialPublish',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal('social-messaging.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [this.topic.topicArn],
        conditions: {
          StringEquals: { 'aws:SourceAccount': account },
          ArnLike: { 'aws:SourceArn': `arn:${partition}:social-messaging:${region}:${account}:*` },
        },
      })
    );

    new CfnOutput(this, 'WhatsAppTopicArn', {
      value: this.topic.topicArn,
      description: 'Set it as the event destination of the WABA in End User Messaging Social',
      exportName: `${prefix}-WhatsAppTopicArn`,
    });
    new CfnOutput(this, 'WhatsAppEventsGraphqlUrl', {
      value: this.eventsApi.graphqlUrl,
      description: 'VITE_APPSYNC_URL of the frontend',
      exportName: `${prefix}-WhatsAppEventsGraphqlUrl`,
    });
    new CfnOutput(this, 'WhatsAppConfigurationParameterName', {
      value: parameters.getParameterName(CONFIGURATION_KEY),
      description: 'Parameter Store name of the WhatsApp configuration',
      exportName: `${prefix}-WhatsAppConfigurationParameterName`,
    });
    new CfnOutput(this, 'WhatsAppMediaBucketName', {
      value: this.mediaBucket.bucketName,
      description: 'Private bucket of the files received and sent through WhatsApp',
      exportName: `${prefix}-WhatsAppMediaBucketName`,
    });
    new CfnOutput(this, 'WhatsAppDeadLetterQueueUrl', {
      value: this.deadLetterQueue.queueUrl,
      description: 'Inbound WhatsApp notifications that failed after the retries',
      exportName: `${prefix}-WhatsAppDeadLetterQueueUrl`,
    });
  }

  /**
   * One more Lambda of the module, named `<prefix>-whatsapp-<name>`, with the
   * same environment and grants as the built-in ones plus `environment`. Other
   * modules (the AI agent's worker) use it to live next to the inbox code.
   */
  public addFunction(definition: WhatsAppFunction, environment: Record<string, string> = {}): LambdaConstruct {
    const { whatsapp } = this;
    const usageAccess = definition.usage ?? (definition.sends ? 'write' : undefined);
    const fn = new LambdaConstruct(this, `${definition.name}-lambda`, {
      functionName: `${this.prefix}-whatsapp-${definition.name}`,
      description: definition.description,
      code: Code.fromAsset(`src/lambda/whatsapp/${definition.name}`),
      handler: 'index.handler',
      runtime: PYTHON_RUNTIME,
      layers: [this.layerFactory.pythonCommonLayer.layer],
      timeout: Duration.seconds(definition.timeoutSeconds ?? 30),
      environment: {
        WHATSAPP_CONVERSATIONS_TABLE_NAME: this.conversationsTable.tableName,
        WHATSAPP_MESSAGES_TABLE_NAME: this.messagesTable.tableName,
        ...(usageAccess
          ? {
              WHATSAPP_USAGE_TABLE_NAME: this.usageTable.tableName,
              USAGE_TIMEZONE: whatsapp.usageTimezone ?? DEFAULT_USAGE_TIMEZONE,
            }
          : {}),
        WHATSAPP_CONFIGURATION_PARAMETER_NAME: this.parameters.getParameterName(CONFIGURATION_KEY),
        WHATSAPP_ADMIN_GROUP: whatsapp.adminGroup,
        APPSYNC_GRAPHQL_URL: this.eventsApi.graphqlUrl,
        ...(definition.media
          ? {
              WHATSAPP_MEDIA_BUCKET_NAME: this.mediaBucket.bucketName,
              MEDIA_URL_TTL_SECONDS: String(whatsapp.mediaUrlTtlSeconds ?? DEFAULT_MEDIA_URL_TTL_SECONDS),
            }
          : {}),
        ...environment,
      },
      logging: this.logging,
    });
    this.functions[definition.name] = fn;
    this.access?.grantRead(fn.function);

    if (definition.tables === 'write') {
      this.conversationsTable.table.grantReadWriteData(fn.function);
      this.messagesTable.table.grantReadWriteData(fn.function);
    } else {
      this.conversationsTable.table.grantReadData(fn.function);
      this.messagesTable.table.grantReadData(fn.function);
    }
    if (usageAccess === 'write') this.usageTable.table.grantWriteData(fn.function);
    if (usageAccess === 'read') this.usageTable.table.grantReadData(fn.function);
    this.parameters.grantRead(fn.function, CONFIGURATION_KEY);
    this.eventsApi.grantMutation(fn.function, PUBLISH_EVENT_FIELD);
    if (definition.sends) fn.function.addToRolePolicy(this.statements.send);
    if (definition.readsTemplates) fn.function.addToRolePolicy(this.statements.templates);
    if (definition.managesTemplates) fn.function.addToRolePolicy(this.statements.manageTemplates);
    this.grantMedia(fn, definition.media, this.statements.getMedia, this.statements.postMedia);

    for (const route of definition.routes ?? []) {
      this.apiFactory.restApi.addRoute({ path: route.path, method: route.method, lambda: fn.function });
    }
    return fn;
  }

  /**
   * Least privilege per function: ws-handler downloads into media/ (list,
   * write, copy and delete the original; read sent files), get-messages only
   * signs reads, media-upload-url only signs uploads to outbound/,
   * send-message and send-template check an upload and hand it to WhatsApp,
   * and templates-admin only checks an upload before Meta takes it as a
   * template header sample.
   */
  private grantMedia(
    fn: LambdaConstruct,
    access: WhatsAppFunction['media'],
    getMediaStatement: iam.PolicyStatement,
    postMediaStatement: iam.PolicyStatement
  ): void {
    if (!access) return;
    const bucket = this.mediaBucket.bucket;
    const inbound = bucket.arnForObjects(`${INBOUND_MEDIA_PREFIX}*`);
    const outbound = bucket.arnForObjects(`${OUTBOUND_MEDIA_PREFIX}*`);
    const role = fn.function;
    if (access === 'download') {
      role.addToRolePolicy(getMediaStatement);
      role.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['s3:ListBucket'],
          resources: [bucket.bucketArn],
          conditions: { StringLike: { 's3:prefix': [`${INBOUND_MEDIA_PREFIX}*`] } },
        })
      );
      role.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['s3:PutObject', 's3:GetObject', 's3:DeleteObject'],
          resources: [inbound],
        })
      );
      // Reactions and statuses re-announce sent messages with a fresh URL.
      role.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [outbound] }));
    } else if (access === 'presign-read') {
      role.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [inbound, outbound] }));
    } else if (access === 'presign-upload') {
      role.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [outbound] }));
    } else if (access === 'read-upload') {
      role.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [outbound] }));
    } else if (access === 'read-inbound') {
      role.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [inbound] }));
    } else {
      role.addToRolePolicy(postMediaStatement);
      role.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [outbound] }));
    }
  }
}
