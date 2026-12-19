import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
} from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  AlertTriangle,
  BookOpen,
  Braces,
  Brain,
  Cpu,
  ExternalLink,
  History,
  MessageSquareText,
  ScrollText,
  ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  AgentConfigAuthError,
  discardDraft,
  fetchAgentConfig,
  publishDraft,
  saveDraft,
} from './agentConfigService';
import { GuardrailsPanel } from './components/GuardrailsPanel';
import { ModelPanel } from './components/ModelPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { ParametersPanel } from './components/ParametersPanel';
import { VersionHistory } from './components/VersionHistory';
import { formatDate } from './format';
import { AgentChecklist, agentRules } from './components/AgentChecklist';
import { InstructionsField } from './components/InstructionsField';
import {
  LIMITS,
  cleanParameters,
  variableToken,
  sameValue,
  type AgentConfig,
  type AgentConfigState,
} from './types';

type Tab =
  | 'instructions'
  | 'messages'
  | 'parameters'
  | 'model'
  | 'settings'
  | 'guardrails'
  | 'knowledge'
  | 'history';

// The Conocimiento tab belongs to the optional knowledge base: a project generated without it has no
// KnowledgePanel file, so it is found with a glob (never imported) and loaded only when it is opened.
const knowledgeModules = import.meta.glob('./components/KnowledgePanel.tsx');
const loadKnowledgePanel = knowledgeModules['./components/KnowledgePanel.tsx'] as
  (() => Promise<{ KnowledgePanel: ComponentType }>) | undefined;
const KnowledgePanel = loadKnowledgePanel
  ? lazy(() => loadKnowledgePanel().then(module => ({ default: module.KnowledgePanel })))
  : null;
// Same value as the backend's RAG_PROVIDER: s3vectors or pgvector turns the tab on.
const knowledgeEnabled = () =>
  KnowledgePanel !== null &&
  ['s3vectors', 'pgvector'].includes(import.meta.env.VITE_RAG_PROVIDER ?? '');

const TABS: { id: Tab; label: string; icon: typeof ScrollText }[] = [
  { id: 'instructions', label: 'Instrucciones', icon: ScrollText },
  { id: 'messages', label: 'Mensajes', icon: MessageSquareText },
  { id: 'parameters', label: 'Parámetros', icon: Braces },
  { id: 'model', label: 'Modelo', icon: Cpu },
  { id: 'settings', label: 'Memoria y límites', icon: Brain },
  { id: 'guardrails', label: 'Guardrails', icon: ShieldCheck },
  { id: 'knowledge', label: 'Conocimiento', icon: BookOpen },
  { id: 'history', label: 'Historial', icon: History },
];

/** An empty parameter is dropped on save, so it does not count as a change. */
const sameConfig = (a: AgentConfig, b: AgentConfig) =>
  sameValue(
    { ...a, parameters: cleanParameters(a.parameters) },
    { ...b, parameters: cleanParameters(b.parameters) }
  );

/** The prompt in the Bedrock console (Prompt management). */
const consoleUrl = (arn: string) => {
  const region = arn.split(':')[3] || 'us-east-1';
  return `https://${region}.console.aws.amazon.com/bedrock/home?region=${region}#/prompt-management`;
};

/**
 * The prompt manager: what the agent knows about the business and how
 * it answers. Changes go to a draft that the agent does not see; publishing
 * makes it live within a minute, and every version stays in the history.
 */
export function AgentConfigPage() {
  const navigate = useNavigate();
  const [state, setState] = useState<AgentConfigState | null>(null);
  const [form, setForm] = useState<AgentConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('instructions');
  const [busy, setBusy] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [comment, setComment] = useState('');

  const handleError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof AgentConfigAuthError) {
        toast.error(err.message);
        navigate({ to: '/login' });
        return;
      }
      toast.error(err instanceof Error ? err.message : fallback);
    },
    [navigate]
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await fetchAgentConfig();
      setState(data);
      setForm(data.draft?.config ?? data.published.config);
    } catch (err) {
      if (err instanceof AgentConfigAuthError) handleError(err, '');
      else setError(err instanceof Error ? err.message : 'No se pudo cargar la configuración.');
    }
  }, [handleError]);

  useEffect(() => {
    void load();
  }, [load]);

  const saved = state ? (state.draft?.config ?? state.published.config) : null;
  const dirty = Boolean(form && saved && !sameConfig(form, saved));
  const hasDraft = Boolean(state?.draft);
  const differsFromPublished = Boolean(form && state && !sameConfig(form, state.published.config));

  const rules = useMemo(() => (form ? agentRules(form) : []), [form]);
  const problems = useMemo(() => rules.filter(rule => !rule.ok).map(rule => rule.problem), [rules]);

  const update = <K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) =>
    setForm(current => (current ? { ...current, [key]: value } : current));

  const handleSave = async (): Promise<number | null> => {
    if (!form || !state) return null;
    setBusy(true);
    try {
      const draft = await saveDraft(form, state.draft?.revision);
      setState({ ...state, draft });
      toast.success('Borrador guardado. El agente sigue usando la versión publicada.');
      return draft.revision;
    } catch (err) {
      handleError(err, 'No se pudo guardar el borrador');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleDiscard = async () => {
    setBusy(true);
    try {
      await discardDraft();
      toast.success('Borrador descartado');
      await load();
    } catch (err) {
      handleError(err, 'No se pudo descartar el borrador');
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    if (!state) return;
    // Unsaved edits are saved first, so what gets published is what is on screen.
    const revision = dirty || !state.draft ? await handleSave() : state.draft.revision;
    if (revision === null) return;
    setBusy(true);
    try {
      const version = await publishDraft(comment.trim(), revision);
      toast.success(`Publicada la ${version.version}. El agente la usa en menos de un minuto.`);
      setPublishOpen(false);
      setComment('');
      await load();
    } catch (err) {
      handleError(err, 'No se pudo publicar');
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <div className='flex flex-col items-start gap-3 py-4'>
        <p className='text-sm text-destructive'>{error}</p>
        <Button variant='outline' onClick={() => void load()}>
          Reintentar
        </Button>
      </div>
    );
  }

  if (!state || !form) {
    return (
      <div className='flex flex-col gap-4' role='status' aria-label='Cargando agente'>
        <Skeleton className='h-8 w-48' />
        <Skeleton className='h-4 w-80' />
        <Skeleton className='h-72 rounded-xl' />
      </div>
    );
  }

  const { published, draft, consoleDraft, bedrockPrompt } = state;
  const consoleDiffers = Boolean(
    consoleDraft &&
    (consoleDraft.instructions !== form.instructions || !sameValue(consoleDraft.model, form.model))
  );

  return (
    <div className='flex flex-col gap-4 pb-8'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-2xl font-bold text-foreground leading-tight'>Agente IA</h1>
          <p className='text-muted-foreground text-sm mt-1'>
            Lo que el agente sabe del negocio y cómo responde. Los cambios quedan en un borrador
            hasta que los publicas.
          </p>
        </div>
        <div className='flex flex-wrap items-center gap-2'>
          {hasDraft && (
            <Button variant='ghost' onClick={() => void handleDiscard()} disabled={busy}>
              Descartar borrador
            </Button>
          )}
          <Button
            variant='outline'
            onClick={() => void handleSave()}
            disabled={busy || !dirty || problems.length > 0}
          >
            Guardar borrador
          </Button>
          <Button
            onClick={() => setPublishOpen(true)}
            disabled={busy || problems.length > 0 || (!differsFromPublished && !dirty)}
          >
            Publicar
          </Button>
        </div>
      </div>

      <div className='flex flex-wrap items-center gap-2 text-sm'>
        <Badge variant='outline' className='border-transparent bg-primary text-primary-foreground'>
          En uso: {published.version}
        </Badge>
        <span className='text-muted-foreground'>
          {published.publishedAt
            ? `Publicada por ${published.publishedBy || '—'} el ${formatDate(published.publishedAt)}`
            : 'Configuración del despliegue (aún no se publica desde la web)'}
        </span>
        {draft && (
          <Badge variant='outline' className='border-warning/25 bg-warning/10 text-warning'>
            Borrador sin publicar · {draft.updatedBy || '—'} · {formatDate(draft.updatedAt)}
          </Badge>
        )}
        {dirty && <span className='text-xs text-warning'>Cambios sin guardar</span>}
        {bedrockPrompt && (
          <a
            href={consoleUrl(bedrockPrompt.arn)}
            target='_blank'
            rel='noreferrer'
            className='ml-auto flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground'
            title={`Prompt ${bedrockPrompt.name} (${bedrockPrompt.id})`}
          >
            Bedrock Prompt Management: {bedrockPrompt.name}
            <ExternalLink className='h-3 w-3' />
          </a>
        )}
      </div>

      {consoleDiffers && consoleDraft && (
        <div className='flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm'>
          <p>
            Alguien editó el borrador del prompt en la consola de AWS (instrucciones o modelo).
            Puedes traer esos cambios a esta pantalla y revisarlos antes de publicar.
          </p>
          <Button
            variant='outline'
            size='sm'
            onClick={() =>
              setForm(current =>
                current
                  ? {
                      ...current,
                      instructions: consoleDraft.instructions,
                      model: consoleDraft.model,
                    }
                  : current
              )
            }
          >
            Traer cambios de AWS
          </Button>
        </div>
      )}

      {!state.liveMatches && (
        <div className='flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-foreground'>
          <AlertTriangle className='mt-0.5 h-4 w-4 shrink-0 text-warning' />
          <p>
            La configuración que usa el agente no coincide con la última versión publicada aquí:
            probablemente un despliegue la cambió. Publica de nuevo para volver a esta.
          </p>
        </div>
      )}

      <div className='flex items-center justify-between gap-4 rounded-xl border border-border bg-card p-4'>
        <div>
          <p className='text-sm font-medium text-foreground'>Agente activo en el chat</p>
          <p className='text-xs text-muted-foreground'>
            Encendido: el agente de IA contesta cada mensaje que se escribe en el chat. Apagado: el
            chat avisa que el agente está desactivado y no envía los mensajes. El cambio se aplica
            al publicar.
          </p>
        </div>
        <Switch checked={form.enabled} onCheckedChange={checked => update('enabled', checked)} />
      </div>

      <div className='flex gap-1 border-b border-border'>
        {TABS.filter(item => item.id !== 'knowledge' || knowledgeEnabled()).map(item => (
          <button
            key={item.id}
            type='button'
            onClick={() => setTab(item.id)}
            className={cn(
              'flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors -mb-px',
              tab === item.id
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            <item.icon className='h-4 w-4' />
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'instructions' && (
        <div className='grid gap-4 lg:grid-cols-[1fr_320px]'>
          <div className='flex min-w-0 flex-col gap-4'>
            <div className='flex flex-col gap-1.5'>
              <Label htmlFor='agent-business'>Nombre del negocio</Label>
              <Input
                id='agent-business'
                value={form.businessName}
                maxLength={LIMITS.businessName}
                onChange={e => update('businessName', e.target.value)}
              />
            </div>
            <InstructionsField
              value={form.instructions}
              onChange={instructions => update('instructions', instructions)}
              parameters={form.parameters}
              onParametersChange={parameters => update('parameters', parameters)}
              onManageParameters={() => setTab('parameters')}
            />
          </div>
          <aside className='flex h-fit flex-col gap-4 lg:sticky lg:top-20'>
            <section className='flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 text-sm'>
              <h2 className='font-semibold text-foreground'>Cómo escribirlas</h2>
              <ol className='flex list-decimal flex-col gap-2 pl-4 text-muted-foreground'>
                <li>
                  <span className='text-foreground'>Quién es y con quién habla:</span> rol y
                  público.
                </li>
                <li>
                  <span className='text-foreground'>Qué significan los datos:</span> estados,
                  plazos, términos del negocio.
                </li>
                <li>
                  <span className='text-foreground'>Cómo responder:</span> nivel de detalle, formato
                  de fechas, tono.
                </li>
                <li>
                  <span className='text-foreground'>Qué hacer en cada caso:</span> reglas «si pasa
                  X, haz Y».
                </li>
              </ol>
              <p className='text-muted-foreground'>
                No escribas datos que cambian (estados, posiciones): el agente los consulta en cada
                pregunta. Las reglas de seguridad son fijas y siempre se aplican.
              </p>
            </section>
            <AgentChecklist rules={rules} />
          </aside>
        </div>
      )}

      {tab === 'messages' && (
        <div className='grid gap-4 max-w-3xl'>
          {(
            [
              ['greeting', 'Saludo', 'Cuando alguien escribe por primera vez o saluda.'],
              ['refusal', 'Mensaje fuera de tema', 'Cuando preguntan algo que no es del negocio.'],
            ] as const
          ).map(([key, label, hint]) => (
            <div key={key} className='flex flex-col gap-1.5'>
              <Label htmlFor={`agent-${key}`}>{label}</Label>
              <p className='text-xs text-muted-foreground -mt-1'>{hint}</p>
              <Textarea
                id={`agent-${key}`}
                value={form[key]}
                maxLength={LIMITS.message}
                onChange={e => update(key, e.target.value)}
                className='min-h-[90px]'
              />
            </div>
          ))}
        </div>
      )}

      {tab === 'parameters' && (
        <div className='grid gap-4 lg:grid-cols-[1fr_320px]'>
          <ParametersPanel
            instructions={form.instructions}
            parameters={form.parameters}
            onChange={parameters => update('parameters', parameters)}
          />
          <aside className='flex h-fit flex-col gap-4 lg:sticky lg:top-20'>
            <section className='flex flex-col gap-2 rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground'>
              <h2 className='font-semibold text-foreground'>Cómo funcionan</h2>
              <p>
                Son datos del negocio que cambian de vez en cuando: plazos en minutos, horarios,
                nombres. El agente reemplaza cada{' '}
                <span className='instructions-variable'>{variableToken('nombre')}</span> de las
                instrucciones por su valor en cada respuesta.
              </p>
              <p>
                <span className='text-foreground'>Para usarlo:</span> en Instrucciones, pulsa{' '}
                <span className='text-foreground'>Parámetro</span> en la barra, o escribe{' '}
                <code className='rounded bg-muted px-1 text-foreground'>{'{'}</code> en la vista de
                texto con símbolos y elígelo.
              </p>
              <p>
                <span className='text-foreground'>En uso</span> necesitan valor para publicar.{' '}
                <span className='text-foreground'>Sin usar</span> quedan guardados para insertarlos
                cuando quieras; el agente no los ve.
              </p>
            </section>
            <AgentChecklist rules={rules} />
          </aside>
        </div>
      )}

      {tab === 'model' && (
        <ModelPanel model={form.model} onChange={model => update('model', model)} />
      )}

      {tab === 'settings' && <SettingsPanel />}

      {tab === 'guardrails' && <GuardrailsPanel />}

      {tab === 'knowledge' && KnowledgePanel && knowledgeEnabled() && (
        <Suspense fallback={<p className='text-sm text-muted-foreground'>Cargando…</p>}>
          <KnowledgePanel />
        </Suspense>
      )}

      {tab === 'history' && (
        <VersionHistory current={published.version} onRestored={load} onError={handleError} />
      )}

      {problems.length > 0 && (tab === 'messages' || tab === 'model') && (
        <ul className='list-disc pl-5 text-xs text-warning'>
          {problems.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}

      <Dialog open={publishOpen} onOpenChange={setPublishOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Publicar la configuración</DialogTitle>
          </DialogHeader>
          <div className='flex flex-col gap-2 py-2'>
            <p className='text-sm text-muted-foreground'>
              Se crea una versión nueva del prompt en Bedrock y el agente la usará en menos de un
              minuto. La versión actual ({published.version}) queda en el historial y puedes volver
              a ella.
            </p>
            {form.model.id !== published.config.model.id && (
              <p className='text-sm text-warning'>
                Cambia el modelo a {form.model.id}. Se comprueba que esté habilitado antes de
                publicar.
              </p>
            )}
            {form.enabled !== published.config.enabled && (
              <p className='text-sm text-warning'>
                {form.enabled ? 'Esto enciende el agente.' : 'Esto apaga el agente.'}
              </p>
            )}
            <Label htmlFor='agent-comment' className='mt-2'>
              Qué cambió (opcional)
            </Label>
            <Input
              id='agent-comment'
              value={comment}
              maxLength={300}
              onChange={e => setComment(e.target.value)}
              placeholder='Ej.: respuestas más breves y con ejemplos'
            />
          </div>
          <DialogFooter>
            <Button variant='outline' onClick={() => setPublishOpen(false)} disabled={busy}>
              Cancelar
            </Button>
            <Button onClick={() => void handlePublish()} disabled={busy}>
              Publicar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default AgentConfigPage;
