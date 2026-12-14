import { describe, it, expect } from 'vitest';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { MainStack } from '../lib/stack/main-stack';
import { getTemplate, TEST_ENV, TEST_PARAMS, TEST_WHATSAPP } from './helpers/setup';
import type { WhatsAppConfig } from '../lib/stack/shared/util/env-config';

// Resource names follow the ${projectName}-${envName}-<name> convention, so
// derive the prefix from the test params instead of hardcoding it.
const PREFIX = `${TEST_PARAMS.projectName}-${TEST_PARAMS.envName}`;

function templateWith(extra: { developerEmails?: string[]; whatsapp?: Partial<WhatsAppConfig> }): Template {
  const app = new cdk.App();
  const stack = new MainStack(app, 'ExtraStack', {
    env: TEST_ENV,
    params: TEST_PARAMS,
    cognito: { domainPrefix: undefined, entraId: { enabled: false }, emailMfa: { enabled: false } },
    whatsapp: { ...TEST_WHATSAPP, ...extra.whatsapp },
    developerEmails: extra.developerEmails,
  });
  return Template.fromStack(stack);
}

describe('MainStack', () => {
  it('provisions no usage-stats table and no templates bucket', () => {
    const template = getTemplate();
    template.resourcePropertiesCountIs('AWS::DynamoDB::Table', { TableName: `${PREFIX}-usage-stats` }, 0);
    template.resourcePropertiesCountIs('AWS::S3::Bucket', { BucketName: `${PREFIX}-templates` }, 0);
  });

  it('provisions a Cognito User Pool and Client', () => {
    const template = getTemplate();
    template.resourceCountIs('AWS::Cognito::UserPool', 1);
    template.resourceCountIs('AWS::Cognito::UserPoolClient', 1);
  });

  it('builds the python-common layer', () => {
    const template = getTemplate();
    template.resourceCountIs('AWS::Lambda::LayerVersion', 1);
  });

  it('provisions the core Lambda functions and none of the removed ones', () => {
    const template = getTemplate();
    for (const name of [`${PREFIX}-not-found`, `${PREFIX}-authorizer`]) {
      template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: name });
    }
    for (const name of ['hello-world', 'pre-signup', 'post-confirmation-signup', 'presigned-url-template']) {
      template.resourcePropertiesCountIs('AWS::Lambda::Function', { FunctionName: `${PREFIX}-${name}` }, 0);
    }
  });

  it('exposes a REST API deployed to the environment stage', () => {
    const template = getTemplate();
    template.hasResourceProperties('AWS::ApiGateway::RestApi', {
      Name: `${PREFIX}-api`,
    });
    template.hasResourceProperties('AWS::ApiGateway::Stage', {
      StageName: TEST_PARAMS.envName,
    });
  });

  it('guards the API with the Lambda authorizer and has no example routes', () => {
    const template = getTemplate();
    template.hasResourceProperties('AWS::ApiGateway::Authorizer', {
      Name: `${PREFIX}-lambda-authorizer`,
      Type: 'TOKEN',
      IdentitySource: 'method.request.header.Authorization',
    });
    template.hasResourceProperties('AWS::ApiGateway::Method', {
      AuthorizationType: 'CUSTOM',
      AuthorizerId: Match.anyValue(),
    });
    for (const pathPart of ['hello-world', 'presigned-url']) {
      template.resourcePropertiesCountIs('AWS::ApiGateway::Resource', { PathPart: pathPart }, 0);
    }
  });

  it('falls back to the not-found Lambda on unmatched routes', () => {
    const template = getTemplate();
    const [proxyResourceId] = Object.keys(
      template.findResources('AWS::ApiGateway::Resource', {
        Properties: { PathPart: '{proxy+}' },
      })
    );
    expect(proxyResourceId).toBeDefined();

    template.hasResourceProperties('AWS::ApiGateway::Method', {
      HttpMethod: 'ANY',
      ResourceId: { Ref: proxyResourceId },
      AuthorizationType: 'NONE',
    });
  });

  it('leaves every CORS preflight method unauthenticated', () => {
    const preflight = Object.values(
      getTemplate().findResources('AWS::ApiGateway::Method', {
        Properties: { HttpMethod: 'OPTIONS' },
      })
    );
    expect(preflight.length).toBeGreaterThan(0);
    for (const method of preflight) {
      expect(method.Properties?.AuthorizationType).toBe('NONE');
      expect(method.Properties?.AuthorizerId).toBeUndefined();
    }
  });

  it('wires no Cognito trigger: a user with no role has no access', () => {
    const pools = Object.values(getTemplate().findResources('AWS::Cognito::UserPool'));
    expect(pools[0]?.Properties?.LambdaConfig).toBeUndefined();
  });

  it('creates the access-control table, the hidden developer group and the seed', () => {
    const template = getTemplate();
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: `${PREFIX}-access-control`,
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
    });
    template.hasResourceProperties('AWS::Cognito::UserPoolGroup', { GroupName: 'developer', Precedence: 0 });
    template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `${PREFIX}-access-seed` });
    template.resourceCountIs('Custom::Trigger', 1);
  });

  it('exposes GET /me/permissions and gives every permission-checking function the table', () => {
    const template = getTemplate();
    template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: 'permissions' });
    for (const name of ['me-permissions', 'whatsapp-send-message', 'realtime-authorizer']) {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-${name}`,
        Environment: { Variables: Match.objectLike({ ACCESS_TABLE_NAME: Match.anyValue() }) },
      });
    }
  });

  it('serves the roles API and lets it create and delete Cognito groups', () => {
    const template = getTemplate();
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `${PREFIX}-roles-admin`,
      Environment: { Variables: Match.objectLike({ ACCESS_TABLE_NAME: Match.anyValue() }) },
    });
    template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: 'access' });
    for (const part of ['pages', 'menu']) {
      template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: part });
    }
    template.hasResourceProperties('AWS::ApiGateway::Method', { HttpMethod: 'PUT' });
    template.hasResourceProperties('AWS::ApiGateway::Method', { HttpMethod: 'DELETE' });
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: Match.arrayWith(['cognito-idp:CreateGroup', 'cognito-idp:DeleteGroup']) }),
        ]),
      },
    });
  });

  it('keeps the usage events in a table that expires them, and serves them to the dashboard', () => {
    const template = getTemplate();
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: `${PREFIX}-whatsapp-usage`,
      KeySchema: [
        { AttributeName: 'day', KeyType: 'HASH' },
        { AttributeName: 'id', KeyType: 'RANGE' },
      ],
      TimeToLiveSpecification: { AttributeName: 'expires_at', Enabled: true },
    });
    template.hasResourceProperties('AWS::ApiGateway::Resource', { PathPart: 'usage' });
    for (const name of ['usage-metrics', 'ws-handler', 'send-message', 'send-template']) {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-${name}`,
        Environment: { Variables: Match.objectLike({ WHATSAPP_USAGE_TABLE_NAME: Match.anyValue() }) },
      });
    }
  });

  it('creates the admin group even when the Users API is off', () => {
    getTemplate().resourcePropertiesCountIs('AWS::Cognito::UserPoolGroup', { GroupName: 'admin' }, 1);
  });

  it('wires no Cognito trigger unless DEVELOPER_EMAILS lists someone', () => {
    const template = getTemplate();
    template.resourcePropertiesCountIs('AWS::Lambda::Function', { FunctionName: `${PREFIX}-pre-token` }, 0);
    template.hasResourceProperties('AWS::Cognito::UserPool', { LambdaConfig: Match.absent() });
  });

  it('bootstraps the developers with a pre-token trigger that can only add users to a group', () => {
    const template = templateWith({ developerEmails: ['dev@example.com', 'boss@example.com'] });
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `${PREFIX}-pre-token`,
      Environment: { Variables: { DEVELOPER_EMAILS: 'dev@example.com,boss@example.com' } },
    });
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      LambdaConfig: { PreTokenGeneration: Match.anyValue() },
    });
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: 'cognito-idp:AdminAddUserToGroup', Effect: 'Allow' }),
        ]),
      },
    });
  });

  it('limits the pre-token trigger to the stack own user pool and trusts a single-tenant Entra only', () => {
    const template = templateWith({ developerEmails: ['dev@example.com'] });
    const policies = Object.values(template.findResources('AWS::IAM::Policy')) as any[];
    const grant = policies
      .flatMap((policy) => policy.Properties.PolicyDocument.Statement)
      .find((statement: any) => statement.Action === 'cognito-idp:AdminAddUserToGroup');
    expect(JSON.stringify(grant.Resource)).toContain('Fn::GetAtt');
    expect(JSON.stringify(grant.Resource)).not.toContain('userpool/*');
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `${PREFIX}-pre-token`,
      Environment: { Variables: { TRUSTED_EMAIL_PROVIDERS: '' } },
    });
  });

  it('issues 15 minute access and id tokens and caches authorizer results for one minute', () => {
    const template = getTemplate();
    template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      AccessTokenValidity: 15,
      IdTokenValidity: 15,
      TokenValidityUnits: Match.objectLike({ AccessToken: 'minutes', IdToken: 'minutes' }),
    });
    template.hasResourceProperties('AWS::ApiGateway::Authorizer', { AuthorizerResultTtlInSeconds: 60 });
  });

  it('gives every python Lambda explicit CORS origins instead of a wildcard', () => {
    const template = getTemplate();
    const functions = Object.values(template.findResources('AWS::Lambda::Function')) as any[];
    const python = functions.filter((fn) => String(fn.Properties.Runtime).startsWith('python'));
    expect(python.length).toBeGreaterThan(0);
    for (const fn of python) {
      expect(fn.Properties.Environment.Variables.CORS_ALLOWED_ORIGINS).toBe('http://localhost:5173');
    }
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: `${PREFIX}-whatsapp-media`,
      CorsConfiguration: { CorsRules: [Match.objectLike({ AllowedOrigins: ['http://localhost:5173'] })] },
    });
  });

  it('counts the usage days in USAGE_TIMEZONE, America/Santiago by default', () => {
    for (const name of ['usage-metrics', 'ws-handler', 'send-message', 'send-template']) {
      getTemplate().hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${PREFIX}-whatsapp-${name}`,
        Environment: { Variables: Match.objectLike({ USAGE_TIMEZONE: 'America/Santiago' }) },
      });
    }
    templateWith({ whatsapp: { usageTimezone: 'Europe/Madrid' } }).hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `${PREFIX}-whatsapp-usage-metrics`,
      Environment: { Variables: Match.objectLike({ USAGE_TIMEZONE: 'Europe/Madrid' }) },
    });
  });
});
