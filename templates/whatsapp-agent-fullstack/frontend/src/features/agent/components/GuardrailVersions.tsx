import { useState } from 'react';
import { Eye, EyeOff, RotateCcw, Save, Trash2, Upload } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { GuardrailConfig, GuardrailVersion } from '../guardrailsService';
import { FILTERS, PII, PII_ACTIONS } from '../guardrailLabels';
import { formatDate } from '../format';
import { GuardrailCard } from './GuardrailParts';

const NONE = 'Ninguno';

/** What one saved configuration contains, as short labelled lines. */
function summarizeConfig(config: GuardrailConfig): { label: string; value: string }[] {
  const filters = FILTERS.filter(item => config.filters[item.id]).map(item => item.label);
  const pii = PII.filter(item => config.pii[item.id] !== 'OFF').map(item => {
    const action = PII_ACTIONS.find(candidate => candidate.id === config.pii[item.id]);
    return `${item.label} (${action?.label.toLowerCase() ?? ''})`;
  });
  const patterns = config.patterns.map(
    item => `${item.name} (${item.action === 'BLOCK' ? 'bloquear el mensaje' : 'ocultar el dato'})`
  );
  return [
    { label: 'Filtros de contenido', value: filters.join(', ') || NONE },
    { label: 'Temas prohibidos', value: config.topics.map(topic => topic.name).join(', ') || NONE },
    { label: 'Palabras bloqueadas', value: config.words.join(', ') || NONE },
    { label: 'Datos sensibles', value: pii.join(', ') || NONE },
    { label: 'Datos personalizados', value: patterns.join(', ') || NONE },
    { label: 'Mensaje al bloquear al cliente', value: config.messages.input },
    { label: 'Mensaje al bloquear la respuesta', value: config.messages.output },
  ];
}

function VersionContent({ config }: { config: GuardrailConfig | null }) {
  if (!config) return <Skeleton className='h-24 w-full rounded-lg' />;
  return (
    <dl className='grid gap-2 rounded-lg bg-muted p-3 text-sm'>
      {summarizeConfig(config).map(line => (
        <div key={line.label} className='grid gap-0.5 sm:grid-cols-[14rem_1fr] sm:gap-3'>
          <dt className='text-xs font-medium text-muted-foreground'>{line.label}</dt>
          <dd className='text-foreground'>{line.value}</dd>
        </div>
      ))}
    </dl>
  );
}

interface GuardrailVersionsProps {
  versions: GuardrailVersion[];
  activeVersion: string;
  /** False until the first draft is saved. */
  exists: boolean;
  /** Edits on screen that are not saved yet. */
  dirty: boolean;
  /** The saved draft differs from the version in use. */
  hasChanges: boolean;
  canEdit: boolean;
  busy: boolean;
  onSaveDraft: () => void;
  onPublish: (comment: string) => void;
  onUse: (version: string) => void;
  onDelete: (version: string) => void;
  loadVersion: (version: string) => Promise<GuardrailConfig>;
}

export function GuardrailVersions({
  versions,
  activeVersion,
  exists,
  dirty,
  hasChanges,
  canEdit,
  busy,
  onSaveDraft,
  onPublish,
  onUse,
  onDelete,
  loadVersion,
}: GuardrailVersionsProps) {
  const [comment, setComment] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [contents, setContents] = useState<Record<string, GuardrailConfig>>({});
  const [loadError, setLoadError] = useState<string | null>(null);

  const status = dirty
    ? 'Tienes cambios sin guardar.'
    : !exists
      ? 'Todavía no hay un borrador guardado.'
      : hasChanges
        ? 'Borrador guardado, sin publicar.'
        : 'El borrador es igual a la versión en uso.';

  const toggle = async (version: string) => {
    setLoadError(null);
    if (open === version) {
      setOpen(null);
      return;
    }
    setOpen(version);
    if (contents[version]) return;
    try {
      const config = await loadVersion(version);
      setContents(current => ({ ...current, [version]: config }));
    } catch (err) {
      setOpen(null);
      setLoadError(err instanceof Error ? err.message : 'No se pudo cargar la versión.');
    }
  };

  return (
    <GuardrailCard
      title='Versiones'
      description='El borrador se prueba sin afectar a los clientes. Al publicarlo, se crea una versión y el agente empieza a usarla.'
      className='lg:col-span-2'
    >
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <p className='text-sm text-muted-foreground'>{status}</p>
        {canEdit && (
          <div className='flex flex-wrap items-center gap-2'>
            <Button variant='outline' disabled={!dirty || busy} onClick={onSaveDraft}>
              <Save className='mr-2 h-4 w-4' />
              Guardar borrador
            </Button>
            <Input
              aria-label='Comentario de la versión'
              placeholder='Comentario (opcional)'
              className='w-56'
              value={comment}
              maxLength={200}
              disabled={busy}
              onChange={event => setComment(event.target.value)}
            />
            <Button
              disabled={dirty || !exists || !hasChanges || busy}
              onClick={() => {
                onPublish(comment.trim());
                setComment('');
              }}
            >
              <Upload className='mr-2 h-4 w-4' />
              Publicar versión
            </Button>
          </div>
        )}
      </div>

      {loadError && <p className='text-sm text-destructive'>{loadError}</p>}

      {versions.length === 0 ? (
        <p className='text-sm text-muted-foreground'>Aún no hay versiones publicadas.</p>
      ) : (
        <ul className='grid divide-y divide-border'>
          {versions.map(item => (
            <li key={item.version} className='grid gap-3 py-3 first:pt-0 last:pb-0'>
              <div className='flex flex-wrap items-center justify-between gap-3'>
                <div className='flex min-w-0 flex-wrap items-center gap-2'>
                  <span className='text-sm font-semibold text-foreground'>v{item.version}</span>
                  {item.version === activeVersion && <Badge variant='secondary'>En uso</Badge>}
                  <span className='text-xs text-muted-foreground'>
                    {formatDate(item.createdAt)}
                  </span>
                  {item.comment && (
                    <span className='truncate text-xs text-muted-foreground'>· {item.comment}</span>
                  )}
                </div>
                <div className='flex items-center gap-2'>
                  <Button variant='ghost' size='sm' onClick={() => void toggle(item.version)}>
                    {open === item.version ? (
                      <EyeOff className='mr-2 h-4 w-4' />
                    ) : (
                      <Eye className='mr-2 h-4 w-4' />
                    )}
                    {open === item.version ? 'Ocultar contenido' : 'Ver contenido'}
                  </Button>
                  {canEdit && item.version !== activeVersion && (
                    <Button
                      variant='outline'
                      size='sm'
                      disabled={busy}
                      onClick={() => onUse(item.version)}
                    >
                      <RotateCcw className='mr-2 h-4 w-4' />
                      Usar esta versión
                    </Button>
                  )}
                  {canEdit && (
                    <Button
                      variant='ghost'
                      size='icon'
                      aria-label={`Eliminar la versión ${item.version}`}
                      title='Eliminar versión'
                      disabled={busy}
                      onClick={() => onDelete(item.version)}
                    >
                      <Trash2 className='h-4 w-4 text-destructive' />
                    </Button>
                  )}
                </div>
              </div>
              {open === item.version && <VersionContent config={contents[item.version] ?? null} />}
            </li>
          ))}
        </ul>
      )}
    </GuardrailCard>
  );
}
