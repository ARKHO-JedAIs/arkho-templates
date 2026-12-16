import { parseJsonBody } from '@/lib/apiFetch';
import { authHeaders, isMockAuth } from '@/lib/auth/session';

/** "prompt" = the agent's own rules (no extra cost); "aws" = a managed guardrail applied to the model. */
export type ProtectionMode = 'prompt' | 'aws';

export type PromptFilterKey =
  'prompt_injection' | 'harassment_hate' | 'sexual' | 'violence_threats';

export interface PromptProtection {
  filters: Record<PromptFilterKey, boolean>;
  words: string[];
  /** Empty = the agent's refusal message of the Mensajes tab. */
  message: string;
}

export interface GuardrailSettings {
  mode: ProtectionMode;
  prompt: PromptProtection;
  aws: { guardrailId: string; activeVersion: string };
}

export type ContentFilterKey =
  'hate' | 'insults' | 'sexual' | 'violence' | 'misconduct' | 'promptAttack';

export type PiiType =
  | 'NAME'
  | 'EMAIL'
  | 'PHONE'
  | 'ADDRESS'
  | 'AGE'
  | 'USERNAME'
  | 'PASSWORD'
  | 'PIN'
  | 'DRIVER_ID'
  | 'LICENSE_PLATE'
  | 'VEHICLE_IDENTIFICATION_NUMBER'
  | 'CREDIT_DEBIT_CARD_NUMBER'
  | 'CREDIT_DEBIT_CARD_CVV'
  | 'CREDIT_DEBIT_CARD_EXPIRY'
  | 'INTERNATIONAL_BANK_ACCOUNT_NUMBER'
  | 'SWIFT_CODE'
  | 'IP_ADDRESS'
  | 'MAC_ADDRESS'
  | 'URL'
  | 'AWS_ACCESS_KEY'
  | 'AWS_SECRET_KEY';

export type PiiAction = 'OFF' | 'ANONYMIZE' | 'BLOCK';

export interface GuardrailTopic {
  name: string;
  definition: string;
  examples: string[];
}

export interface GuardrailPattern {
  name: string;
  pattern: string;
  action: 'ANONYMIZE' | 'BLOCK';
}

export interface GuardrailConfig {
  filters: Record<ContentFilterKey, boolean>;
  topics: GuardrailTopic[];
  words: string[];
  pii: Record<PiiType, PiiAction>;
  patterns: GuardrailPattern[];
  messages: { input: string; output: string };
}

export interface GuardrailVersion {
  version: string;
  createdAt: string | null;
  comment: string;
}

export interface GuardrailOverview {
  settings: GuardrailSettings;
  /** False until the first draft is saved. */
  exists: boolean;
  draft: GuardrailConfig;
  versions: GuardrailVersion[];
  /** The draft differs from the version in use (or none is in use yet). */
  hasChanges: boolean;
}

export interface GuardrailTestResult {
  blocked: boolean;
  /** Not blocked, but a piece of data was hidden: the text goes on with the data masked. */
  masked: boolean;
  /** What the person would see. */
  message: string;
  /** Short labels such as `filter:insults` or `topic:Política`. */
  found: string[];
}

export interface PromptProtectionChanges {
  filters?: Partial<PromptProtection['filters']>;
  words?: string[];
  message?: string;
}

export const LIMITS = {
  maxWords: 100,
  maxWordLength: 100,
  maxTopics: 30,
  maxExamples: 5,
  maxDefinition: 200,
  maxPatterns: 10,
  maxPattern: 500,
  maxMessage: 300,
  maxTest: 2000,
};

export const DEFAULT_CONFIG: GuardrailConfig = {
  filters: {
    hate: true,
    insults: true,
    sexual: true,
    violence: true,
    misconduct: false,
    promptAttack: true,
  },
  topics: [],
  words: [],
  pii: {
    NAME: 'OFF',
    EMAIL: 'OFF',
    PHONE: 'OFF',
    ADDRESS: 'OFF',
    AGE: 'OFF',
    USERNAME: 'OFF',
    PASSWORD: 'OFF',
    PIN: 'OFF',
    DRIVER_ID: 'OFF',
    LICENSE_PLATE: 'OFF',
    VEHICLE_IDENTIFICATION_NUMBER: 'OFF',
    CREDIT_DEBIT_CARD_NUMBER: 'OFF',
    CREDIT_DEBIT_CARD_CVV: 'OFF',
    CREDIT_DEBIT_CARD_EXPIRY: 'OFF',
    INTERNATIONAL_BANK_ACCOUNT_NUMBER: 'OFF',
    SWIFT_CODE: 'OFF',
    IP_ADDRESS: 'OFF',
    MAC_ADDRESS: 'OFF',
    URL: 'OFF',
    AWS_ACCESS_KEY: 'OFF',
    AWS_SECRET_KEY: 'OFF',
  },
  patterns: [],
  messages: {
    input: 'No puedo ayudarte con eso. ¿Te ayudo con otra consulta?',
    output: 'No puedo responder esa consulta.',
  },
};

export const DEFAULT_SETTINGS: GuardrailSettings = {
  mode: 'prompt',
  prompt: {
    filters: {
      prompt_injection: true,
      harassment_hate: true,
      sexual: true,
      violence_threats: true,
    },
    words: [],
    message: '',
  },
  aws: { guardrailId: '', activeVersion: '' },
};

const BASE_URL = `${(import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')}/admin/agent/guardrails`;

async function call<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  const response = await fetch(`${BASE_URL}${path}`, { ...init, headers: await authHeaders() });
  if (response.status === 401) {
    throw new Error('Tu sesión expiró. Vuelve a iniciar sesión para continuar.');
  }
  const body = await parseJsonBody<{ data?: T; error?: { message?: string } }>(response);
  if (!response.ok || body?.data === undefined) {
    throw new Error(body?.error?.message || `${fallback} (${response.status}).`);
  }
  return body.data;
}

const send = (method: string, payload: unknown): RequestInit => ({
  method,
  body: JSON.stringify(payload),
});

// Mock mode has no backend: the same rules the API applies, kept in memory so the tab can be tried.
const mock = {
  settings: structuredClone(DEFAULT_SETTINGS),
  exists: false,
  draft: structuredClone(DEFAULT_CONFIG),
  versions: [] as (GuardrailVersion & { config: GuardrailConfig })[],
};

const hasPolicy = (config: GuardrailConfig) =>
  Object.values(config.filters).some(Boolean) ||
  config.topics.length > 0 ||
  config.words.length > 0 ||
  Object.values(config.pii).some(action => action !== 'OFF') ||
  config.patterns.length > 0;

function mockOverview(): GuardrailOverview {
  const active = mock.versions.find(item => item.version === mock.settings.aws.activeVersion);
  return {
    settings: structuredClone(mock.settings),
    exists: mock.exists,
    draft: structuredClone(mock.draft),
    // The newest first, as the API lists them.
    versions: [...mock.versions].reverse().map(({ version, createdAt, comment }) => ({
      version,
      createdAt,
      comment,
    })),
    hasChanges: !active || JSON.stringify(active.config) !== JSON.stringify(mock.draft),
  };
}

export async function fetchGuardrails(): Promise<GuardrailOverview> {
  if (isMockAuth) return mockOverview();
  return call('', { method: 'GET' }, 'No se pudo cargar la protección');
}

export async function saveProtectionSettings(changes: {
  mode?: ProtectionMode;
  prompt?: PromptProtectionChanges;
}): Promise<GuardrailOverview> {
  if (isMockAuth) {
    if (changes.mode === 'aws' && !mock.settings.aws.activeVersion) {
      throw new Error('Publica una versión del guardrail antes de usarlo.');
    }
    mock.settings = {
      ...mock.settings,
      mode: changes.mode ?? mock.settings.mode,
      prompt: {
        filters: { ...mock.settings.prompt.filters, ...changes.prompt?.filters },
        words: changes.prompt?.words ?? mock.settings.prompt.words,
        message: changes.prompt?.message ?? mock.settings.prompt.message,
      },
    };
    return mockOverview();
  }
  return call('/settings', send('PUT', changes), 'No se pudo guardar');
}

export async function saveGuardrailDraft(config: GuardrailConfig): Promise<GuardrailOverview> {
  if (isMockAuth) {
    if (!hasPolicy(config)) {
      throw new Error('Activa al menos un filtro, tema, palabra o dato sensible.');
    }
    mock.draft = structuredClone(config);
    mock.exists = true;
    mock.settings.aws.guardrailId = 'mock-guardrail';
    return mockOverview();
  }
  return call('/draft', send('PUT', { config }), 'No se pudo guardar el borrador');
}

export async function publishGuardrail(comment: string): Promise<GuardrailOverview> {
  if (isMockAuth) {
    if (!mock.exists) throw new Error('Guarda el borrador antes de publicar.');
    const version = String(mock.versions.length + 1);
    mock.versions.push({
      version,
      createdAt: new Date().toISOString(),
      comment,
      config: structuredClone(mock.draft),
    });
    mock.settings.aws.activeVersion = version;
    return mockOverview();
  }
  return call('/publish', send('POST', { comment }), 'No se pudo publicar');
}

export async function rollbackGuardrail(version: string): Promise<GuardrailOverview> {
  if (isMockAuth) {
    if (!mock.versions.some(item => item.version === version)) {
      throw new Error('Esa versión no existe.');
    }
    mock.settings.aws.activeVersion = version;
    return mockOverview();
  }
  return call('/rollback', send('POST', { version }), 'No se pudo cambiar de versión');
}

export async function deleteGuardrailVersion(
  version: string,
  replaceWith?: string
): Promise<GuardrailOverview> {
  if (isMockAuth) {
    if (!mock.versions.some(item => item.version === version)) {
      throw new Error('Esa versión no existe.');
    }
    const others = mock.versions.filter(item => item.version !== version);
    if (others.length === 0) throw new Error('Es la única versión: elimina el guardrail.');
    if (version === mock.settings.aws.activeVersion) {
      if (!replaceWith || !others.some(item => item.version === replaceWith)) {
        throw new Error('Elige otra versión para usar en su lugar.');
      }
      mock.settings.aws.activeVersion = replaceWith;
    }
    mock.versions = others;
    return mockOverview();
  }
  return call(
    `/versions/${encodeURIComponent(version)}`,
    send('DELETE', replaceWith ? { replaceWith } : {}),
    'No se pudo eliminar la versión'
  );
}

export async function deleteGuardrail(): Promise<GuardrailOverview> {
  if (isMockAuth) {
    mock.exists = false;
    mock.draft = structuredClone(DEFAULT_CONFIG);
    mock.versions = [];
    mock.settings = {
      ...mock.settings,
      mode: 'prompt',
      aws: { guardrailId: '', activeVersion: '' },
    };
    return mockOverview();
  }
  return call('', { method: 'DELETE' }, 'No se pudo eliminar el guardrail');
}

export async function fetchGuardrailVersion(version: string): Promise<GuardrailConfig> {
  if (isMockAuth) {
    const found = mock.versions.find(item => item.version === version);
    if (!found) throw new Error('Esa versión no existe.');
    return structuredClone(found.config);
  }
  const data = await call<{ config: GuardrailConfig }>(
    `/versions/${encodeURIComponent(version)}`,
    { method: 'GET' },
    'No se pudo cargar la versión'
  );
  return data.config;
}

export async function testGuardrail(
  text: string,
  source: 'INPUT' | 'OUTPUT'
): Promise<GuardrailTestResult> {
  if (isMockAuth) {
    const lowered = text.toLowerCase();
    const word = mock.draft.words.find(item => lowered.includes(item.toLowerCase()));
    if (word) {
      return {
        blocked: true,
        masked: false,
        message: mock.draft.messages[source === 'INPUT' ? 'input' : 'output'],
        found: [`word:${word}`],
      };
    }
    return { blocked: false, masked: false, message: '', found: [] };
  }
  return call('/test', send('POST', { text, source }), 'No se pudo probar');
}

/** For tests: forget what mock mode kept in memory. */
export function resetMockGuardrails(): void {
  mock.settings = structuredClone(DEFAULT_SETTINGS);
  mock.exists = false;
  mock.draft = structuredClone(DEFAULT_CONFIG);
  mock.versions = [];
}
