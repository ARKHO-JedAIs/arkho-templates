import { useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { INVALID_CLASSES } from './invalid';

/**
 * Dates travel as `YYYY-MM-DD` strings, the same shape `<input type="date">` uses,
 * so no time zone ever shifts a day and the swap from a native input is direct.
 */
const pad = (n: number) => String(n).padStart(2, '0');
const toIso = (year: number, month: number, day: number) => `${year}-${pad(month + 1)}-${pad(day)}`;
const todayIso = () => {
  const now = new Date();
  return toIso(now.getFullYear(), now.getMonth(), now.getDate());
};
const parse = (iso: string): { year: number; month: number; day: number } | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]) - 1, day: Number(match[3]) };
};

const WEEKDAYS = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];

const monthTitle = (year: number, month: number) => {
  const text = new Intl.DateTimeFormat('es-CL', { month: 'long', year: 'numeric' }).format(
    new Date(year, month, 1)
  );
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const shortDate = (iso: string) => {
  const parts = parse(iso);
  if (!parts) return '';
  return new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short', year: 'numeric' })
    .format(new Date(parts.year, parts.month, parts.day))
    .replace(/\./g, '');
};

interface CalendarProps {
  value: string;
  onSelect: (iso: string) => void;
  /** Earliest and latest day that can be picked (`YYYY-MM-DD`). */
  min?: string;
  max?: string;
  /** Adds a "Borrar" action that selects nothing. */
  onClear?: () => void;
}

/** A month grid, Monday first, with the chosen day filled and today ringed. */
export function Calendar({ value, onSelect, min, max, onClear }: CalendarProps) {
  const today = todayIso();
  const anchor = parse(value) ?? parse(max && max < today ? max : today)!;
  const [view, setView] = useState({ year: anchor.year, month: anchor.month });

  const days = useMemo(() => {
    const offset = (new Date(view.year, view.month, 1).getDay() + 6) % 7;
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(view.year, view.month, 1 - offset + index);
      return {
        iso: toIso(date.getFullYear(), date.getMonth(), date.getDate()),
        day: date.getDate(),
        outside: date.getMonth() !== view.month,
      };
    });
  }, [view]);

  const move = (delta: number) =>
    setView(current => {
      const date = new Date(current.year, current.month + delta, 1);
      return { year: date.getFullYear(), month: date.getMonth() };
    });

  const outOfRange = (iso: string) => Boolean((min && iso < min) || (max && iso > max));

  return (
    <div className='flex w-full flex-col gap-3'>
      <div className='flex items-center justify-between'>
        <button
          type='button'
          onClick={() => move(-1)}
          aria-label='Mes anterior'
          className='rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
        >
          <ChevronLeft className='h-4 w-4' aria-hidden />
        </button>
        <span className='text-sm font-semibold text-foreground' aria-live='polite'>
          {monthTitle(view.year, view.month)}
        </span>
        <button
          type='button'
          onClick={() => move(1)}
          aria-label='Mes siguiente'
          className='rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
        >
          <ChevronRight className='h-4 w-4' aria-hidden />
        </button>
      </div>

      <div className='grid grid-cols-7 gap-y-1 text-center'>
        {WEEKDAYS.map(name => (
          <span key={name} className='pb-1 text-xs font-medium text-muted-foreground'>
            {name}
          </span>
        ))}
        {days.map(({ iso, day, outside }) => {
          const selected = iso === value;
          const disabled = outOfRange(iso);
          return (
            <button
              key={iso}
              type='button'
              disabled={disabled}
              aria-label={shortDate(iso)}
              aria-pressed={selected}
              onClick={() => onSelect(iso)}
              className={cn(
                'mx-auto flex h-8 w-8 items-center justify-center rounded-full text-sm transition-colors',
                'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                outside && 'text-muted-foreground/50',
                iso === today && !selected && 'font-semibold text-primary ring-1 ring-primary/40',
                selected && 'bg-primary font-semibold text-primary-foreground hover:bg-primary',
                disabled && 'pointer-events-none opacity-30'
              )}
            >
              {day}
            </button>
          );
        })}
      </div>

      <div className='flex items-center justify-between border-t border-border pt-2 text-sm'>
        {onClear ? (
          <button
            type='button'
            onClick={onClear}
            className='rounded-md px-2 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
          >
            Borrar
          </button>
        ) : (
          <span />
        )}
        <button
          type='button'
          disabled={outOfRange(today)}
          onClick={() => onSelect(today)}
          className='rounded-md px-2 py-1 font-medium text-primary transition-colors hover:bg-primary/10 disabled:pointer-events-none disabled:opacity-40'
        >
          Hoy
        </button>
      </div>
    </div>
  );
}

interface DatePickerProps {
  value: string;
  onChange: (iso: string) => void;
  min?: string;
  max?: string;
  id?: string;
  'aria-label'?: string;
  placeholder?: string;
  /** Lets the user empty the field (`onChange('')`). */
  clearable?: boolean;
  className?: string;
  /** Draws the red outline; pair it with a `FieldError`. */
  invalid?: boolean;
  'aria-describedby'?: string;
}

/** A date field that opens a styled calendar. Reusable wherever a native date input would go. */
export function DatePicker({
  value,
  onChange,
  min,
  max,
  id,
  'aria-label': ariaLabel,
  placeholder = 'Elegir fecha',
  clearable = false,
  className,
  invalid,
  'aria-describedby': describedBy,
}: DatePickerProps) {
  const [open, setOpen] = useState(false);

  const pick = (iso: string) => {
    onChange(iso);
    setOpen(false);
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          id={id}
          type='button'
          variant='outline'
          aria-label={ariaLabel}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={cn(
            'h-10 min-w-40 justify-between gap-3 px-3 font-normal',
            INVALID_CLASSES,
            className
          )}
        >
          <span className={cn(!value && 'text-muted-foreground')}>
            {value ? shortDate(value) : placeholder}
          </span>
          <CalendarDays className='h-4 w-4 text-muted-foreground' aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='start' className='w-72 p-3'>
        {/* Remounts on open so the grid starts on the chosen month. */}
        <Calendar
          key={`${open}-${value}`}
          value={value}
          min={min}
          max={max}
          onSelect={pick}
          onClear={clearable ? () => pick('') : undefined}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
