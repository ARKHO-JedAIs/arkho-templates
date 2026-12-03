import type { FormEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useFocusFirstInvalid } from '@/lib/focusFirstInvalid';

interface FormDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  submitLabel: string;
  /** False only while busy: an invalid form stays submittable so its fields can be flagged. */
  canSubmit: boolean;
  onSubmit: () => void;
  children: ReactNode;
}

/** A form in a side drawer: header, the fields (scrolling if they are many) and the actions at the bottom. */
export function FormDrawer({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  canSubmit,
  onSubmit,
  children,
}: FormDrawerProps) {
  const { ref, request } = useFocusFirstInvalid<HTMLFormElement>();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    onSubmit();
    // After the render that marks the invalid fields.
    request();
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className='w-full gap-0 sm:max-w-md'>
        <form ref={ref} noValidate onSubmit={submit} className='flex h-full min-h-0 flex-col'>
          <SheetHeader className='border-b border-border pr-12'>
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription>{description}</SheetDescription>
          </SheetHeader>
          <div className='flex flex-1 flex-col gap-4 overflow-y-auto p-4'>{children}</div>
          <SheetFooter className='flex-row justify-end border-t border-border'>
            <Button type='button' variant='outline' onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button type='submit' disabled={!canSubmit}>
              {submitLabel}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
