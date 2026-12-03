import { authHeaders, isMockAuth } from '@/lib/auth/session';
import { parseJsonBody } from '@/lib/apiFetch';
import type {
  AgentConfig,
  AgentConfigState,
  AgentDraft,
  AgentVersion,
  AgentVersionSummary,
  AgentVersions,
  ConsoleVersion,
  ModelOption,
} from './types';
import { normalizeConfig } from './types';

/** The session expired: the page sends the user to sign in again. */
export class AgentConfigAuthError extends Error {}

/** Someone else saved or published meanwhile: reload before going on. */
export class AgentConfigConflictError extends Error {}

const API_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');
const BASE_URL = `${API_URL}/admin/agent/config`;

/** The backend's error codes, in the words of this screen. */
const MESSAGES: Record<string, string> = {
  MISSING_VARIABLE: 'Hay variables {{...}} sin valor: complétalas en la pestaña Parámetros.',
  MODEL_UNAVAILABLE:
    'Ese modelo no está habilitado en la cuenta de AWS. Habilítalo en Bedrock o elige otro.',
  TOO_LONG: 'Las instrucciones son demasiado largas. Acórtalas un poco.',
  NOT_APPLIED: 'La versión se guardó pero no se aplicó al agente. Publica de nuevo.',
};

// Mock mode has no backend: a sample agent with a few published versions, a draft in progress and
// a version "made in the AWS console", kept in memory so the whole screen can be shown and tried.
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

// The variables are built from two halves: the template engine reads a literal pair of braces as a token.
const variable = (name: string) => '{' + '{' + name + '}' + '}';

const MOCK_INSTRUCTIONS = `Eres el asistente virtual de ${variable('nombre_negocio')}. Atiendes a los clientes por WhatsApp con un tono cercano, claro y breve.

Qué haces:
- Respondes dudas sobre productos, precios, pedidos y horarios.
- Si no sabes algo, lo dices con honestidad y ofreces derivar la conversación a una persona.
- Nunca inventas precios, plazos ni políticas.

Datos del negocio:
- Horario de atención: ${variable('horario')}.
- Soporte humano: ${variable('telefono_soporte')}.

Responde siempre en español, en mensajes cortos y sin tecnicismos.`;

const mockConfig = (overrides: Partial<AgentConfig> = {}): AgentConfig =>
  normalizeConfig({
    enabled: true,
    businessName: 'Demo Comercial',
    instructions: MOCK_INSTRUCTIONS,
    greeting: '¡Hola! Soy el asistente de Demo Comercial. ¿En qué te puedo ayudar?',
    refusal: 'Eso queda fuera de lo que puedo ayudarte por aquí. ¿Te ayudo con otra cosa?',
    handoffMessage: 'Te paso con una persona del equipo para que te ayude mejor.',
    parameters: {
      nombre_negocio: 'Demo Comercial',
      horario: 'lunes a viernes de 9:00 a 18:00',
      telefono_soporte: '+56 9 1234 5678',
    },
    ...overrides,
  });

const mockModels: ModelOption[] = [
  { id: 'us.anthropic.claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
  { id: 'us.anthropic.claude-haiku-4-5', name: 'Claude Haiku 4.5' },
  { id: 'us.anthropic.claude-opus-4-5', name: 'Claude Opus 4.5' },
];

const mockVersions: AgentVersion[] = [
  {
    version: 'v0000',
    config: mockConfig({
      greeting: 'Hola, ¿en qué te ayudo?',
      handoffMessage: 'Te comunico con el equipo.',
    }),
    bedrockVersion: '1',
    publishedAt: daysAgo(30),
    publishedBy: 'Equipo de desarrollo',
    comment: 'Configuración del despliegue inicial',
    source: 'deploy',
  },
  {
    version: 'v0001',
    config: mockConfig({ greeting: '¡Hola! ¿En qué te puedo ayudar hoy?' }),
    bedrockVersion: '2',
    publishedAt: daysAgo(12),
    publishedBy: 'Ana Torres',
    comment: 'Saludo más cercano',
    source: 'web',
  },
  {
    version: 'v0002',
    config: mockConfig(),
    bedrockVersion: '3',
    publishedAt: daysAgo(3),
    publishedBy: 'Ana Torres',
    comment: 'Añade el teléfono de soporte humano',
    source: 'web',
  },
];

let mockDraft: AgentDraft | null = {
  config: mockConfig({
    refusal: 'Eso no lo puedo resolver por aquí, pero con gusto te ayudo con otra consulta.',
  }),
  revision: 1,
  updatedAt: daysAgo(0),
  updatedBy: 'Ana Torres',
  basedOn: 'v0002',
};

let mockConsoleVersions: ConsoleVersion[] = [
  {
    bedrockVersion: '4',
    createdAt: daysAgo(1),
    description: 'Prueba hecha desde la consola de AWS',
  },
];

const publishedMock = () => mockVersions[mockVersions.length - 1]!;
const summaryOf = (version: AgentVersion): AgentVersionSummary => {
  const summary: Partial<AgentVersion> = { ...version };
  delete summary.config;
  return summary as AgentVersionSummary;
};
const nextVersionName = () => `v${String(mockVersions.length).padStart(4, '0')}`;

function mockPublish(config: AgentConfig, comment: string, rollbackOf?: string): AgentVersion {
  const version: AgentVersion = {
    version: nextVersionName(),
    config: structuredClone(config),
    bedrockVersion: String(mockVersions.length + 1),
    publishedAt: new Date().toISOString(),
    publishedBy: 'Tú (demo)',
    comment,
    rollbackOf: rollbackOf ?? null,
    source: 'web',
  };
  mockVersions.push(version);
  mockDraft = null;
  return structuredClone(version);
}

async function request<T>(
  path: string,
  init: RequestInit,
  fallback: string,
  url = BASE_URL
): Promise<T | null> {
  const response = await fetch(`${url}${path}`, { ...init, headers: await authHeaders() });
  if (response.status === 401) {
    throw new AgentConfigAuthError('Tu sesión expiró. Vuelve a iniciar sesión para continuar.');
  }
  const body = await parseJsonBody<{ data?: T; error?: { message?: string; code?: string } }>(
    response
  );
  if (response.status === 409) {
    throw new AgentConfigConflictError(
      'Otra persona cambió la configuración mientras editabas. Recarga para ver su versión.'
    );
  }
  if (response.status === 403) {
    throw new Error('Tu perfil no permite hacer esto.');
  }
  if (!response.ok) {
    const code = body?.error?.code ?? '';
    throw new Error(MESSAGES[code] || body?.error?.message || `${fallback} (${response.status}).`);
  }
  return body?.data ?? null;
}

export async function fetchAgentConfig(): Promise<AgentConfigState> {
  if (isMockAuth) {
    return structuredClone({
      published: publishedMock(),
      draft: mockDraft,
      liveMatches: true,
      consoleDraft: null,
      bedrockPrompt: {
        id: 'DEMO1234',
        arn: 'arn:aws:bedrock:us-east-1:123456789012:prompt/DEMO1234',
        name: 'asistente-demo',
      },
    });
  }
  const data = await request<AgentConfigState>(
    '',
    { method: 'GET' },
    'No se pudo cargar la configuración'
  );
  if (!data) throw new Error('No se pudo cargar la configuración.');
  return {
    ...data,
    published: { ...data.published, config: normalizeConfig(data.published?.config) },
    draft: data.draft ? { ...data.draft, config: normalizeConfig(data.draft.config) } : null,
    liveMatches: data.liveMatches ?? true,
    consoleDraft: data.consoleDraft
      ? {
          instructions: data.consoleDraft.instructions,
          model: normalizeConfig({ model: data.consoleDraft.model }).model,
        }
      : null,
    bedrockPrompt: data.bedrockPrompt ?? null,
  };
}

export async function saveDraft(config: AgentConfig, revision?: number): Promise<AgentDraft> {
  if (isMockAuth) {
    mockDraft = {
      config: structuredClone(config),
      revision: (mockDraft?.revision ?? revision ?? 0) + 1,
      updatedAt: new Date().toISOString(),
      updatedBy: 'Tú (demo)',
      basedOn: publishedMock().version,
    };
    return structuredClone(mockDraft);
  }
  const data = await request<AgentDraft>(
    '/draft',
    { method: 'PUT', body: JSON.stringify({ config, revision }) },
    'No se pudo guardar el borrador'
  );
  if (!data) throw new Error('No se pudo guardar el borrador.');
  return { ...data, config: normalizeConfig(data.config) };
}

export async function discardDraft(): Promise<void> {
  if (isMockAuth) {
    mockDraft = null;
    return;
  }
  await request('/draft', { method: 'DELETE' }, 'No se pudo descartar el borrador');
}

export async function publishDraft(comment: string, revision: number): Promise<AgentVersion> {
  if (isMockAuth) {
    if (!mockDraft) throw new Error('No hay un borrador para publicar.');
    if (revision !== mockDraft.revision) {
      throw new AgentConfigConflictError(
        'Otra persona cambió la configuración mientras editabas. Recarga para ver su versión.'
      );
    }
    return mockPublish(mockDraft.config, comment);
  }
  const data = await request<AgentVersion>(
    '/publish',
    { method: 'POST', body: JSON.stringify({ comment, revision }) },
    'No se pudo publicar'
  );
  if (!data) throw new Error('No se pudo publicar.');
  return data;
}

export async function fetchVersions(): Promise<AgentVersions> {
  if (isMockAuth) {
    return structuredClone({
      versions: [...mockVersions].reverse().map(summaryOf),
      consoleVersions: mockConsoleVersions,
    });
  }
  const data = await request<AgentVersions | AgentVersions['versions']>(
    '/versions',
    { method: 'GET' },
    'No se pudo cargar el historial'
  );
  // The API from before Bedrock answered with the bare list.
  if (Array.isArray(data)) return { versions: data, consoleVersions: [] };
  return { versions: data?.versions ?? [], consoleVersions: data?.consoleVersions ?? [] };
}

/** Makes a version created in the AWS console the one the agent uses. */
export async function adoptConsoleVersion(bedrockVersion: string): Promise<AgentVersion> {
  if (isMockAuth) {
    mockConsoleVersions = mockConsoleVersions.filter(
      item => item.bedrockVersion !== bedrockVersion
    );
    return mockPublish(
      publishedMock().config,
      `Versión ${bedrockVersion} adoptada desde la consola`
    );
  }
  const data = await request<AgentVersion>(
    '/adopt',
    { method: 'POST', body: JSON.stringify({ bedrockVersion }) },
    'No se pudo usar la versión'
  );
  if (!data) throw new Error('No se pudo usar la versión.');
  return data;
}

export async function fetchModels(): Promise<ModelOption[]> {
  if (isMockAuth) return structuredClone(mockModels);
  return (
    (await request<ModelOption[]>(
      '/admin/agent/models',
      { method: 'GET' },
      'No se pudo cargar la lista de modelos',
      API_URL
    )) ?? []
  );
}

export async function fetchVersion(version: string): Promise<AgentVersion> {
  if (isMockAuth) {
    const found = mockVersions.find(item => item.version === version);
    if (!found) throw new Error('No se pudo cargar la versión.');
    return structuredClone(found);
  }
  const data = await request<AgentVersion>(
    `/versions/${encodeURIComponent(version)}`,
    { method: 'GET' },
    'No se pudo cargar la versión'
  );
  if (!data) throw new Error('No se pudo cargar la versión.');
  return { ...data, config: normalizeConfig(data.config) };
}

export async function rollbackTo(version: string, comment: string): Promise<AgentVersion> {
  if (isMockAuth) {
    const found = mockVersions.find(item => item.version === version);
    if (!found) throw new Error('No se pudo restaurar la versión.');
    return mockPublish(found.config, comment, version);
  }
  const data = await request<AgentVersion>(
    '/rollback',
    { method: 'POST', body: JSON.stringify({ version, comment }) },
    'No se pudo restaurar la versión'
  );
  if (!data) throw new Error('No se pudo restaurar la versión.');
  return data;
}
