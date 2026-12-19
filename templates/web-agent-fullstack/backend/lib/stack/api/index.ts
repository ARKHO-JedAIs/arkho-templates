import { Construct } from 'constructs';
import { RestApiConstruct } from '../../construct/rest-api-construct';
import { ParamsConfig } from '../shared/util/env-config';
import { LambdaFactory } from '../lambda';
import { DEFAULT_CORS_ORIGINS } from '../shared/util/cors';

export interface ApiFactoryProps {
  params: ParamsConfig;
  lambdaFactory: LambdaFactory;
  /** Browser origins the API answers CORS preflights for; unset keeps the construct's default. */
  corsOrigins?: string[];
}

/**
 * Centralized factory for the public REST API.
 *
 * Every route is a Lambda proxy integration and is protected by the Lambda
 * authorizer (`src/lambda/core/authorizer`, which validates Cognito JWTs)
 * unless it opts out with `requireAuth: false`. New routes are added here so
 * the URL surface stays in one place; the feature modules (Chat, Users)
 * register theirs through `restApi.addRoute`, and those protected routes are
 * also what attach the authorizer - a TokenAuthorizer no method references
 * fails synth with "must be attached to a RestApi".
 */
export class ApiFactory extends Construct {
  public readonly restApi: RestApiConstruct;
  /** The browser origins the API and the knowledge bucket accept (never a wildcard). */
  public readonly corsOrigins: string[];

  constructor(scope: Construct, id: string, props: ApiFactoryProps) {
    super(scope, id);

    const { params, lambdaFactory, corsOrigins } = props;
    this.corsOrigins = corsOrigins ?? DEFAULT_CORS_ORIGINS;

    this.restApi = new RestApiConstruct(this, 'RestApi', {
      params,
      authorizerType: 'lambda',
      authorizerFunction: lambdaFactory.authorizerLambda.function,
      ...(corsOrigins && { corsConfig: { allowOrigins: corsOrigins } }),
    });

    // Anything no route matches answers with the standardized 404
    // body from the not-found function instead of API Gateway's default error.
    this.restApi.addNotFoundHandler(lambdaFactory.notFoundLambda.function);
  }
}
