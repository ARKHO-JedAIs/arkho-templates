import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useCan } from '@/lib/access/permissions';
import {
  deleteGuardrail,
  deleteGuardrailVersion,
  fetchGuardrailVersion,
  fetchGuardrails,
  publishGuardrail,
  rollbackGuardrail,
  saveGuardrailDraft,
  saveProtectionSettings,
  testGuardrail,
  type GuardrailConfig,
  type GuardrailOverview,
  type ProtectionMode,
  type PromptProtection,
} from '../guardrailsService';
import { AwsGuardrailCards } from './AwsGuardrailCards';
import { DeleteVersionDialog } from './DeleteVersionDialog';
import { CARD_CLASS } from './GuardrailParts';
import { GuardrailVersions } from './GuardrailVersions';
import { PromptProtectionCards } from './PromptProtectionCards';

interface ModeOption {
  id: ProtectionMode;
  label: string;
  hint: string;
}

const PROMPT_MODE: ModeOption = {
  id: 'prompt',
  label: 'Por prompt',
  hint: 'Las reglas propias del agente: filtros comunes y palabras bloqueadas que se revisan antes de llamar al modelo. No tiene costo extra.',
};

const AWS_MODE: ModeOption = {
  id: 'aws',
  label: 'Guardrails AWS',
  hint: 'Un servicio administrado que revisa lo que llega y lo que responde el agente, con filtros de contenido, temas, palabras y datos sensibles. Tiene un costo por cada mensaje revisado.',
};

const MODES: ModeOption[] = [PROMPT_MODE, AWS_MODE];
const modeOf = (id: ProtectionMode): ModeOption => (id === 'aws' ? AWS_MODE : PROMPT_MODE);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * How the agent is protected. Two separate types, each with its own settings: the
 * agent's own rules ("Por prompt") and a managed guardrail ("Guardrails AWS"). The
 * selector chooses which one is on screen; "Usar este tipo" is what changes the one
 * the agent uses, so a guardrail can be prepared and tested before it goes live.
 */
export function GuardrailsPanel() {
  const canEdit = useCan('agent.guardrails');
  const [overview, setOverview] = useState<GuardrailOverview | null>(null);
  const [view, setView] = useState<ProtectionMode>('prompt');
  const [draft, setDraft] = useState<GuardrailConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removingVersion, setRemovingVersion] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await fetchGuardrails();
      setOverview(data);
      setDraft(data.draft);
      setView(data.settings.mode);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la protección.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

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
  if (!overview || !draft) {
    return (
      <div role='status' aria-label='Cargando protección' className='grid gap-4 lg:grid-cols-2'>
        <Skeleton className='h-32 w-full rounded-xl' />
        <Skeleton className='h-24 w-full rounded-xl' />
      </div>
    );
  }

  const { settings } = overview;
  const dirty = !same(draft, overview.draft);
  const activeVersion = settings.aws.activeVersion;
  const viewing = modeOf(view);

  /** Runs a change, shows its message and keeps the draft the person is editing unless told otherwise. */
  const run = async (
    action: () => Promise<GuardrailOverview>,
    success: string,
    resetDraft = false
  ) => {
    setBusy(true);
    try {
      const next = await action();
      setOverview(next);
      if (resetDraft) setDraft(next.draft);
      toast.success(success);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo completar la acción.');
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const savePrompt = (next: PromptProtection) =>
    run(
      () => saveProtectionSettings({ prompt: next }),
      'Protección guardada. Se aplica en menos de un minuto.'
    );

  const switchType = (mode: ProtectionMode) =>
    run(
      () => saveProtectionSettings({ mode }),
      `El agente ahora usa «${modeOf(mode).label}». Se aplica en menos de un minuto.`
    ).catch(() => undefined);

  const saveDraft = () =>
    run(() => saveGuardrailDraft(draft), 'Borrador guardado.', true).catch(() => undefined);

  const publish = (comment: string) =>
    run(
      () => publishGuardrail(comment),
      settings.mode === 'aws'
        ? 'Versión publicada. El agente la usa en menos de un minuto.'
        : 'Versión publicada. Para que el agente la use, elige «Usar este tipo».'
    ).catch(() => undefined);

  const switchVersion = (version: string) =>
    run(() => rollbackGuardrail(version), `El agente usa la versión ${version}.`).catch(
      () => undefined
    );

  const removeGuardrail = async () => {
    try {
      await run(() => deleteGuardrail(), 'Guardrail eliminado. El agente usa «Por prompt».', true);
      setView('prompt');
      setDeleting(false);
    } catch {
      setDeleting(false);
    }
  };

  const removeVersion = async (replaceWith?: string) => {
    const version = removingVersion;
    if (!version) return;
    try {
      await run(
        () => deleteGuardrailVersion(version, replaceWith),
        `Versión ${version} eliminada.`
      );
    } catch {
      // run already showed the reason
    } finally {
      setRemovingVersion(null);
    }
  };

  const canUseAws = activeVersion !== '';

  return (
    <div className='grid gap-5'>
      <section className={CARD_CLASS}>
        <div>
          <h2 className='text-base font-semibold text-foreground'>Tipo de protección</h2>
          <p className='text-xs text-muted-foreground'>
            Elige cómo se protege al agente. Cada tipo se configura por separado.
          </p>
        </div>
        <div className='grid max-w-sm gap-1.5'>
          <Label htmlFor='protection-type'>Tipo</Label>
          <Select
            id='protection-type'
            value={view}
            onChange={event => setView(event.target.value as ProtectionMode)}
          >
            {MODES.map(mode => (
              <option key={mode.id} value={mode.id}>
                {mode.label}
              </option>
            ))}
          </Select>
        </div>
        <p className='text-sm text-muted-foreground'>{viewing.hint}</p>
        {view !== settings.mode && (
          <div className='flex flex-wrap items-center gap-3 rounded-lg bg-muted p-3'>
            <p className='text-sm text-foreground'>
              El agente usa ahora «{modeOf(settings.mode).label}».
            </p>
            {canEdit && (
              <Button
                size='sm'
                disabled={busy || (view === 'aws' && !canUseAws)}
                onClick={() => void switchType(view)}
              >
                Usar este tipo
              </Button>
            )}
            {view === 'aws' && !canUseAws && (
              <p className='text-xs text-muted-foreground'>Publica una versión primero.</p>
            )}
          </div>
        )}
      </section>

      {view === 'prompt' ? (
        <PromptProtectionCards
          key={JSON.stringify(settings.prompt)}
          value={settings.prompt}
          canEdit={canEdit}
          onSave={savePrompt}
        />
      ) : (
        <div className='grid gap-5 lg:grid-cols-2'>
          <div className='lg:col-span-2'>
            <AwsGuardrailCards
              config={draft}
              canEdit={canEdit}
              canTest={overview.exists && !dirty}
              onChange={setDraft}
              onTest={(text, source) => testGuardrail(text, source)}
            />
          </div>
          <GuardrailVersions
            versions={overview.versions}
            activeVersion={activeVersion}
            exists={overview.exists}
            dirty={dirty}
            hasChanges={overview.hasChanges}
            canEdit={canEdit}
            busy={busy}
            onSaveDraft={() => void saveDraft()}
            onPublish={comment => void publish(comment)}
            onUse={version => void switchVersion(version)}
            onDelete={setRemovingVersion}
            loadVersion={fetchGuardrailVersion}
          />
          {canEdit && overview.exists && (
            <section className={`${CARD_CLASS} lg:col-span-2`}>
              <div>
                <h2 className='text-base font-semibold text-foreground'>
                  Eliminar guardrail de AWS
                </h2>
                <p className='text-xs text-muted-foreground'>
                  Borra el guardrail y todas sus versiones en AWS. Si el agente lo usa, vuelve a
                  «Por prompt». No se puede deshacer; podrás crear uno nuevo cuando quieras.
                </p>
              </div>
              <div>
                <Button variant='destructive' disabled={busy} onClick={() => setDeleting(true)}>
                  Eliminar guardrail
                </Button>
              </div>
            </section>
          )}
        </div>
      )}
      <DeleteVersionDialog
        key={removingVersion ?? 'closed'}
        version={removingVersion}
        versions={overview.versions}
        activeVersion={activeVersion}
        busy={busy}
        onCancel={() => setRemovingVersion(null)}
        onConfirm={replaceWith => void removeVersion(replaceWith)}
        onDeleteGuardrail={() => {
          setRemovingVersion(null);
          void removeGuardrail();
        }}
      />
      <AlertDialog open={deleting} onOpenChange={open => !open && setDeleting(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar el guardrail de AWS?</AlertDialogTitle>
            <AlertDialogDescription>
              Se borran el guardrail y todas sus versiones. El agente pasa a usar «Por prompt» en
              menos de un minuto. No se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => void removeGuardrail()} disabled={busy}>
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
