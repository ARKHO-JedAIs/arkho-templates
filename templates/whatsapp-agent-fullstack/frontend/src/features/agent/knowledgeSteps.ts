import type { FragmentCounts, KnowledgeDocument, Section } from './knowledgeService';

export type KnowledgeStep = 'upload' | 'review' | 'publish' | 'test';

export const STEP_ORDER: KnowledgeStep[] = ['upload', 'review', 'publish', 'test'];

export const STEP_LABEL: Record<KnowledgeStep, string> = {
  upload: 'Subir',
  review: 'Revisar',
  publish: 'Publicar',
  test: 'Probar',
};

export interface StepInfo {
  step: KnowledgeStep;
  /** The file is still being read: nothing to do yet but wait. */
  reading: boolean;
}

/** Fragments that still wait for a decision (not approved, published or retired). */
export const openFragments = (counts: FragmentCounts) =>
  counts.draft + counts.verified + counts.review + counts.blocked;

/**
 * The step a document is in. With its sections the answer is exact; without them
 * (rows of the list) a document with sections and no fragments yet counts as
 * "sections to process".
 */
export function deriveStep(doc: KnowledgeDocument | undefined, sections?: Section[]): StepInfo {
  if (!doc) return { step: 'upload', reading: false };
  if (doc.status === 'uploaded' || doc.status === 'extracting') {
    return { step: 'upload', reading: true };
  }
  if (doc.status === 'error') return { step: 'upload', reading: false };

  const counts = doc.counts;
  const open = openFragments(counts);
  const anyFragment = open + counts.approved + counts.published > 0;
  const pendingSections = sections
    ? sections.some(section => section.state !== 'done')
    : doc.sectionCount > 0 && !anyFragment;

  if (pendingSections || open > 0) return { step: 'review', reading: false };
  if (counts.approved > 0) return { step: 'publish', reading: false };
  if (counts.published > 0) return { step: 'test', reading: false };
  return { step: 'review', reading: false };
}

export interface Reachable {
  upload: boolean;
  review: boolean;
  publish: boolean;
  test: boolean;
}

/** Steps the person may open by hand: the ones that have something to show. */
export function reachableSteps(
  doc: KnowledgeDocument | undefined,
  anyPublished: boolean
): Reachable {
  const ready = doc?.status === 'ready';
  return {
    upload: true,
    review: ready,
    publish: ready && doc.counts.approved + doc.counts.published > 0,
    test: anyPublished || (ready && doc.counts.published > 0),
  };
}

export type PrimaryKind =
  'reading' | 'reprocess' | 'process' | 'approve' | 'review' | 'publish' | 'test';

export interface PrimaryAction {
  kind: PrimaryKind;
  label: string;
}

/** The one button a document row offers: the next thing to do with it. */
export function primaryAction(doc: KnowledgeDocument, info: StepInfo): PrimaryAction {
  if (info.reading) return { kind: 'reading', label: 'Leyendo...' };
  if (doc.status === 'error') return { kind: 'reprocess', label: 'Volver a leer' };
  const counts = doc.counts;
  switch (info.step) {
    case 'review':
      if (counts.verified > 0) {
        return {
          kind: 'approve',
          label: `Aprobar ${counts.verified} verificado${counts.verified === 1 ? '' : 's'}`,
        };
      }
      return openFragments(counts) > 0
        ? { kind: 'review', label: 'Revisar fragmentos' }
        : { kind: 'process', label: 'Generar fragmentos' };
    case 'publish':
      return { kind: 'publish', label: 'Publicar' };
    case 'test':
      return { kind: 'test', label: 'Probar' };
    default:
      return { kind: 'review', label: 'Revisar fragmentos' };
  }
}
