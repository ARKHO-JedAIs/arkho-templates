import type { CheckType, DocumentStatus, FragmentState, SectionState } from './knowledgeService';

export const FRAGMENT_LABEL: Record<FragmentState, string> = {
  draft: 'Borrador',
  verified: 'Verificado',
  review: 'Revisar',
  blocked: 'Bloqueado',
  approved: 'Aprobado',
  published: 'Publicado',
  retired: 'Retirado',
};

export const FRAGMENT_CLASS: Record<FragmentState, string> = {
  draft: 'border-border bg-muted text-muted-foreground',
  verified: 'border-success/25 bg-success/10 text-success-strong',
  review: 'border-warning/25 bg-warning/10 text-warning',
  blocked: 'border-destructive/25 bg-destructive/10 text-destructive',
  approved: 'border-primary/25 bg-primary/10 text-primary',
  published: 'border-transparent bg-primary text-primary-foreground',
  retired: 'border-border bg-muted text-muted-foreground',
};

export const FRAGMENT_HINT: Record<FragmentState, string> = {
  draft: 'Aún sin verificar.',
  verified: 'Pasó todas las verificaciones contra el original.',
  review: 'Algo no coincide del todo con el original: léelo antes de aprobar.',
  blocked: 'Contiene datos que no están en el original. No se puede aprobar tal cual.',
  approved: 'Listo para publicar.',
  published: 'El agente ya lo usa.',
  retired: 'Reemplazado por una versión nueva.',
};

export const STATUS_LABEL: Record<DocumentStatus, string> = {
  uploaded: 'Subido',
  extracting: 'Extrayendo',
  ready: 'Listo',
  error: 'Error',
};

export const STATUS_CLASS: Record<DocumentStatus, string> = {
  uploaded: 'border-border bg-muted text-muted-foreground',
  extracting: 'border-warning/25 bg-warning/10 text-warning',
  ready: 'border-success/25 bg-success/10 text-success-strong',
  error: 'border-destructive/25 bg-destructive/10 text-destructive',
};

export const SECTION_LABEL: Record<SectionState, string> = {
  pending: 'Sin fragmentos',
  processing: 'Generando',
  done: 'Con fragmentos',
  error: 'Con error',
};

export const CHECK_LABEL: Record<CheckType, string> = {
  numbers: 'Números y fechas',
  entities: 'Nombres propios',
  overlap: 'Fidelidad al original',
  size: 'Tamaño',
  duplicate: 'Duplicado',
};

export const ACCEPTED_FILES = '.txt,.md,.html,.htm,.docx,.pdf,.csv,.xlsx,.png,.jpg,.jpeg,.webp';

export const formatSize = (bytes?: number) => {
  if (bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};
