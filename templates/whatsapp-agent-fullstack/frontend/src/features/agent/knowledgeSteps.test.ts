import { describe, expect, it } from 'vitest';
import {
  EMPTY_COUNTS,
  type FragmentCounts,
  type KnowledgeDocument,
  type Section,
} from './knowledgeService';
import { deriveStep, primaryAction, reachableSteps } from './knowledgeSteps';

const doc = (
  counts: Partial<FragmentCounts> = {},
  patch: Partial<KnowledgeDocument> = {}
): KnowledgeDocument => ({
  id: 'd1',
  collectionId: 'c1',
  title: 'Manual',
  kind: 'text',
  tags: [],
  mode: 'literal',
  enabled: true,
  status: 'ready',
  currentVersion: 1,
  sectionCount: 2,
  counts: { ...EMPTY_COUNTS, ...counts },
  createdAt: '',
  updatedAt: '',
  ...patch,
});

const section = (state: Section['state']): Section => ({
  id: 's',
  documentId: 'd1',
  index: 0,
  title: 'T',
  level: 1,
  chars: 10,
  estimatedTokens: 3,
  state,
});

describe('deriveStep', () => {
  it('starts at Subir when there is no document', () => {
    expect(deriveStep(undefined)).toEqual({ step: 'upload', reading: false });
  });

  it('is reading while the file is uploaded or extracting', () => {
    expect(deriveStep(doc({}, { status: 'uploaded' }))).toEqual({ step: 'upload', reading: true });
    expect(deriveStep(doc({}, { status: 'extracting' }))).toEqual({
      step: 'upload',
      reading: true,
    });
  });

  it('stays in Subir, not reading, when the document failed', () => {
    expect(deriveStep(doc({}, { status: 'error' }))).toEqual({ step: 'upload', reading: false });
  });

  it('is in Revisar with sections to process or fragments to decide', () => {
    expect(deriveStep(doc()).step).toBe('review');
    expect(deriveStep(doc({ verified: 1 })).step).toBe('review');
    expect(deriveStep(doc({ blocked: 1, approved: 2 })).step).toBe('review');
  });

  it('uses the sections, when it has them, to know if something is still unprocessed', () => {
    const approved = doc({ approved: 2 });
    expect(deriveStep(approved).step).toBe('publish');
    expect(deriveStep(approved, [section('done'), section('pending')]).step).toBe('review');
    expect(deriveStep(approved, [section('done'), section('processing')]).step).toBe('review');
    expect(deriveStep(approved, [section('done')]).step).toBe('publish');
  });

  it('is in Publicar when everything open was approved', () => {
    expect(deriveStep(doc({ approved: 3 }), [section('done')]).step).toBe('publish');
    expect(deriveStep(doc({ approved: 1, published: 2 }), [section('done')]).step).toBe('publish');
  });

  it('is in Probar once it is published and nothing else is waiting', () => {
    expect(deriveStep(doc({ published: 3 }), [section('done')]).step).toBe('test');
    expect(deriveStep(doc({ published: 3, retired: 2 }), [section('done')]).step).toBe('test');
  });

  it('goes back to Revisar when a published fragment is edited', () => {
    expect(deriveStep(doc({ published: 2, review: 1 }), [section('done')]).step).toBe('review');
  });
});

describe('reachableSteps', () => {
  it('opens only the steps that have something to show', () => {
    expect(reachableSteps(undefined, false)).toEqual({
      upload: true,
      review: false,
      publish: false,
      test: false,
    });
    expect(reachableSteps(doc(), false)).toMatchObject({
      review: true,
      publish: false,
      test: false,
    });
    expect(reachableSteps(doc({ approved: 1 }), false)).toMatchObject({ publish: true });
    expect(reachableSteps(doc({ published: 1 }), false)).toMatchObject({ test: true });
    expect(reachableSteps(undefined, true)).toMatchObject({ test: true, review: false });
  });

  it('does not open Revisar while the file is being read', () => {
    expect(reachableSteps(doc({}, { status: 'extracting' }), false).review).toBe(false);
  });
});

describe('primaryAction', () => {
  const act = (d: KnowledgeDocument) => primaryAction(d, deriveStep(d));

  it('offers the one next thing for each state', () => {
    expect(act(doc({}, { status: 'extracting' }))).toEqual({
      kind: 'reading',
      label: 'Leyendo...',
    });
    expect(act(doc({}, { status: 'error' })).kind).toBe('reprocess');
    expect(act(doc())).toEqual({ kind: 'process', label: 'Generar fragmentos' });
    expect(act(doc({ verified: 1 }))).toEqual({ kind: 'approve', label: 'Aprobar 1 verificado' });
    expect(act(doc({ verified: 4 })).label).toBe('Aprobar 4 verificados');
    expect(act(doc({ review: 1 }))).toEqual({ kind: 'review', label: 'Revisar fragmentos' });
    expect(act(doc({ approved: 2 }))).toEqual({ kind: 'publish', label: 'Publicar' });
    expect(act(doc({ published: 2 }))).toEqual({ kind: 'test', label: 'Probar' });
  });
});
