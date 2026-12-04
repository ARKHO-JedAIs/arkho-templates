import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { UserPoolGroup } from 'aws-cdk-lib/aws-cognito';
import { Code, Function as LambdaFunction, ILayerVersion } from 'aws-cdk-lib/aws-lambda';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Trigger } from 'aws-cdk-lib/triggers';
import { Construct } from 'constructs';
import { DynamoConstruct } from '../../construct/dynamo-construct';
import { LambdaConstruct } from '../../construct/lambda-construct';
import { ApiFactory } from '../api';
import { CognitoFactory } from '../cognito';
import { LayerFactory } from '../layer';
import { ParamsConfig } from '../shared/util/env-config';
import { PYTHON_RUNTIME } from '../shared/util/runtime';

export interface AccessFactoryProps {
  params: ParamsConfig;
  layerFactory: LayerFactory;
  /** PyJWT and cryptography, for the realtime authorizer to check the token. */
  jwtLayers: ILayerVersion[];
  cognitoFactory: CognitoFactory;
  apiFactory: ApiFactory;
  /** Users the seed puts in the developer group (by email). */
  developerEmails: string[];
  /** The admin role group (ADMIN_GROUP, `admin` when empty). */
  adminGroup?: string;
  /** VOICE_PROVIDER: the Voz page is offered to roles only when it is polly. */
  voiceProvider?: string;
}

export const DEVELOPER_GROUP = 'developer';

/**
 * Roles and permissions (common.access in the python-common layer):
 *
 * - the access-control table: what each role may see (menu) and do (actions);
 * - the `admin` group and the hidden `developer` group;
 * - the seed, run on deploy: default permissions where missing, the
 *   DEVELOPER_EMAILS users in developer (a user with no role has no access);
 * - GET /me/permissions, which the frontend builds its sidebar from (with the saved menu layout);
 * - the roles API (/admin/access): create roles, edit their permissions, sync
 *   the pages the frontend declares and save the sidebar structure;
 * - the AppSync Lambda authorizer of the realtime channel, so any role with
 *   the `chat` page gets live updates (and only on its own channel).
 *
 * Every function that checks permissions gets the table through `grantRead`.
 */
export class AccessFactory extends Construct {
  public readonly table: DynamoConstruct;
  public readonly realtimeAuthorizer: LambdaConstruct;

  constructor(scope: Construct, id: string, props: AccessFactoryProps) {
    super(scope, id);

    const { params, layerFactory, jwtLayers, cognitoFactory, apiFactory, developerEmails, adminGroup, voiceProvider } = props;
    const { envName, projectName, isProd } = params;
    const prefix = `${projectName}-${envName}`;
    const userPool = cognitoFactory.cognitoConstruct.userPool;
    const commonLayer = layerFactory.pythonCommonLayer.layer;
    const logging = {
      logRetention: RetentionDays.ONE_MONTH,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    };

    this.table = new DynamoConstruct(this, 'AccessTable', {
      params,
      tableConfig: {
        tableName: `${prefix}-access-control`,
        partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      },
    });

    const developerGroup = new UserPoolGroup(this, 'DeveloperGroup', {
      userPool,
      groupName: DEVELOPER_GROUP,
      description: 'Developers (hidden): every screen, including the technical settings',
      precedence: 0,
    });

    const adminRoleGroup = new UserPoolGroup(this, 'AdminGroup', {
      userPool,
      groupName: adminGroup || 'admin',
      description: 'Administrators: every screen, including Usuarios',
    });

    const seed = new LambdaConstruct(this, 'SeedLambda', {
      functionName: `${prefix}-access-seed`,
      description: 'Seeds the default roles and assigns the developer group',
      code: Code.fromAsset('src/lambda/access/seed'),
      handler: 'index.handler',
      runtime: PYTHON_RUNTIME,
      layers: [commonLayer],
      timeout: Duration.minutes(2),
      environment: {
        USER_POOL_ID: userPool.userPoolId,
        DEVELOPER_EMAILS: developerEmails.join(','),
      },
      logging,
    });
    this.grantRead(seed.function);
    this.table.table.grantWriteData(seed.function);
    userPool.grant(
      seed.function,
      'cognito-idp:ListUsers',
      'cognito-idp:AdminListGroupsForUser',
      'cognito-idp:AdminAddUserToGroup'
    );
    new Trigger(this, 'SeedTrigger', {
      handler: seed.function,
      executeOnHandlerChange: true,
      executeAfter: [this.table, developerGroup, adminRoleGroup],
    });

    const mePermissions = new LambdaConstruct(this, 'MePermissionsLambda', {
      functionName: `${prefix}-me-permissions`,
      description: 'What the signed-in user may see and do',
      code: Code.fromAsset('src/lambda/access/me-permissions'),
      handler: 'index.handler',
      runtime: PYTHON_RUNTIME,
      layers: [commonLayer],
      logging,
    });
    this.grantRead(mePermissions.function);
    apiFactory.restApi.addRoute({ path: '/me/permissions', method: 'GET', lambda: mePermissions.function });

    const rolesAdmin = new LambdaConstruct(this, 'RolesAdminLambda', {
      functionName: `${prefix}-roles-admin`,
      description: 'Create roles and edit what each one sees and does',
      code: Code.fromAsset('src/lambda/access/roles-admin'),
      handler: 'index.handler',
      runtime: PYTHON_RUNTIME,
      layers: [commonLayer],
      environment: { USER_POOL_ID: userPool.userPoolId, VOICE_PROVIDER: voiceProvider ?? 'none' },
      logging,
    });
    this.grantRead(rolesAdmin.function);
    this.table.table.grantWriteData(rolesAdmin.function);
    userPool.grant(
      rolesAdmin.function,
      'cognito-idp:CreateGroup',
      'cognito-idp:DeleteGroup',
      'cognito-idp:ListUsersInGroup'
    );
    for (const route of [
      { path: '/admin/access', method: 'GET' },
      { path: '/admin/access/roles', method: 'POST' },
      { path: '/admin/access/roles/{role}', method: 'PUT' },
      { path: '/admin/access/roles/{role}', method: 'DELETE' },
      { path: '/admin/access/pages', method: 'POST' },
      { path: '/admin/access/menu', method: 'PUT' },
      { path: '/admin/access/menu', method: 'DELETE' },
    ]) {
      apiFactory.restApi.addRoute({ ...route, lambda: rolesAdmin.function });
    }

    this.realtimeAuthorizer = new LambdaConstruct(this, 'RealtimeAuthorizerLambda', {
      functionName: `${prefix}-realtime-authorizer`,
      description: 'AppSync authorizer: Cognito token plus the chat permission',
      code: Code.fromAsset('src/lambda/access/appsync-authorizer'),
      handler: 'index.handler',
      runtime: PYTHON_RUNTIME,
      layers: [commonLayer, ...jwtLayers],
      timeout: Duration.seconds(10),
      memorySize: 256,
      environment: {
        USER_POOL_ID: userPool.userPoolId,
        APP_CLIENT_ID: cognitoFactory.userPoolClientId,
        REQUIRED_PERMISSION: 'chat',
      },
      logging,
    });
    this.grantRead(this.realtimeAuthorizer.function);
  }

  /** Lets a function read the permissions (common.access) and tells it where they are. */
  public grantRead(fn: LambdaFunction): void {
    this.table.table.grantReadData(fn);
    fn.addEnvironment('ACCESS_TABLE_NAME', this.table.tableName);
  }
}
