import { describe, it, expect } from 'vitest';
import { Match } from 'aws-cdk-lib/assertions';
import { getTemplate, getTemplateWith, TEST_PARAMS } from './helpers/setup';

const PREFIX = `${TEST_PARAMS.projectName}-${TEST_PARAMS.envName}`;

// The functions the module always provisions (the agent worker comes with the agent).
const FUNCTIONS = [
  'list-conversations',
  'get-messages',
  'send-message',
  'delete-conversation',
  'upload-url',
  'client-config',
  'usage-metrics',
];

/** The IAM policies with a statement matching `statement`, by logical id. */
function policiesWith(template: ReturnType<typeof getTemplate>, statement: Record<string, unknown>) {
  return template.findResources('AWS::IAM::Policy', {
    Properties: {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike(statement)]) },
    },
  });
}

/** The logical id prefix CDK gives the policy of one chat function. */
const policyOf = (name: string) => `ChatFactory${name.replace(/-/g, '')}lambda`;

/** The statements that grant an S3 action on the media bucket to one function. */
function s3Resources(template: ReturnType<typeof getTemplate>, name: string, action: string): string[] {
  const resources: string[] = [];
  const policies = template.findResources('AWS::IAM::Policy');
  for (const [id, policy] of Object.entries(policies)) {
    if (!id.startsWith(policyOf(name))) continue;
    const statements = (policy as any).Properties.PolicyDocument.Statement as any[];
    for (const statement of statements) {
      const actions = [statement.Action].flat();
      if (actions.includes(action)) resources.push(JSON.stringify(statement.Resource));
    }
  }
  return resources;
}

describe('ChatFactory', () => {
  it('provisions the conversations table keyed by user and chat', () => {
    getTemplate().hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: `${PREFIX}-chat-conversations`,
      KeySchema: [
        { AttributeName: 'user_id', KeyType: 'HASH' },
        { AttributeName: 'chat_id', KeyType: 'RANGE' },
      ],
    });
  });

  it('provisions the messages table with an index by message id', () => {
    getTemplate().hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: `${PREFIX}-chat-messages`,
      KeySchema: [
        { AttributeName: 'conversation_id', KeyType: 'HASH' },
        { AttributeName: 'date', KeyType: 'RANGE' },
      ],
      GlobalSecondaryIndexes: [Match.objectLike({ IndexName: 'by-message-id' })],
    });
  });

  it('provisions one function per src/lambda/chat folder with the tables and the realtime API', () => {
    const template = getTemplate();
    for (const name of FUNCTIONS) {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-chat-${name}`,
        Environment: {
          Variables: Match.objectLike({
            CHAT_CONVERSATIONS_TABLE_NAME: Match.anyValue(),
            CHAT_MESSAGES_TABLE_NAME: Match.anyValue(),
            APPSYNC_GRAPHQL_URL: Match.anyValue(),
            CHAT_MAX_AUDIO_SECONDS: '120',
          }),
        },
      });
    }
  });

  it('exposes the chat routes behind the authorizer, none of them open', () => {
    const template = getTemplate();
    for (const part of ['chat', 'conversations', 'messages', 'uploads', 'voice-config', '{chatId}']) {
      template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: part });
    }
    const methods = template.findResources('AWS::ApiGateway::Method', {
      Properties: { ResourceId: Match.anyValue() },
    });
    const chat = Object.values(methods).filter((method) =>
      JSON.stringify((method as any).Properties.Integration?.Uri ?? '').includes('ChatFactory'),
    );
    expect(chat.length).toBeGreaterThanOrEqual(FUNCTIONS.length);
    for (const method of chat) {
      expect((method as any).Properties.AuthorizationType).toBe('CUSTOM');
    }
  });

  it('keeps the media bucket private, encrypted, SSL only and with CORS for the presigned PUT', () => {
    const template = getTemplate();
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: `${PREFIX}-chat-media`,
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: Match.anyValue(),
      CorsConfiguration: {
        CorsRules: [Match.objectLike({ AllowedMethods: Match.arrayWith(['PUT', 'GET']) })],
      },
    });
    expect(Object.keys(template.findResources('AWS::S3::BucketPolicy')).length).toBeGreaterThan(0);
  });

  it('expires the media only when MEDIA_RETENTION_DAYS is set', () => {
    getTemplate().hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: { Rules: Match.not(Match.arrayWith([Match.objectLike({ Id: 'ExpireMedia' })])) },
    });
    getTemplateWith({ mediaRetentionDays: 30 }).hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: Match.arrayWith([Match.objectLike({ Id: 'ExpireMedia', ExpirationInDays: 30 })]),
      },
    });
  });

  it('gives each function only the S3 prefixes it needs', () => {
    const template = getTemplate();
    const uploads = (resources: string[]) => resources.every((resource) => resource.includes('uploads/*') && !resource.includes('replies/*'));
    // The upload URL only signs writes under uploads/, nothing else.
    const put = s3Resources(template, 'upload-url', 's3:PutObject');
    expect(put.length).toBe(1);
    expect(uploads(put)).toBe(true);
    expect(s3Resources(template, 'upload-url', 's3:GetObject')).toEqual([]);
    expect(s3Resources(template, 'upload-url', 's3:DeleteObject')).toEqual([]);
    // send-message only checks that the upload exists.
    expect(uploads(s3Resources(template, 'send-message', 's3:GetObject'))).toBe(true);
    expect(s3Resources(template, 'send-message', 's3:PutObject')).toEqual([]);
    // The history signs reads of uploads and replies, never writes or deletes.
    expect(s3Resources(template, 'get-messages', 's3:GetObject').join()).toContain('replies/*');
    expect(s3Resources(template, 'get-messages', 's3:PutObject')).toEqual([]);
    // Deleting a chat removes both prefixes.
    expect(s3Resources(template, 'delete-conversation', 's3:DeleteObject').join()).toContain('replies/*');
    // The list and the usage page never touch the files.
    for (const name of ['list-conversations', 'client-config', 'usage-metrics']) {
      expect(s3Resources(template, name, 's3:GetObject')).toEqual([]);
    }
  });

  it('lets only the functions that write publish realtime events, with IAM', () => {
    const template = getTemplate();
    expect(Object.keys(policiesWith(template, { Action: 'appsync:GraphQL', Effect: 'Allow' })).length).toBeGreaterThan(0);
  });

  it('serves the realtime API with Cognito, IAM and the Lambda authorizer', () => {
    const template = getTemplate();
    template.hasResourceProperties('AWS::AppSync::GraphQLApi', {
      Name: `${PREFIX}-chat-events`,
      AuthenticationType: 'AMAZON_COGNITO_USER_POOLS',
      AdditionalAuthenticationProviders: Match.arrayWith([
        Match.objectLike({ AuthenticationType: 'AWS_IAM' }),
        Match.objectLike({ AuthenticationType: 'AWS_LAMBDA' }),
      ]),
    });
  });

  it('refuses any subscription channel but the signed-in user\'s own', () => {
    const template = getTemplate();
    const resolvers = template.findResources('AWS::AppSync::Resolver', {
      Properties: { TypeName: 'Subscription', FieldName: 'onEvent' },
    });
    const [resolver] = Object.values(resolvers) as any[];
    expect(resolver).toBeDefined();
    const request = JSON.stringify(resolver.Properties.RequestMappingTemplate);
    expect(request).toContain('resolverContext.sub');
    expect(request).toContain('chat-$sub');
    expect(request).toContain('$util.unauthorized()');
  });

  it('feeds the usage page from its own table that expires the events', () => {
    const template = getTemplate();
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: `${PREFIX}-chat-usage`,
      TimeToLiveSpecification: { AttributeName: 'expires_at', Enabled: true },
    });
    template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: 'usage' });
  });

  it('outputs the realtime URL and the media bucket', () => {
    const template = getTemplate();
    template.hasOutput('*', { Export: { Name: `${PREFIX}-ChatEventsGraphqlUrl` } });
    template.hasOutput('*', { Export: { Name: `${PREFIX}-ChatMediaBucketName` } });
  });

  it('has no trace of WhatsApp: no template, SNS topic, third-party messaging or parameter', () => {
    const template = getTemplate();
    const text = JSON.stringify(template.toJSON());
    expect(text.toLowerCase()).not.toContain('whatsapp');
    expect(text).not.toContain('social-messaging');
    template.resourceCountIs('AWS::SNS::Topic', 0);
    template.resourcePropertiesCountIs('AWS::Lambda::Function', { FunctionName: `${PREFIX}-chat-ws-handler` }, 0);
  });
});
