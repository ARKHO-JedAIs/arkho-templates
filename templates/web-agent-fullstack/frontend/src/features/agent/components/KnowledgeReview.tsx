import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Merge, Pencil, Scissors, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { HelpTip } from '@/components/HelpTip';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { HELP, STATE_HELP } from '../knowledgeHelp';
import { CHECK_LABEL, FRAGMENT_HINT, FRAGMENT_LABEL, SECTION_LABEL } from '../knowledgeLabels';
import {
  approveFragment,
  approveFragments,
  deleteFragment,
  editFragment,
  fetchOutline,
  listFragments,
  mergeFragment,
  processSections,
  splitFragment,
  type DocumentDetail,
  type Estimate,
  type Fragment,
  type ProcessTarget,
  type Section,
} from '../knowledgeService';
import { CARD_CLASS } from './GuardrailParts';
import { Confirm, StateBadge, errorText, failToast } from './KnowledgeParts';

const wordsOf = (value: string) => value.toLowerCase().split(/\s+/).filter(Boolean);

/** Words of the text that are not in the original, so the person can see what changed. */
export function DiffText({ text, source }: { text: string; source: string }) {
  const known = new Set(wordsOf(source).map(word => word.replace(/[^\p{L}\p{N}]/gu, '')));
  return (
    <p className='whitespace-pre-wrap text-sm'>
      {text.split(/(\s+)/).map((part, index) => {
        const clean = part.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
        const isNew = clean && !known.has(clean);
        return isNew ? (
          <mark key={index} className='rounded bg-warning/20 px-0.5 text-foreground'>
            {part}
          </mark>
        ) : (
          <span key={index}>{part}</span>
        );
      })}
    </p>
  );
}

const money = (estimate: Estimate) => `US$ ${estimate.costUsd.toFixed(2)}`;

interface FragmentCardProps {
  fragment: Fragment;
  canManage: boolean;
  busy: boolean;
  run: (action: () => Promise<unknown>, done: string, fallback: string) => Promise<boolean>;
}

function FragmentCard({ fragment, canManage, busy, run }: FragmentCardProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(fragment.text);
  const [confirming, setConfirming] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const frozen = fragment.state === 'published' || fragment.state === 'retired';
  const canApprove =
    canManage && !frozen && fragment.state !== 'approved' && fragment.state !== 'blocked';

  return (
    <li className='grid gap-3 rounded-lg border border-border p-3'>
      <div className='flex flex-wrap items-center gap-2'>
        <StateBadge state={fragment.state} />
        <HelpTip
          content={STATE_HELP[fragment.state]}
          label={`Ayuda: estado ${FRAGMENT_LABEL[fragment.state].toLowerCase()}`}
        />
        {fragment.edited && (
          <Badge variant='outline' className='font-normal'>
            Editado
          </Badge>
        )}
        <span className='text-xs text-muted-foreground'>{FRAGMENT_HINT[fragment.state]}</span>
      </div>

      <div className='grid gap-3 md:grid-cols-2'>
        <div className='grid content-start gap-1'>
          <p className='text-xs font-medium text-muted-foreground'>Original</p>
          <p className='whitespace-pre-wrap rounded-md bg-muted/50 p-2 text-sm'>
            {fragment.sourceText}
          </p>
        </div>
        <div className='grid content-start gap-1'>
          <p className='text-xs font-medium text-muted-foreground'>Lo que usará el agente</p>
          {editing ? (
            <Textarea
              ref={area}
              aria-label='Texto del fragmento'
              rows={5}
              value={draft}
              onChange={event => setDraft(event.target.value)}
            />
          ) : (
            <div className='rounded-md bg-muted/50 p-2'>
              <DiffText text={fragment.text} source={fragment.sourceText} />
            </div>
          )}
        </div>
      </div>

      <ul className='grid gap-1'>
        {fragment.checks.map(check => (
          <li key={check.type} className='flex items-start gap-2 text-xs'>
            <span className={check.ok ? 'text-success-strong' : 'text-destructive-strong'}>
              {check.ok ? 'Correcto' : 'Atención'}
            </span>
            <span className='text-muted-foreground'>
              <strong className='font-medium text-foreground'>{CHECK_LABEL[check.type]}:</strong>{' '}
              {check.detail}
            </span>
          </li>
        ))}
      </ul>

      <div className='flex items-start gap-1 text-xs text-muted-foreground'>
        <details>
          <summary className='cursor-pointer'>
            Ayudas de búsqueda: no se muestran al cliente
          </summary>
          <div className='mt-1 grid gap-1'>
            <p>Título: {fragment.aids.title}</p>
            <p>Resumen: {fragment.aids.summary}</p>
            <p>Palabras clave: {fragment.aids.keywords.join(', ')}</p>
            <p>Preguntas: {fragment.aids.questions.join(' · ')}</p>
          </div>
        </details>
        <HelpTip content={HELP.aids} label='Ayuda: ayudas de búsqueda' />
      </div>

      {canManage && !frozen && (
        <div className='flex flex-wrap gap-2'>
          {editing ? (
            <>
              <Button
                size='sm'
                disabled={busy || !draft.trim()}
                onClick={() =>
                  void run(
                    () => editFragment(fragment.id, draft),
                    'Fragmento guardado y verificado de nuevo.',
                    'No se pudo guardar el fragmento'
                  ).then(ok => ok && setEditing(false))
                }
              >
                Guardar
              </Button>
              <Button
                size='sm'
                variant='outline'
                disabled={busy}
                onClick={() => {
                  const at = area.current?.selectionStart ?? 0;
                  void run(
                    () => splitFragment(fragment.id, at),
                    'Fragmento dividido.',
                    'No se pudo dividir el fragmento'
                  ).then(ok => ok && setEditing(false));
                }}
              >
                <Scissors className='h-4 w-4' /> Dividir en el cursor
              </Button>
              <Button
                size='sm'
                variant='ghost'
                onClick={() => {
                  setDraft(fragment.text);
                  setEditing(false);
                }}
              >
                Cancelar
              </Button>
            </>
          ) : (
            <>
              <Button size='sm' variant='outline' onClick={() => setEditing(true)}>
                <Pencil className='h-4 w-4' /> Editar
              </Button>
              <Button
                size='sm'
                variant='outline'
                disabled={busy}
                onClick={() =>
                  void run(
                    () => mergeFragment(fragment.id),
                    'Fragmentos unidos.',
                    'No se pudieron unir los fragmentos'
                  )
                }
              >
                <Merge className='h-4 w-4' /> Unir con el siguiente
              </Button>
              <Button
                size='sm'
                variant='outline'
                aria-label='Eliminar fragmento'
                disabled={busy}
                onClick={() =>
                  void run(
                    () => deleteFragment(fragment.id),
                    'Fragmento eliminado.',
                    'No se pudo eliminar el fragmento'
                  )
                }
              >
                <Trash2 className='h-4 w-4' />
              </Button>
            </>
          )}
          {canApprove && !editing && (
            <Button
              size='sm'
              disabled={busy}
              onClick={() =>
                fragment.state === 'review'
                  ? setConfirming(true)
                  : void run(
                      () => approveFragment(fragment.id),
                      'Fragmento aprobado.',
                      'No se pudo aprobar el fragmento'
                    )
              }
            >
              <Check className='h-4 w-4' /> Aprobar
            </Button>
          )}
        </div>
      )}

      <Confirm
        open={confirming}
        title='¿Aprobar un fragmento por revisar?'
        action='Sí, aprobar'
        busy={busy}
        onClose={() => setConfirming(false)}
        onConfirm={() =>
          void run(
            () => approveFragments({ ids: [fragment.id] }),
            'Fragmento aprobado.',
            'No se pudo aprobar el fragmento'
          ).then(() => setConfirming(false))
        }
      >
        <p>
          Este fragmento no coincide del todo con el original. Aprueba solo si ya lo comparaste y
          dice lo mismo.
        </p>
      </Confirm>
    </li>
  );
}

interface Props {
  canManage: boolean;
  detail: DocumentDetail;
  onChanged: () => void;
}

export function KnowledgeReview({ canManage, detail, onChanged }: Props) {
  const doc = detail.document;
  const documentId = doc.id;
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [fragments, setFragments] = useState<Fragment[]>([]);
  const [pending, setPending] = useState<{
    target: ProcessTarget;
    label: string;
    sections: Section[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const outline = await fetchOutline(documentId);
      setEstimate(outline.estimate);
      setFragments(open ? await listFragments(documentId, { section: open }) : []);
      setError('');
    } catch (err) {
      setError(errorText(err, 'No se pudo cargar el documento'));
    }
  }, [documentId, open]);

  // The tab reloads the document after every change and while it is working; follow it.
  useEffect(() => {
    void load();
  }, [load, detail]);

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

  if (error) {
    return (
      <div className='flex flex-col items-start gap-3'>
        <p className='text-sm text-destructive'>{error}</p>
        <Button variant='outline' onClick={() => void load()}>
          Reintentar
        </Button>
      </div>
    );
  }

  const sections = detail.sections;
  const pendingSections = sections.filter(section => section.state !== 'done');
  const counts = doc.counts;
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const approvedCount = counts.approved + counts.published;

  const ask = (target: ProcessTarget, label: string, list: Section[]) =>
    setPending({ target, label, sections: list });

  const confirmProcess = async () => {
    if (!pending) return;
    const { target } = pending;
    const ok = await run(
      () => processSections(documentId, target),
      'Generando fragmentos. Aparecen como borradores.',
      'No se pudieron generar los fragmentos'
    );
    if (ok) setPending(null);
  };

  const pendingCost = pending
    ? Math.round(
        pending.sections.reduce((sum, s) => sum + (s.estimatedTokens + 300) * 1.44, 0) * 0.11
      ) / 100000
    : 0;

  return (
    <div className='grid gap-4'>
      <section className={CARD_CLASS}>
        <div className='flex flex-wrap items-end justify-between gap-3'>
          <div>
            <h2 className='text-base font-semibold text-foreground'>{doc.title}</h2>
            <p className='text-sm text-muted-foreground'>
              {approvedCount} de {total} aprobados
            </p>
          </div>
        </div>
        {doc.status === 'extracting' && (
          <p className='text-sm text-muted-foreground'>Extrayendo el texto del documento...</p>
        )}
        {doc.status === 'error' && <p className='text-sm text-destructive'>{doc.error}</p>}
        {estimate && pendingSections.length > 0 && (
          <p className='text-xs text-muted-foreground'>
            Generar todos los fragmentos pendientes usaría unos{' '}
            {estimate.inputTokens.toLocaleString('es-CL')} tokens de entrada y{' '}
            {estimate.outputTokens.toLocaleString('es-CL')} de salida: unos {money(estimate)}. No se
            envía nada al modelo hasta que lo pidas.
          </p>
        )}
        {canManage && doc.status === 'ready' && (
          <div className='flex flex-wrap items-center gap-x-4 gap-y-2'>
            <div className='flex items-center gap-1'>
              <Button
                size='sm'
                variant='outline'
                disabled={busy || pendingSections.length === 0}
                onClick={() => ask('all', 'todas las secciones pendientes', pendingSections)}
              >
                Generar todos los fragmentos
              </Button>
              <HelpTip content={HELP.processAll} label='Ayuda: generar todos los fragmentos' />
            </div>
            <div className='flex items-center gap-1'>
              <Button
                size='sm'
                variant='outline'
                disabled={busy || pendingSections.length === 0}
                onClick={() =>
                  ask('next:5', 'las siguientes 5 secciones', pendingSections.slice(0, 5))
                }
              >
                Generar las siguientes 5 secciones
              </Button>
              <HelpTip
                content={HELP.processNext}
                label='Ayuda: generar las siguientes 5 secciones'
              />
            </div>
            <div className='flex items-center gap-1'>
              <Button
                size='sm'
                variant='outline'
                disabled={busy || counts.verified === 0}
                onClick={() =>
                  void run(
                    () => approveFragments({ documentId, onlyVerified: true }),
                    'Fragmentos verificados aprobados.',
                    'No se pudo aprobar'
                  )
                }
              >
                Aprobar todos los verificados
              </Button>
              <HelpTip
                content={HELP.approveVerified}
                label='Ayuda: aprobar todos los verificados'
              />
            </div>
          </div>
        )}
      </section>

      <section className={CARD_CLASS}>
        <div className='flex items-center gap-1'>
          <h2 className='text-base font-semibold text-foreground'>Índice del documento</h2>
          <HelpTip content={HELP.outline} label='Ayuda: índice del documento' />
        </div>
        {sections.length === 0 ? (
          <p className='text-sm text-muted-foreground'>Este documento aún no tiene secciones.</p>
        ) : (
          <ul className='grid gap-2'>
            {sections.map(section => (
              <li key={section.id} className='grid gap-2 rounded-lg border border-border'>
                <div className='flex flex-wrap items-center justify-between gap-2 px-3 py-2'>
                  <button
                    type='button'
                    className='flex items-center gap-1 text-left text-sm font-medium'
                    aria-expanded={open === section.id}
                    onClick={() => setOpen(open === section.id ? null : section.id)}
                    style={{ paddingLeft: `${(section.level - 1) * 12}px` }}
                  >
                    {open === section.id ? (
                      <ChevronDown className='h-4 w-4' />
                    ) : (
                      <ChevronRight className='h-4 w-4' />
                    )}
                    {section.title}
                  </button>
                  <div className='flex items-center gap-2'>
                    <Badge variant='outline' className='font-normal'>
                      {SECTION_LABEL[section.state]}
                    </Badge>
                    <span className='text-xs text-muted-foreground'>
                      ~{section.estimatedTokens} tokens
                    </span>
                    {canManage && section.state !== 'done' && section.state !== 'processing' && (
                      <Button
                        size='sm'
                        variant='outline'
                        aria-label={`Generar fragmentos de esta sección: ${section.title}`}
                        disabled={busy}
                        onClick={() =>
                          ask([section.id], `la sección «${section.title}»`, [section])
                        }
                      >
                        Generar fragmentos de esta sección
                      </Button>
                    )}
                  </div>
                </div>
                {section.error && <p className='px-3 text-xs text-destructive'>{section.error}</p>}
                {open === section.id && (
                  <div className='grid gap-3 border-t border-border p-3'>
                    {fragments.length === 0 ? (
                      <p className='text-sm text-muted-foreground'>
                        {section.state === 'done'
                          ? 'Esta sección no generó fragmentos.'
                          : 'Aún no se generan fragmentos de esta sección.'}
                      </p>
                    ) : (
                      <>
                        {canManage && (
                          <div>
                            <Button
                              size='sm'
                              variant='outline'
                              disabled={busy}
                              onClick={() =>
                                void run(
                                  () =>
                                    approveFragments({ sectionId: section.id, onlyVerified: true }),
                                  'Fragmentos verificados aprobados.',
                                  'No se pudo aprobar'
                                )
                              }
                            >
                              Aprobar verificados de la sección
                            </Button>
                          </div>
                        )}
                        <ul className='grid gap-3'>
                          {fragments.map(fragment => (
                            <FragmentCard
                              key={fragment.id}
                              fragment={fragment}
                              canManage={canManage}
                              busy={busy}
                              run={run}
                            />
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <Confirm
        open={pending !== null}
        title='¿Generar fragmentos con el modelo?'
        action='Generar'
        busy={busy}
        onClose={() => setPending(null)}
        onConfirm={() => void confirmProcess()}
      >
        <p>
          Se enviará {pending?.label} al modelo para armar fragmentos. Costo estimado: unos US${' '}
          {pendingCost.toFixed(2)}. Los resultados quedan como borradores: nada llega al agente
          hasta que los apruebes y publiques.
        </p>
      </Confirm>
    </div>
  );
}
