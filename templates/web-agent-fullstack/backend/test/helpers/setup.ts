import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { MainStack } from '../../lib/stack/main-stack';
import type { AgentConfig, ParamsConfig, ChatConfig } from '../../lib/stack/shared/util/env-config';

// Fixed values so the synthesized template is deterministic and does not
// depend on the developer's .env.
export const TEST_ENV = {
  account: '111111111111',
  region: 'us-east-1',
};

export const TEST_CHAT = {
  adminGroup: 'admin',
};

export const TEST_PARAMS = {
  envName: 'dev',
  projectName: '{{ project_name }}',
  isProd: false,
};

/** The agent as the CLI's defaults generate it; tests override what they check. */
export const TEST_AGENT: AgentConfig = {
  runtime: 'agentcore',
  modelId: 'us.anthropic.claude-sonnet-4-6',
  businessDescription: 'Tienda de muebles en Santiago.',
  memoryMode: 'conversation',
  rateLimitPerHour: 30,
  voiceProvider: 'none',
};

let _template: Template | undefined;

function synth(chat: ChatConfig, agent?: AgentConfig, params: ParamsConfig = TEST_PARAMS): Template {
  const app = new cdk.App();
  const stack = new MainStack(app, 'TestStack', {
    env: TEST_ENV,
    params,
    cognito: {
      domainPrefix: undefined,
      entraId: { enabled: false },
      emailMfa: { enabled: false },
    },
    chat,
    agent,
  });
  return Template.fromStack(stack);
}

export function getTemplate(): Template {
  if (!_template) _template = synth(TEST_CHAT);
  return _template;
}

/** A fresh template with some chat settings changed (not cached). */
export function getTemplateWith(chat: Partial<ChatConfig>): Template {
  return synth({ ...TEST_CHAT, ...chat });
}

/** A fresh template with the AI agent (TEST_AGENT plus `agent`); not cached. */
export function getTemplateWithAgent(agent: Partial<AgentConfig> = {}, params: Partial<ParamsConfig> = {}): Template {
  return synth(TEST_CHAT, { ...TEST_AGENT, ...agent }, { ...TEST_PARAMS, ...params });
}

export function getResources(): Record<string, { Type: string; Properties?: Record<string, unknown> }> {
  return getTemplate().toJSON().Resources;
}
