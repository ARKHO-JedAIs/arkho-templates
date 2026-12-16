import { useState } from 'react';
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
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import type { GuardrailVersion } from '../guardrailsService';

interface DeleteVersionDialogProps {
  /** The version to delete; the dialog is closed while it is null. */
  version: string | null;
  versions: GuardrailVersion[];
  activeVersion: string;
  busy: boolean;
  onCancel: () => void;
  /** `replaceWith` is the version to use instead, only when the one deleted is in use. */
  onConfirm: (replaceWith?: string) => void;
  /** The only version was chosen: the whole guardrail goes. */
  onDeleteGuardrail: () => void;
}

/**
 * Three cases: a version nobody uses (plain confirmation), the one in use (another has
 * to take its place first) and the only one (the whole guardrail is deleted).
 */
export function DeleteVersionDialog({
  version,
  versions,
  activeVersion,
  busy,
  onCancel,
  onConfirm,
  onDeleteGuardrail,
}: DeleteVersionDialogProps) {
  const others = versions.filter(item => item.version !== version);
  const [replacement, setReplacement] = useState(others[0]?.version ?? '');
  const only = version !== null && others.length === 0;
  const inUse = version !== null && version === activeVersion;

  return (
    <AlertDialog open={version !== null} onOpenChange={open => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {only ? '¿Eliminar el guardrail completo?' : `¿Eliminar la versión ${version}?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {only
              ? `La versión ${version} es la única: se borrará el guardrail completo y el agente volverá a «Por prompt». No se puede deshacer.`
              : inUse
                ? `La versión ${version} está en uso. Elige cuál usará el agente en su lugar; después se borra. No se puede deshacer.`
                : `Se borrará la versión ${version}. No se puede deshacer.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {inUse && !only && (
          <div className='grid gap-1.5'>
            <Label htmlFor='replacement-version'>Usar en su lugar</Label>
            <Select
              id='replacement-version'
              value={replacement}
              onChange={event => setReplacement(event.target.value)}
            >
              {others.map(item => (
                <option key={item.version} value={item.version}>
                  v{item.version}
                  {item.comment ? ` - ${item.comment}` : ''}
                </option>
              ))}
            </Select>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy || (inUse && !only && !replacement)}
            onClick={() =>
              only ? onDeleteGuardrail() : onConfirm(inUse ? replacement : undefined)
            }
          >
            {only ? 'Eliminar guardrail' : inUse ? 'Cambiar y eliminar' : 'Eliminar'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
