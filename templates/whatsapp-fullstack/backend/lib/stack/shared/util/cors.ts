import { Aspects, IAspect } from 'aws-cdk-lib';
import { CfnFunction } from 'aws-cdk-lib/aws-lambda';
import { IConstruct } from 'constructs';

/** The frontend dev server, so a local setup works without configuring anything. */
export const DEFAULT_CORS_ORIGINS = ['http://localhost:5173'];

/**
 * The browser origins the API and the media bucket accept: CORS_ALLOWED_ORIGINS
 * (comma-separated), else the origins of the sign-in callback URLs, else the
 * local dev server. Never a wildcard.
 */
export function corsAllowedOrigins(callbackUrls: string[] = []): string[] {
  const explicit = (process.env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (explicit.includes('*')) {
    throw new Error('CORS_ALLOWED_ORIGINS must list explicit origins, not "*"');
  }
  if (explicit.length > 0) {
    return [...new Set(explicit)];
  }
  const derived = callbackUrls.map((url) => new URL(url).origin);
  return derived.length > 0 ? [...new Set(derived)] : DEFAULT_CORS_ORIGINS;
}

/** Gives every Python Lambda CORS_ALLOWED_ORIGINS, which common.cors_middleware reads. */
class CorsOriginsAspect implements IAspect {
  constructor(private readonly origins: string[]) {}

  visit(node: IConstruct): void {
    if (node instanceof CfnFunction && typeof node.runtime === 'string' && node.runtime.startsWith('python')) {
      node.addPropertyOverride('Environment.Variables.CORS_ALLOWED_ORIGINS', this.origins.join(','));
    }
  }
}

export function applyCorsOrigins(scope: IConstruct, origins: string[]): void {
  Aspects.of(scope).add(new CorsOriginsAspect(origins));
}
