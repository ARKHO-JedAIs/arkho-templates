import { useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { LIMITS } from '../guardrailsService';

export const CARD_CLASS = 'grid content-start gap-4 rounded-xl border border-border bg-card p-5';

interface GuardrailCardProps {
  title: string;
  description?: string;
  className?: string;
  children: ReactNode;
}

export function GuardrailCard({ title, description, className, children }: GuardrailCardProps) {
  return (
    <section className={cn(CARD_CLASS, className)}>
      <div>
        <h2 className='text-base font-semibold text-foreground'>{title}</h2>
        {description && <p className='text-xs text-muted-foreground'>{description}</p>}
      </div>
      {children}
    </section>
  );
}

interface ToggleRowProps {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

export function ToggleRow({ id, label, hint, checked, disabled, onChange }: ToggleRowProps) {
  return (
    <div className='flex items-start justify-between gap-4'>
      <div className='min-w-0'>
        <label htmlFor={id} className='text-sm font-medium text-foreground'>
          {label}
        </label>
        {hint && <p className='text-xs text-muted-foreground'>{hint}</p>}
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

interface WordsEditorProps {
  words: string[];
  disabled?: boolean;
  label: string;
  onChange: (words: string[]) => void;
}

/** A list of words or short phrases: type one, press Enter or "Agregar", remove with the cross. */
export function WordsEditor({ words, disabled, label, onChange }: WordsEditorProps) {
  const [draft, setDraft] = useState('');
  const word = draft.trim().replace(/\s+/g, ' ');
  const duplicate = words.some(item => item.toLowerCase() === word.toLowerCase());
  const full = words.length >= LIMITS.maxWords;

  const add = () => {
    if (!word || duplicate || full) return;
    onChange([...words, word]);
    setDraft('');
  };

  return (
    <div className='grid gap-2'>
      <div
        className={cn(
          'flex min-h-20 items-start rounded-md border border-input bg-background p-2 text-sm',
          'focus-within:ring-2 focus-within:ring-ring',
          (disabled || full) && 'opacity-70'
        )}
      >
        <input
          aria-label={label}
          placeholder={words.length === 0 ? `${label} y pulsa Enter` : label}
          value={draft}
          maxLength={LIMITS.maxWordLength}
          disabled={disabled || full}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
          className='w-full bg-transparent py-1 outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed'
        />
      </div>
      {words.length > 0 && (
        <ul className='flex flex-wrap gap-2'>
          {words.map(item => (
            <li
              key={item}
              className='flex items-center gap-1 rounded-full bg-muted px-3 py-1 text-xs text-foreground'
            >
              {item}
              <button
                type='button'
                aria-label={`Quitar ${item}`}
                disabled={disabled}
                onClick={() => onChange(words.filter(other => other !== item))}
                className='rounded-full text-muted-foreground hover:text-foreground disabled:opacity-50'
              >
                <X className='h-3 w-3' />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <p className='text-xs text-muted-foreground'>
          {duplicate
            ? 'Esa palabra ya está en la lista.'
            : full
              ? `Llegaste al máximo de ${LIMITS.maxWords} palabras.`
              : 'Enter agrega la palabra o frase.'}
        </p>
        <p className='text-xs text-muted-foreground'>
          {words.length} / {LIMITS.maxWords} palabras
        </p>
        <Button
          type='button'
          variant='outline'
          size='sm'
          disabled={disabled || full || !word || duplicate}
          onClick={add}
        >
          Agregar
        </Button>
      </div>
    </div>
  );
}
