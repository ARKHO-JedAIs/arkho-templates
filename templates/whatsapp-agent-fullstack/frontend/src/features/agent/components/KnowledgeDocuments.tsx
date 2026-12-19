import { useState } from 'react';
import {
  FileText,
  FileType2,
  HelpCircle,
  Image,
  ListChecks,
  RefreshCw,
  Table2,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { HelpTip } from '@/components/HelpTip';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { formatDate } from '../format';
import { STATUS_CLASS, STATUS_LABEL, formatSize } from '../knowledgeLabels';
import { HELP, PRIMARY_HELP } from '../knowledgeHelp';
import {
  EMPTY_COUNTS,
  approveFragments,
  deleteDocument,
  reprocessDocument,
  updateDocument,
  type Collection,
  type FragmentState,
  type KnowledgeDocument,
  type Section,
} from '../knowledgeService';
import { STEP_LABEL, STEP_ORDER, deriveStep, primaryAction } from '../knowledgeSteps';
import { CARD_CLASS } from './GuardrailParts';
import { Confirm, StateBadge, failToast } from './KnowledgeParts';

const STATES: FragmentState[] = ['verified', 'review', 'blocked', 'approved', 'published'];

function KindIcon({ doc }: { doc: KnowledgeDocument }) {
  const className = 'h-4 w-4 shrink-0 text-muted-foreground';
  if (doc.kind === 'faq') return <HelpCircle className={className} />;
  const name = (doc.fileName ?? '').toLowerCase();
  if (/\.(png|jpe?g|webp)$/.test(name)) return <Image className={className} />;
  if (/\.(csv|xlsx)$/.test(name)) return <Table2 className={className} />;
  if (/\.(docx|pdf)$/.test(name)) return <FileType2 className={className} />;
  return <FileText className={className} />;
}

interface Props {
  documents: KnowledgeDocument[];
  collections: Collection[];
  selectedId: string | null;
  /** Sections of the selected document, for an exact step. */
  selectedSections?: Section[];
  canManage: boolean;
  /** Opens a document in the step it is in. */
  onOpen: (id: string) => void;
  /** Opens a document straight in the Revisar step, whatever step it is in. */
  onReview: (id: string) => void;
  onChanged: () => void;
}

/** The documents, always visible: each one shows its step and the next thing to do with it. */
export function KnowledgeDocuments({
  documents,
  collections,
  selectedId,
  selectedSections,
  canManage,
  onOpen,
  onReview,
  onChanged,
}: Props) {
  const [filter, setFilter] = useState('');
  const [deleting, setDeleting] = useState<KnowledgeDocument | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<unknown>, done: string, fallback: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(done);
      onChanged();
      return true;
    } catch (err) {
      failToast(err, fallback);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const collectionName = (id: string) => collections.find(c => c.id === id)?.name ?? '-';
  const shown = documents.filter(d => !filter || d.collectionId === filter);

  const perform = (doc: KnowledgeDocument, kind: ReturnType<typeof primaryAction>['kind']) => {
    if (kind === 'approve') {
      // The view follows the document to whatever step it reaches.
      void run(
        () => approveFragments({ documentId: doc.id, onlyVerified: true }),
        'Fragmentos verificados aprobados.',
        'No se pudo aprobar'
      ).then(ok => ok && onOpen(doc.id));
    } else if (kind === 'reprocess') {
      void run(
        () => reprocessDocument(doc.id),
        'Documento leído de nuevo. Genera sus fragmentos otra vez.',
        'No se pudo volver a leer el documento'
      );
    } else if (kind !== 'reading') {
      onOpen(doc.id);
    }
  };

  return (
    <section className={CARD_CLASS} aria-label='Documentos'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 className='text-base font-semibold text-foreground'>Documentos</h2>
        <Select
          aria-label='Filtrar por colección'
          className='w-44'
          value={filter}
          onChange={event => setFilter(event.target.value)}
        >
          <option value=''>Todas las colecciones</option>
          {collections.map(collection => (
            <option key={collection.id} value={collection.id}>
              {collection.name}
            </option>
          ))}
        </Select>
      </div>

      {shown.length === 0 ? (
        <p className='text-sm text-muted-foreground'>
          No hay documentos aquí. Empieza en el paso «Subir».
        </p>
      ) : (
        <ul className='grid gap-2'>
          {shown.map(doc => {
            const counts = doc.counts ?? EMPTY_COUNTS;
            const selected = doc.id === selectedId;
            const info = deriveStep(doc, selected ? selectedSections : undefined);
            const primary = primaryAction(doc, info);
            return (
              <li
                key={doc.id}
                aria-current={selected ? 'true' : undefined}
                className={cn(
                  'grid gap-2 rounded-lg border px-3 py-3',
                  selected ? 'border-primary bg-primary/5' : 'border-border'
                )}
              >
                <div className='flex items-center gap-2'>
                  <KindIcon doc={doc} />
                  <button
                    type='button'
                    className='min-w-0 flex-1 truncate text-left text-sm font-medium text-foreground hover:underline'
                    onClick={() => onOpen(doc.id)}
                  >
                    {doc.title}
                  </button>
                </div>
                <div className='flex flex-wrap items-center gap-1'>
                  <Badge variant='outline' className='font-normal'>
                    Paso {STEP_ORDER.indexOf(info.step) + 1} · {STEP_LABEL[info.step]}
                  </Badge>
                  <Badge variant='outline' className={cn('font-normal', STATUS_CLASS[doc.status])}>
                    {STATUS_LABEL[doc.status]}
                  </Badge>
                  {doc.mode === 'reformat' && (
                    <Badge variant='outline' className='font-normal'>
                      Reformateado
                    </Badge>
                  )}
                </div>
                <p className='text-xs text-muted-foreground'>
                  {collectionName(doc.collectionId)} · {doc.sectionCount} sección(es)
                  {doc.size !== undefined ? ` · ${formatSize(doc.size)}` : ''} · actualizado{' '}
                  {formatDate(doc.updatedAt)}
                </p>
                {doc.error && <p className='text-xs text-destructive'>{doc.error}</p>}
                <div className='flex flex-wrap gap-1'>
                  {STATES.filter(state => counts[state] > 0).map(state => (
                    <StateBadge key={state} state={state} count={counts[state]} />
                  ))}
                </div>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <div className='flex items-center gap-1'>
                    {info.step !== 'review' && doc.status === 'ready' && doc.sectionCount > 0 && (
                      <Button
                        variant='outline'
                        size='sm'
                        aria-label={`Revisar ${doc.title}`}
                        onClick={() => onReview(doc.id)}
                      >
                        <ListChecks className='h-4 w-4' /> Revisar
                      </Button>
                    )}
                    <Button
                      size='sm'
                      disabled={
                        busy ||
                        primary.kind === 'reading' ||
                        (!canManage && (primary.kind === 'approve' || primary.kind === 'reprocess'))
                      }
                      onClick={() => perform(doc, primary.kind)}
                    >
                      {primary.label}
                    </Button>
                    <HelpTip
                      content={PRIMARY_HELP[primary.kind]}
                      label={`Ayuda: ${primary.label.toLowerCase()}`}
                    />
                  </div>
                  {canManage && (
                    <div className='flex items-center gap-1'>
                      <Switch
                        aria-label={`Usar ${doc.title}`}
                        checked={doc.enabled}
                        onCheckedChange={enabled =>
                          void run(
                            () => updateDocument(doc.id, { enabled }),
                            enabled ? 'Documento activado.' : 'Documento desactivado.',
                            'No se pudo cambiar el documento'
                          )
                        }
                      />
                      <HelpTip content={HELP.enable} label='Ayuda: usar documento' />
                      <Button
                        variant='ghost'
                        size='icon'
                        aria-label={`Volver a leer ${doc.title}`}
                        disabled={busy}
                        onClick={() => perform(doc, 'reprocess')}
                      >
                        <RefreshCw className='h-4 w-4' />
                      </Button>
                      <Button
                        variant='ghost'
                        size='icon'
                        aria-label={`Eliminar ${doc.title}`}
                        onClick={() => setDeleting(doc)}
                      >
                        <Trash2 className='h-4 w-4' />
                      </Button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Confirm
        open={deleting !== null}
        title='¿Eliminar el documento?'
        action='Eliminar'
        busy={busy}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          const target = deleting;
          if (!target) return;
          void run(
            () => deleteDocument(target.id),
            'Documento eliminado.',
            'No se pudo eliminar el documento'
          ).then(() => setDeleting(null));
        }}
      >
        <p>
          Se borran el original, sus fragmentos y lo que el agente ya había aprendido de él. No se
          puede deshacer.
        </p>
      </Confirm>
    </section>
  );
}
