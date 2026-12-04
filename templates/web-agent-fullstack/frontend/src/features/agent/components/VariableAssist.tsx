import { useEffect, useRef } from 'react';
import { Braces, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { LIMITS, MAX_PARAMETERS, isParameterName, variableToken } from '../types';

/** `{` or two braces plus the name typed so far, right before the caret. */
export const OPEN_VARIABLE = /\{\{?([A-Za-z0-9_]*)$/;
/** A variable with its two closing braces just closed, right before the caret. */
export const CLOSED_VARIABLE = /\{\{\s*([A-Za-z][A-Za-z0-9_]{0,99})\s*\}\}$/;
const MAX_SUGGESTIONS = 8;

export type VariableOption = { kind: 'existing'; name: string } | { kind: 'new'; name: string };

/** The parameters that match what was typed, then "create" when that name is new and valid. */
export function suggestionOptions(
  names: string[],
  typed: string,
  catalogFull: boolean
): VariableOption[] {
  const query = typed.toLowerCase();
  const found: VariableOption[] = names
    .filter(name => name.toLowerCase().includes(query))
    .sort(
      (a, b) =>
        Number(!a.toLowerCase().startsWith(query)) - Number(!b.toLowerCase().startsWith(query))
    )
    .slice(0, MAX_SUGGESTIONS)
    .map(name => ({ kind: 'existing', name }));
  const exact = names.some(name => name.toLowerCase() === query);
  if (typed && isParameterName(typed) && !exact && !catalogFull) {
    found.push({ kind: 'new', name: typed });
  }
  return found;
}

interface VariableSuggestionsProps {
  id: string;
  options: VariableOption[];
  active: number;
  parameters: Record<string, string>;
  catalogFull: boolean;
  anchor: { top: number; left: number };
  onChoose: (option: VariableOption) => void;
  onHover: (index: number) => void;
}

/** The list that opens under the caret when a `{` is typed, in either view of the instructions. */
export function VariableSuggestions({
  id,
  options,
  active,
  parameters,
  catalogFull,
  anchor,
  onChoose,
  onHover,
}: VariableSuggestionsProps) {
  return (
    <div
      id={id}
      role='listbox'
      aria-label='Parámetros'
      className='absolute z-20 w-72 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg'
      style={{ top: anchor.top + 4, left: anchor.left }}
    >
      <p className='border-b border-border px-3 py-2 text-xs text-muted-foreground'>
        {options.length > 0
          ? 'Parámetros · ↑↓ para elegir, Enter para insertar'
          : catalogFull
            ? `Ya hay ${MAX_PARAMETERS} parámetros, el máximo.`
            : 'Escribe el nombre del parámetro (letras, números y _).'}
      </p>
      {options.map((option, index) => (
        <button
          key={`${option.kind}-${option.name}`}
          type='button'
          role='option'
          aria-selected={index === active}
          // mousedown, not click: the editor must not lose the caret first.
          onMouseDown={event => {
            event.preventDefault();
            onChoose(option);
          }}
          onMouseEnter={() => onHover(index)}
          className={cn(
            'flex w-full items-center gap-2 px-3 py-2 text-left text-sm',
            index === active && 'bg-accent text-accent-foreground'
          )}
        >
          {option.kind === 'new' ? (
            <>
              <Plus className='h-3.5 w-3.5 shrink-0 text-primary' aria-hidden />
              <span>
                Crear <code className='font-mono'>{variableToken(option.name)}</code>
              </span>
            </>
          ) : (
            <>
              <Braces className='h-3.5 w-3.5 shrink-0 text-muted-foreground' aria-hidden />
              <code className='font-mono'>{option.name}</code>
              <span className='ml-auto truncate text-xs text-muted-foreground'>
                {parameters[option.name]?.trim() || 'sin valor'}
              </span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}

interface VariableValueDialogProps {
  name: string;
  value: string;
  anchor: { top: number; left: number };
  onValueChange: (value: string) => void;
  onAccept: () => void;
  /** Omitir: the variable stays in the text; its value is given later in Parámetros. */
  onOmit: () => void;
  /** Cancelar: undo writing the variable. */
  onCancel: () => void;
}

/** The small box that asks for the value of a variable that has none yet. */
export function VariableValueDialog({
  name,
  value,
  anchor,
  onValueChange,
  onAccept,
  onOmit,
  onCancel,
}: VariableValueDialogProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  return (
    <div
      role='dialog'
      aria-label={`Valor de ${name}`}
      className='absolute z-20 flex w-72 flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg'
      style={{ top: anchor.top + 4, left: anchor.left }}
    >
      <p className='text-sm font-medium'>
        Valor de <code className='font-mono'>{variableToken(name)}</code>
      </p>
      <Input
        ref={input}
        value={value}
        maxLength={LIMITS.parameter}
        placeholder='Por ejemplo: 15'
        onChange={event => onValueChange(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            onAccept();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            onOmit();
          }
        }}
      />
      <p className='text-xs text-muted-foreground'>
        El agente lo reemplaza por este valor. Omitir lo deja para completarlo en Parámetros.
      </p>
      <div className='flex justify-end gap-1.5'>
        <Button type='button' variant='ghost' size='sm' onClick={onCancel}>
          Cancelar
        </Button>
        <Button type='button' variant='outline' size='sm' onClick={onOmit}>
          Omitir
        </Button>
        <Button type='button' size='sm' onClick={onAccept} disabled={!value.trim()}>
          Aceptar
        </Button>
      </div>
    </div>
  );
}
