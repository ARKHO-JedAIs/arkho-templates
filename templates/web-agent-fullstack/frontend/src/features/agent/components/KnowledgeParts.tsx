import type { ReactNode } from 'react';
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
import { HelpTip } from '@/components/HelpTip';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { FRAGMENT_CLASS, FRAGMENT_LABEL } from '../knowledgeLabels';
import type { FragmentState } from '../knowledgeService';

export const errorText = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

export const failToast = (err: unknown, fallback: string) => toast.error(errorText(err, fallback));

export function StateBadge({ state, count }: { state: FragmentState; count?: number }) {
  return (
    <Badge variant='outline' className={cn('font-normal', FRAGMENT_CLASS[state])}>
      {FRAGMENT_LABEL[state]}
      {count !== undefined ? `: ${count}` : ''}
    </Badge>
  );
}

/** A field label with its help icon beside it (not inside the label, so the field keeps its name). */
export function FieldLabel({
  htmlFor,
  help,
  children,
}: {
  htmlFor: string;
  help: string;
  children: string;
}) {
  return (
    <div className='flex items-center gap-1'>
      <Label htmlFor={htmlFor}>{children}</Label>
      <HelpTip content={help} label={`Ayuda: ${children.toLowerCase()}`} />
    </div>
  );
}

interface ConfirmProps {
  open: boolean;
  title: string;
  children: ReactNode;
  action: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function Confirm({ open, title, children, action, busy, onConfirm, onClose }: ConfirmProps) {
  return (
    <AlertDialog open={open} onOpenChange={next => !next && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div>{children}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancelar</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} disabled={busy}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
