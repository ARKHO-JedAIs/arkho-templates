import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, RotateCcw, Search } from 'lucide-react';
import type { SectionIcon } from '@/app/sections';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DEFAULT_MENU_ICON, MENU_ICONS, menuIcon } from '@/lib/access/menuIcons';
import { plain } from '@/lib/access/menuLayout';
import { INVALID_CLASSES } from '@/components/ui/invalid';
import { cn } from '@/lib/utils';

interface IconSelectProps {
  id?: string;
  value: string;
  onChange: (name: string) => void;
  invalid?: boolean;
  'aria-describedby'?: string;
  /** A small button that shows only the icon, for a row of a list. */
  compact?: boolean;
  /** What shows while no icon is chosen (`value` empty), as in a page that keeps its own. */
  fallback?: SectionIcon;
  /** Offers to go back to the original icon; only meaningful while one is chosen. */
  onClear?: () => void;
  'aria-label'?: string;
}

/** A select whose options are the icons themselves, with a search box over their names. */
export function IconSelect({
  id,
  value,
  onChange,
  invalid,
  'aria-describedby': describedBy,
  compact,
  fallback,
  onClear,
  'aria-label': ariaLabel,
}: IconSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const Current: SectionIcon = menuIcon(value) ?? fallback ?? menuIcon(DEFAULT_MENU_ICON)!;

  // Radix focuses the menu itself on open: move the cursor to the search box afterwards.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const options = useMemo(() => {
    const needle = plain(query);
    return Object.entries(MENU_ICONS).filter(
      ([name, { label }]) => !needle || plain(label).includes(needle) || name.includes(needle)
    );
  }, [query]);

  return (
    <DropdownMenu
      open={open}
      onOpenChange={next => {
        setOpen(next);
        if (next) setQuery('');
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          id={id}
          type='button'
          variant='outline'
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          aria-label={ariaLabel}
          title={compact ? 'Cambiar ícono' : undefined}
          className={cn(
            compact ? 'h-8 gap-1 px-2 font-normal' : 'h-11 w-full justify-between px-3 font-normal',
            INVALID_CLASSES
          )}
        >
          <span className='flex items-center gap-2.5'>
            <span className='flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary'>
              <Current className='h-4 w-4' aria-hidden />
            </span>
            {compact ? null : (MENU_ICONS[value]?.label ?? 'Carpeta')}
          </span>
          <ChevronDown
            className={cn('h-4 w-4 opacity-60 transition-transform', open && 'rotate-180')}
            aria-hidden
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align='start'
        className={cn('p-0', compact ? 'w-64' : 'w-[var(--radix-dropdown-menu-trigger-width)]')}
      >
        <div className='relative border-b border-border p-2'>
          <Search
            className='pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground'
            aria-hidden
          />
          <input
            ref={searchRef}
            value={query}
            onChange={event => setQuery(event.target.value)}
            // The menu would otherwise treat typed letters as a jump to an option.
            onKeyDown={event => {
              if (event.key !== 'ArrowDown' && event.key !== 'Escape') event.stopPropagation();
            }}
            placeholder='Buscar ícono'
            aria-label='Buscar ícono'
            className='h-9 w-full rounded-md border border-input bg-background pl-8 pr-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring'
          />
        </div>
        {onClear && value ? (
          <div className='border-b border-border p-1'>
            <DropdownMenuItem onSelect={onClear} className='gap-2.5 py-1.5'>
              <RotateCcw className='h-4 w-4 text-muted-foreground' aria-hidden />
              Usar el ícono original
            </DropdownMenuItem>
          </div>
        ) : null}
        <div className='max-h-60 overflow-y-auto p-1'>
          {options.length === 0 ? (
            <p className='px-3 py-6 text-center text-sm text-muted-foreground'>
              Ningún ícono coincide con “{query.trim()}”.
            </p>
          ) : (
            options.map(([name, { icon: Icon, label }]) => (
              <DropdownMenuItem
                key={name}
                onSelect={() => onChange(name)}
                className={cn('gap-2.5 py-1.5', value === name && 'bg-primary/10 text-primary')}
              >
                <span className='flex h-7 w-7 items-center justify-center rounded-md bg-muted text-foreground'>
                  <Icon className='h-4 w-4' aria-hidden />
                </span>
                <span className='flex-1'>{label}</span>
                {value === name ? <Check className='h-4 w-4' aria-hidden /> : null}
              </DropdownMenuItem>
            ))
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
