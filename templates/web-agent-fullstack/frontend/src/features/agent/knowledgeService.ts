import { parseJsonBody } from '@/lib/apiFetch';
import { authHeaders, isMockAuth } from '@/lib/auth/session';

export type FragmentState =
  'draft' | 'verified' | 'review' | 'blocked' | 'approved' | 'published' | 'retired';
export type FragmentCounts = Record<FragmentState, number>;
export type DocumentStatus = 'uploaded' | 'extracting' | 'ready' | 'error';
export type DocumentKind = 'file' | 'text' | 'faq';
export type DocumentMode = 'literal' | 'reformat';
export type SectionState = 'pending' | 'processing' | 'done' | 'error';

export interface Collection {
  id: string;
  name: string;
  description: string;
  instructions: string;
  createdAt: string;
  documentCount: number;
}

export interface KnowledgeDocument {
  id: string;
  collectionId: string;
  title: string;
  kind: DocumentKind;
  tags: string[];
  mode: DocumentMode;
  enabled: boolean;
  status: DocumentStatus;
  error?: string;
  currentVersion: number;
  fileName?: string;
  mimeType?: string;
  size?: number;
  sectionCount: number;
  counts: FragmentCounts;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentVersion {
  version: number;
  fileName: string;
  size: number;
  createdAt: string;
  createdBy: string;
  retiredAt?: string;
}

export interface Section {
  id: string;
  documentId: string;
  index: number;
  title: string;
  level: number;
  chars: number;
  estimatedTokens: number;
  state: SectionState;
  error?: string;
}

export type CheckType = 'numbers' | 'entities' | 'overlap' | 'size' | 'duplicate';

export interface FragmentCheck {
  type: CheckType;
  ok: boolean;
  detail: string;
}

export interface FragmentAids {
  title: string;
  summary: string;
  keywords: string[];
  questions: string[];
}

export interface Fragment {
  id: string;
  documentId: string;
  sectionId: string;
  version: number;
  text: string;
  sourceText: string;
  sourceSpan: { start: number; end: number } | null;
  state: FragmentState;
  checks: FragmentCheck[];
  aids: FragmentAids;
  edited: boolean;
  updatedAt: string;
}

export interface Estimate {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface KnowledgeSettings {
  topK: number;
  minScore: number;
  chunkTokens: number;
  citeSources: boolean;
  structuringModelId: string;
  embeddingModelId: string;
}

export type StoreProvider = 's3vectors' | 'pgvector';

export interface KnowledgeOverview {
  enabled: boolean;
  provider: StoreProvider;
  counts: { collections: number; documents: number; fragments: FragmentCounts };
  settings: KnowledgeSettings;
}

export interface DocumentDetail {
  document: KnowledgeDocument;
  versions: DocumentVersion[];
  sections: Section[];
}

export interface UploadTicket {
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
}

export interface NewDocument {
  collectionId: string;
  title: string;
  kind: DocumentKind;
  tags?: string[];
  mode?: DocumentMode;
  fileName?: string;
  mimeType?: string;
  size?: number;
  text?: string;
}

export interface SearchResult {
  fragmentId: string;
  documentId: string;
  documentTitle: string;
  section: string;
  text: string;
  score: number;
}

export interface SearchResponse {
  results: SearchResult[];
  thresholdUsed: number;
}

export interface StoreStatus {
  provider: StoreProvider;
  status: 'ok' | 'error' | 'not_configured';
  detail: string;
  vectorCount?: number;
}

export interface StoreTest {
  ok: boolean;
  detail: string;
  checks: { name: string; ok: boolean; detail: string }[];
}

export interface PgStoreInput {
  host: string;
  port: number;
  database: string;
  user: string;
  password?: string;
  sslMode: 'require' | 'verify-full' | 'disable';
}

export type ProcessTarget = string[] | 'all' | `next:${number}`;

/** `s3vectors` or `pgvector` turns the tab on; anything else hides it. */
export const ragProvider = (): StoreProvider | null => {
  const value = import.meta.env.VITE_RAG_PROVIDER;
  return value === 's3vectors' || value === 'pgvector' ? value : null;
};

export const EMPTY_COUNTS: FragmentCounts = {
  draft: 0,
  verified: 0,
  review: 0,
  blocked: 0,
  approved: 0,
  published: 0,
  retired: 0,
};

const BASE_URL = `${import.meta.env.VITE_API_BASE_URL}/admin/agent/knowledge`;

async function call<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  const response = await fetch(`${BASE_URL}${path}`, { ...init, headers: await authHeaders() });
  if (response.status === 401) {
    throw new Error('Tu sesión expiró. Vuelve a iniciar sesión para continuar.');
  }
  if (response.status === 403) {
    throw new Error('No tienes permisos para realizar esta acción. Contacta a tu administrador.');
  }
  const body = await parseJsonBody<{ data?: T; error?: { message?: string } }>(response);
  if (!response.ok || body?.data === undefined) {
    throw new Error(body?.error?.message || `${fallback} (${response.status}).`);
  }
  return body.data;
}

const send = (method: string, payload?: unknown): RequestInit => ({
  method,
  ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
});

const qs = (params: Record<string, string | undefined>) => {
  const entries = Object.entries(params).filter((entry): entry is [string, string] =>
    Boolean(entry[1])
  );
  return entries.length ? `?${new URLSearchParams(entries).toString()}` : '';
};

// ---------------------------------------------------------------------------
// Mock mode: no backend, so the rules the API applies are simulated in memory
// to be able to try the whole tab (upload, process, review, publish, search).
// ---------------------------------------------------------------------------

interface MockState {
  seq: number;
  settings: KnowledgeSettings;
  collections: Collection[];
  documents: KnowledgeDocument[];
  versions: Record<string, DocumentVersion[]>;
  sections: Section[];
  fragments: Fragment[];
  texts: Record<string, string>;
  published: Set<string>;
  pg: Omit<PgStoreInput, 'password'> | null;
}

const DEFAULT_SETTINGS: KnowledgeSettings = {
  topK: 5,
  minScore: 0.3,
  chunkTokens: 400,
  citeSources: true,
  structuringModelId: 'us.anthropic.claude-haiku-5-5',
  embeddingModelId: 'amazon.titan-embed-text-v2:0',
};

const freshMock = (): MockState => ({
  seq: 0,
  settings: { ...DEFAULT_SETTINGS },
  collections: [],
  documents: [],
  versions: {},
  sections: [],
  fragments: [],
  texts: {},
  published: new Set(),
  pg: null,
});

let mock = freshMock();

export const resetMockKnowledge = () => {
  mock = freshMock();
};

const nextId = (prefix: string) => `${prefix}${String(++mock.seq).padStart(4, '0')}`;
const now = () => new Date().toISOString();
const fail = (code: string, message: string) => {
  throw Object.assign(new Error(message), { code });
};

const recount = (doc: KnowledgeDocument) => {
  const counts = { ...EMPTY_COUNTS };
  for (const fragment of mock.fragments) {
    if (fragment.documentId === doc.id) counts[fragment.state] += 1;
  }
  doc.counts = counts;
  doc.sectionCount = mock.sections.filter(section => section.documentId === doc.id).length;
  doc.updatedAt = now();
};

const refreshCollections = () => {
  for (const collection of mock.collections) {
    collection.documentCount = mock.documents.filter(d => d.collectionId === collection.id).length;
  }
};

const buildSections = (doc: KnowledgeDocument, text: string) => {
  mock.sections = mock.sections.filter(section => section.documentId !== doc.id);
  const blocks = text.split(/\n(?=#{1,3} )/).filter(block => block.trim());
  const hasHeadings = blocks.length > 1 || /^#{1,3} /.test(text);
  const parts = hasHeadings ? blocks : text.split(/\n\s*\n/).filter(part => part.trim());
  const chunks = hasHeadings
    ? blocks
    : parts.reduce<string[]>((acc, part, i) => {
        if (i % 3 === 0) acc.push(part);
        else acc[acc.length - 1] += `\n\n${part}`;
        return acc;
      }, []);
  (chunks.length ? chunks : [text || doc.title]).forEach((chunk, index) => {
    const heading = /^(#{1,3}) (.+)$/m.exec(chunk);
    mock.sections.push({
      id: nextId('sec'),
      documentId: doc.id,
      index,
      title: heading?.[2] ? heading[2] : `Sección ${index + 1}`,
      level: heading?.[1] ? heading[1].length : 1,
      chars: chunk.length,
      estimatedTokens: Math.ceil(chunk.length / 4),
      state: 'pending',
    });
    mock.texts[`${doc.id}:${index}`] = chunk;
  });
  doc.status = 'ready';
  recount(doc);
};

const makeText = (doc: NewDocument) =>
  doc.text?.trim() ||
  `# ${doc.title}\n\nContenido de ejemplo del archivo ${doc.fileName ?? doc.title}.\n\n` +
    'El plazo de entrega es de 48 horas hábiles.\n\n' +
    'El valor del servicio es de 12.500 pesos por kilo.\n\n' +
    'Los reclamos se reciben hasta 30 días después de la entrega.\n\n' +
    '# Cobertura\n\nAtendemos de Arica a Punta Arenas.\n\nLos domingos solo hay despacho en Santiago.';

const estimateFor = (sectionIds: Section[]): Estimate => {
  const inputTokens = sectionIds.reduce((sum, s) => sum + s.estimatedTokens + 300, 0);
  const outputTokens = Math.round(inputTokens * 0.8);
  return {
    inputTokens,
    outputTokens,
    costUsd: Math.round((inputTokens * 0.11 + outputTokens * 0.55) / 10_000) / 100,
  };
};

const mockProcessSection = (section: Section, doc: KnowledgeDocument) => {
  const source = (mock.texts[`${doc.id}:${section.index}`] ?? '').replace(/^#{1,3} .*\n+/, '');
  const paragraphs = source
    .split(/\n\s*\n/)
    .map(p => p.replace(/^#{1,3} /, '').trim())
    .filter(Boolean);
  mock.fragments = mock.fragments.filter(
    f => !(f.sectionId === section.id && f.state !== 'published' && f.state !== 'retired')
  );
  {
    paragraphs.forEach((paragraph, i) => {
      const state: FragmentState = i === 1 ? 'review' : i === 2 ? 'blocked' : 'verified';
      const text = doc.mode === 'reformat' ? `${paragraph} (reformulado)` : paragraph;
      const checks: FragmentCheck[] = [
        {
          type: 'numbers',
          ok: state !== 'blocked',
          detail:
            state === 'blocked'
              ? 'El número 99 no está en el original.'
              : 'Todos los números están en el original.',
        },
        { type: 'entities', ok: true, detail: 'Los nombres propios coinciden con el original.' },
        {
          type: 'overlap',
          ok: state !== 'review',
          detail:
            state === 'review'
              ? 'Solo el 62% de las palabras aparece en el original.'
              : 'Coincide con el original.',
        },
      ];
      mock.fragments.push({
        id: nextId('frg'),
        documentId: doc.id,
        sectionId: section.id,
        version: doc.currentVersion,
        text,
        sourceText: paragraph,
        sourceSpan: {
          start: source.indexOf(paragraph),
          end: source.indexOf(paragraph) + paragraph.length,
        },
        state,
        checks,
        aids: {
          title: paragraph.slice(0, 40),
          summary: paragraph.slice(0, 80),
          keywords: paragraph.split(' ').slice(0, 3),
          questions: [`¿Qué dice sobre ${paragraph.split(' ').slice(-1)[0]}?`],
        },
        edited: false,
        updatedAt: now(),
      });
    });
  }
  section.state = 'done';
};

const wordsOf = (value: string) =>
  value
    .toLowerCase()
    .split(/\W+/)
    .filter(w => w.length > 2);

const mockApi = {
  overview(): KnowledgeOverview {
    const fragments = { ...EMPTY_COUNTS };
    for (const f of mock.fragments) fragments[f.state] += 1;
    return {
      enabled: true,
      provider: ragProvider() ?? 's3vectors',
      counts: { collections: mock.collections.length, documents: mock.documents.length, fragments },
      settings: mock.settings,
    };
  },
  getDocument(id: string): DocumentDetail {
    const document = mock.documents.find(d => d.id === id);
    if (!document) return fail('NOT_FOUND', 'No encontramos el documento.');
    recount(document);
    return {
      document: structuredClone(document),
      versions: structuredClone(mock.versions[id] ?? []),
      sections: structuredClone(mock.sections.filter(s => s.documentId === id)),
    };
  },
  fragment(id: string): Fragment {
    const fragment = mock.fragments.find(f => f.id === id);
    if (!fragment) return fail('NOT_FOUND', 'No encontramos el fragmento.');
    return fragment;
  },
  touch(fragment: Fragment) {
    const doc = mock.documents.find(d => d.id === fragment.documentId);
    if (doc) recount(doc);
    return structuredClone(fragment);
  },
};

// ---------------------------------------------------------------------------
// Overview and settings
// ---------------------------------------------------------------------------

export async function fetchOverview(): Promise<KnowledgeOverview> {
  if (isMockAuth) return structuredClone(mockApi.overview());
  return call('/overview', { method: 'GET' }, 'No se pudo cargar el conocimiento');
}

export async function saveSettings(settings: KnowledgeSettings): Promise<KnowledgeSettings> {
  if (isMockAuth) {
    mock.settings = { ...settings, embeddingModelId: mock.settings.embeddingModelId };
    return structuredClone(mock.settings);
  }
  return call('/settings', send('PUT', settings), 'No se pudieron guardar los ajustes');
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

export async function listCollections(): Promise<Collection[]> {
  if (isMockAuth) {
    refreshCollections();
    return structuredClone(mock.collections);
  }
  return call('/collections', { method: 'GET' }, 'No se pudieron cargar las colecciones');
}

export type CollectionInput = Pick<Collection, 'name'> &
  Partial<Pick<Collection, 'description' | 'instructions'>>;

export async function createCollection(input: CollectionInput): Promise<Collection> {
  if (isMockAuth) {
    const collection: Collection = {
      id: nextId('col'),
      name: input.name,
      description: input.description ?? '',
      instructions: input.instructions ?? '',
      createdAt: now(),
      documentCount: 0,
    };
    mock.collections.push(collection);
    return structuredClone(collection);
  }
  return call('/collections', send('POST', input), 'No se pudo crear la colección');
}

export async function updateCollection(id: string, input: CollectionInput): Promise<Collection> {
  if (isMockAuth) {
    const collection = mock.collections.find(c => c.id === id);
    if (!collection) return fail('NOT_FOUND', 'No encontramos la colección.');
    Object.assign(collection, input);
    return structuredClone(collection);
  }
  return call(`/collections/${id}`, send('PUT', input), 'No se pudo guardar la colección');
}

export async function deleteCollection(id: string, cascade = false): Promise<void> {
  if (isMockAuth) {
    const inside = mock.documents.filter(d => d.collectionId === id);
    if (inside.length && !cascade) {
      return fail('CONFLICT', 'La colección tiene documentos. Elimínalos o muévelos primero.');
    }
    for (const doc of inside) await deleteDocument(doc.id);
    mock.collections = mock.collections.filter(c => c.id !== id);
    return;
  }
  await call(
    `/collections/${id}${cascade ? '?cascade=true' : ''}`,
    send('DELETE'),
    'No se pudo eliminar la colección'
  );
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export async function listDocuments(collectionId?: string): Promise<KnowledgeDocument[]> {
  if (isMockAuth) {
    mock.documents.forEach(recount);
    return structuredClone(
      mock.documents.filter(d => !collectionId || d.collectionId === collectionId)
    );
  }
  return call(
    `/documents${qs({ collection: collectionId })}`,
    { method: 'GET' },
    'No se pudieron cargar los documentos'
  );
}

export async function createDocument(
  input: NewDocument
): Promise<{ document: KnowledgeDocument; upload?: UploadTicket }> {
  if (isMockAuth) {
    const stamp = now();
    const document: KnowledgeDocument = {
      id: nextId('doc'),
      collectionId: input.collectionId,
      title: input.title,
      kind: input.kind,
      tags: input.tags ?? [],
      mode: input.mode ?? 'literal',
      enabled: true,
      status: input.kind === 'file' ? 'uploaded' : 'ready',
      currentVersion: 1,
      fileName: input.fileName,
      mimeType: input.mimeType,
      size: input.size,
      sectionCount: 0,
      counts: { ...EMPTY_COUNTS },
      createdAt: stamp,
      updatedAt: stamp,
    };
    mock.documents.push(document);
    mock.versions[document.id] = [
      {
        version: 1,
        fileName: input.fileName ?? `${input.title}.txt`,
        size: input.size ?? input.text?.length ?? 0,
        createdAt: stamp,
        createdBy: 'tú',
      },
    ];
    if (input.kind !== 'file') buildSections(document, makeText(input));
    else mock.texts[`pending:${document.id}`] = makeText(input);
    return {
      document: structuredClone(document),
      upload:
        input.kind === 'file' ? { url: 'mock://upload', method: 'PUT', headers: {} } : undefined,
    };
  }
  return call('/documents', send('POST', input), 'No se pudo crear el documento');
}

export async function markUploaded(id: string): Promise<KnowledgeDocument> {
  if (isMockAuth) {
    const document = mock.documents.find(d => d.id === id);
    if (!document) return fail('NOT_FOUND', 'No encontramos el documento.');
    buildSections(
      document,
      mock.texts[`pending:${id}`] ?? makeText({ title: document.title } as NewDocument)
    );
    return structuredClone(document);
  }
  return call(`/documents/${id}/uploaded`, send('POST'), 'No se pudo registrar el archivo');
}

export async function getDocument(id: string): Promise<DocumentDetail> {
  if (isMockAuth) return mockApi.getDocument(id);
  return call(`/documents/${id}`, { method: 'GET' }, 'No se pudo cargar el documento');
}

export type DocumentPatch = Partial<
  Pick<KnowledgeDocument, 'title' | 'tags' | 'enabled' | 'mode' | 'collectionId'>
>;

export async function updateDocument(id: string, patch: DocumentPatch): Promise<KnowledgeDocument> {
  if (isMockAuth) {
    const document = mock.documents.find(d => d.id === id);
    if (!document) return fail('NOT_FOUND', 'No encontramos el documento.');
    Object.assign(document, patch, { updatedAt: now() });
    return structuredClone(document);
  }
  return call(`/documents/${id}`, send('PUT', patch), 'No se pudo guardar el documento');
}

export async function deleteDocument(id: string): Promise<void> {
  if (isMockAuth) {
    mock.documents = mock.documents.filter(d => d.id !== id);
    mock.sections = mock.sections.filter(s => s.documentId !== id);
    mock.fragments = mock.fragments.filter(f => f.documentId !== id);
    return;
  }
  await call(`/documents/${id}`, send('DELETE'), 'No se pudo eliminar el documento');
}

export async function reprocessDocument(id: string): Promise<void> {
  if (isMockAuth) {
    const document = mock.documents.find(d => d.id === id);
    if (!document) return fail('NOT_FOUND', 'No encontramos el documento.');
    const text = mock.sections
      .filter(s => s.documentId === id)
      .map(s => mock.texts[`${id}:${s.index}`])
      .join('\n\n');
    buildSections(document, text);
    return;
  }
  await call(
    `/documents/${id}/reprocess`,
    send('POST'),
    'No se pudo volver a procesar el documento'
  );
}

// ---------------------------------------------------------------------------
// Processing
// ---------------------------------------------------------------------------

export async function fetchOutline(
  id: string
): Promise<{ sections: Section[]; estimate: Estimate }> {
  if (isMockAuth) {
    const { sections } = mockApi.getDocument(id);
    return { sections, estimate: estimateFor(sections.filter(s => s.state === 'pending')) };
  }
  return call(`/documents/${id}/outline`, { method: 'GET' }, 'No se pudo cargar el índice');
}

export async function processSections(
  id: string,
  sections: ProcessTarget,
  mode?: DocumentMode
): Promise<{ queued: number; estimate: Estimate }> {
  if (isMockAuth) {
    const document = mock.documents.find(d => d.id === id);
    if (!document) return fail('NOT_FOUND', 'No encontramos el documento.');
    if (mode) document.mode = mode;
    const all = mock.sections.filter(s => s.documentId === id);
    const pending = all.filter(s => s.state !== 'done');
    const picked =
      sections === 'all'
        ? pending
        : typeof sections === 'string'
          ? pending.slice(0, Number(sections.split(':')[1]))
          : all.filter(s => sections.includes(s.id));
    picked.forEach(section => mockProcessSection(section, document));
    recount(document);
    return { queued: picked.length, estimate: estimateFor(picked) };
  }
  return call(
    `/documents/${id}/process`,
    send('POST', { sections, ...(mode ? { mode } : {}) }),
    'No se pudo procesar'
  );
}

// ---------------------------------------------------------------------------
// Fragments
// ---------------------------------------------------------------------------

export async function listFragments(
  documentId: string,
  filter: { section?: string; state?: FragmentState } = {}
): Promise<Fragment[]> {
  if (isMockAuth) {
    return structuredClone(
      mock.fragments.filter(
        f =>
          f.documentId === documentId &&
          (!filter.section || f.sectionId === filter.section) &&
          (!filter.state || f.state === filter.state)
      )
    );
  }
  return call(
    `/documents/${documentId}/fragments${qs(filter)}`,
    { method: 'GET' },
    'No se pudieron cargar los fragmentos'
  );
}

export async function editFragment(
  id: string,
  text: string,
  aids?: FragmentAids
): Promise<Fragment> {
  if (isMockAuth) {
    const fragment = mockApi.fragment(id);
    fragment.text = text;
    if (aids) fragment.aids = aids;
    fragment.edited = true;
    const inSource = wordsOf(text).every(w => wordsOf(fragment.sourceText).includes(w));
    fragment.state = inSource ? 'verified' : 'review';
    fragment.checks = fragment.checks.map(c =>
      c.type === 'overlap'
        ? {
            ...c,
            ok: inSource,
            detail: inSource
              ? 'Coincide con el original.'
              : 'Hay palabras que no están en el original.',
          }
        : { ...c, ok: true }
    );
    fragment.updatedAt = now();
    return mockApi.touch(fragment);
  }
  return call(
    `/fragments/${id}`,
    send('PUT', { text, ...(aids ? { aids } : {}) }),
    'No se pudo guardar el fragmento'
  );
}

export async function approveFragment(id: string): Promise<Fragment> {
  if (isMockAuth) {
    const fragment = mockApi.fragment(id);
    if (fragment.state === 'blocked') {
      return fail('UNPROCESSABLE', 'Un fragmento bloqueado no se puede aprobar. Edítalo primero.');
    }
    fragment.state = 'approved';
    return mockApi.touch(fragment);
  }
  return call(`/fragments/${id}/approve`, send('POST'), 'No se pudo aprobar el fragmento');
}

export interface ApproveScope {
  ids?: string[];
  sectionId?: string;
  documentId?: string;
  onlyVerified?: boolean;
}

export async function approveFragments(scope: ApproveScope): Promise<{ approved: number }> {
  if (isMockAuth) {
    let approved = 0;
    for (const f of mock.fragments) {
      const inScope =
        (scope.ids?.includes(f.id) ?? false) ||
        (scope.sectionId === f.sectionId && !scope.ids) ||
        (scope.documentId === f.documentId && !scope.ids);
      if (!inScope || f.state === 'blocked') continue;
      if (f.state === 'review' && !scope.ids) continue;
      if (f.state === 'verified' || f.state === 'review' || f.state === 'draft') {
        f.state = 'approved';
        approved += 1;
      }
    }
    mock.documents.forEach(recount);
    return { approved };
  }
  return call('/fragments/approve', send('POST', scope), 'No se pudo aprobar');
}

export async function deleteFragment(id: string): Promise<void> {
  if (isMockAuth) {
    const fragment = mockApi.fragment(id);
    mock.fragments = mock.fragments.filter(f => f.id !== id);
    mockApi.touch(fragment);
    return;
  }
  await call(`/fragments/${id}`, send('DELETE'), 'No se pudo eliminar el fragmento');
}

export async function splitFragment(id: string, at: number): Promise<Fragment[]> {
  if (isMockAuth) {
    const fragment = mockApi.fragment(id);
    if (at <= 0 || at >= fragment.text.length) {
      return fail('UNPROCESSABLE', 'El punto de corte debe quedar dentro del texto.');
    }
    const second: Fragment = {
      ...structuredClone(fragment),
      id: nextId('frg'),
      text: fragment.text.slice(at).trim(),
      sourceText: fragment.text.slice(at).trim(),
      state: 'verified',
      edited: true,
    };
    fragment.text = fragment.text.slice(0, at).trim();
    fragment.sourceText = fragment.text;
    fragment.state = 'verified';
    fragment.edited = true;
    mock.fragments.splice(mock.fragments.indexOf(fragment) + 1, 0, second);
    mockApi.touch(fragment);
    return structuredClone([fragment, second]);
  }
  return call(`/fragments/${id}/split`, send('POST', { at }), 'No se pudo dividir el fragmento');
}

export async function mergeFragment(id: string): Promise<Fragment> {
  if (isMockAuth) {
    const fragment = mockApi.fragment(id);
    const index = mock.fragments.indexOf(fragment);
    const next = mock.fragments[index + 1];
    if (!next || next.sectionId !== fragment.sectionId) {
      return fail('UNPROCESSABLE', 'No hay un fragmento siguiente para unir.');
    }
    fragment.text = `${fragment.text}\n\n${next.text}`;
    fragment.sourceText = `${fragment.sourceText}\n\n${next.sourceText}`;
    fragment.state = 'verified';
    fragment.edited = true;
    mock.fragments.splice(index + 1, 1);
    return mockApi.touch(fragment);
  }
  return call(`/fragments/${id}/merge`, send('POST'), 'No se pudieron unir los fragmentos');
}

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

export async function publishDocument(
  id: string
): Promise<{ published: number; retired: number; document: KnowledgeDocument }> {
  if (isMockAuth) {
    const document = mock.documents.find(d => d.id === id);
    if (!document) return fail('NOT_FOUND', 'No encontramos el documento.');
    let published = 0;
    for (const f of mock.fragments) {
      if (f.documentId === id && f.state === 'approved') {
        f.state = 'published';
        mock.published.add(f.id);
        published += 1;
      }
    }
    recount(document);
    return { published, retired: 0, document: structuredClone(document) };
  }
  return call(`/documents/${id}/publish`, send('POST'), 'No se pudo publicar');
}

export async function unpublishDocument(id: string): Promise<{ removed: number }> {
  if (isMockAuth) {
    let removed = 0;
    for (const f of mock.fragments) {
      if (f.documentId === id && f.state === 'published') {
        f.state = 'approved';
        mock.published.delete(f.id);
        removed += 1;
      }
    }
    const document = mock.documents.find(d => d.id === id);
    if (document) recount(document);
    return { removed };
  }
  return call(`/documents/${id}/unpublish`, send('POST'), 'No se pudo despublicar');
}

export async function restoreVersion(id: string, version: number): Promise<void> {
  if (isMockAuth) return;
  await call(
    `/documents/${id}/versions/${version}/restore`,
    send('POST'),
    'No se pudo restaurar la versión'
  );
}

// ---------------------------------------------------------------------------
// Search test and store
// ---------------------------------------------------------------------------

export interface SearchInput {
  query: string;
  collections?: string[];
  topK?: number;
  minScore?: number;
}

export async function searchKnowledge(input: SearchInput): Promise<SearchResponse> {
  if (isMockAuth) {
    const threshold = input.minScore ?? mock.settings.minScore;
    const words = wordsOf(input.query);
    const results = mock.fragments
      .filter(f => f.state === 'published')
      .map(f => {
        const doc = mock.documents.find(d => d.id === f.documentId);
        const section = mock.sections.find(s => s.id === f.sectionId);
        const hay = wordsOf(f.text);
        const hits = words.filter(w => hay.some(h => h.includes(w) || w.includes(h))).length;
        return {
          fragmentId: f.id,
          documentId: f.documentId,
          documentTitle: doc?.title ?? '',
          section: section?.title ?? '',
          text: f.text,
          score: words.length ? Math.round((hits / words.length) * 600) / 1000 : 0,
        };
      })
      .filter(r => r.score >= threshold)
      .sort((a, b) => b.score - a.score)
      .slice(0, input.topK ?? mock.settings.topK);
    return { results, thresholdUsed: threshold };
  }
  return call('/search', send('POST', input), 'No se pudo buscar');
}

export async function fetchStore(): Promise<StoreStatus> {
  if (isMockAuth) {
    const provider = ragProvider() ?? 's3vectors';
    const pgMissing = provider === 'pgvector' && !mock.pg;
    return {
      provider,
      status: pgMissing ? 'not_configured' : 'ok',
      detail: pgMissing ? 'Falta configurar la conexión a PostgreSQL.' : 'Almacén disponible.',
      vectorCount: mock.published.size,
    };
  }
  return call('/store', { method: 'GET' }, 'No se pudo consultar el almacén');
}

export async function testStore(): Promise<StoreTest> {
  if (isMockAuth) {
    return {
      ok: true,
      detail: 'La conexión funciona.',
      checks: [
        { name: 'Conexión', ok: true, detail: 'Responde.' },
        { name: 'Permisos', ok: true, detail: 'Puede leer y escribir.' },
        { name: 'Dimensión', ok: true, detail: 'Vectores de 1024 dimensiones.' },
      ],
    };
  }
  return call('/store/test', send('POST'), 'No se pudo probar la conexión');
}

export async function saveStore(input: PgStoreInput): Promise<StoreStatus> {
  if (isMockAuth) {
    mock.pg = {
      host: input.host,
      port: input.port,
      database: input.database,
      user: input.user,
      sslMode: input.sslMode,
    };
    return fetchStore();
  }
  return call('/store', send('PUT', input), 'No se pudo guardar la conexión');
}

// ---------------------------------------------------------------------------
// Upload to the presigned URL (no auth header: the URL is the authorization)
// ---------------------------------------------------------------------------

export function putToTicket(
  ticket: UploadTicket,
  file: Blob,
  onProgress?: (fraction: number) => void
): Promise<void> {
  if (isMockAuth) {
    onProgress?.(1);
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(ticket.method, ticket.url);
    for (const [name, value] of Object.entries(ticket.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`No se pudo subir el archivo (${xhr.status}).`));
    xhr.onerror = () => reject(new Error('No se pudo subir el archivo: revisa tu conexión.'));
    xhr.send(file);
  });
}

/** Creates the document, uploads the file and tells the backend it landed. */
export async function uploadDocument(
  input: Omit<NewDocument, 'kind' | 'fileName' | 'mimeType' | 'size'>,
  file: File,
  onProgress?: (fraction: number) => void
): Promise<KnowledgeDocument> {
  const created = await createDocument({
    ...input,
    kind: 'file',
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    size: file.size,
  });
  if (!created.upload) throw new Error('El servidor no entregó dónde subir el archivo.');
  await putToTicket(created.upload, file, onProgress);
  return markUploaded(created.document.id);
}
