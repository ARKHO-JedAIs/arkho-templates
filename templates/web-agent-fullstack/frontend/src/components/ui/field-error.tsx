import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/** The id a field's `aria-describedby` should point at for its error message. */
export const errorIdFor = (fieldId: string) => `${fieldId}-error`;

interface FieldErrorProps {
  /** The id of the field this message belongs to. */
  fieldId: string;
  /** Nothing renders while there is no message. */
  children?: ReactNode;
  className?: string;
}

/**
 * The message under an invalid field. Pair it with `aria-invalid` and add
 * `errorIdFor(fieldId)` to the field's `aria-describedby` so screen readers read it.
 */
export function FieldError({ fieldId, children, className }: FieldErrorProps) {
  if (!children) return null;
  return (
    <p
      id={errorIdFor(fieldId)}
      role='alert'
      className={cn('text-xs font-medium text-destructive-strong', className)}
    >
      {children}
    </p>
  );
}

/** Joins ids for `aria-describedby`, skipping the empty ones. */
export const describedBy = (...ids: (string | false | null | undefined)[]) =>
  ids.filter(Boolean).join(' ') || undefined;
