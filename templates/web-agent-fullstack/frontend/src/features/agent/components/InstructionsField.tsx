import { useReducer, useRef, useState, type ComponentType } from 'react';
import {
  Bold,
  Braces,
  Code,
  Eye,
  FileCode2,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Plus,
  Redo2,
  Undo2,
} from 'lucide-react';
import { HelpTip } from '@/components/HelpTip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { LIMITS, allParameterNames, variableToken } from '../types';
import type { Format } from '../markdownFormat';
import { InstructionsEditor, type MarkdownEditorHandle } from './InstructionsEditor';
import { RichInstructionsEditor, type RichEditorHandle } from './RichInstructionsEditor';

export type InstructionsView = 'rich' | 'markdown';

const VIEW_KEY = 'agent.instructionsView';

function storedView(): InstructionsView {
  try {
    return window.localStorage.getItem(VIEW_KEY) === 'markdown' ? 'markdown' : 'rich';
  } catch {
    return 'rich';
  }
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl';

const TOOLS: {
  format: Format;
  label: string;
  icon: ComponentType<{ className?: string }>;
  keys?: string;
}[] = [
  { format: 'bold', label: 'Negrita', icon: Bold, keys: `${MOD}+B` },
  { format: 'italic', label: 'Cursiva', icon: Italic, keys: `${MOD}+I` },
  { format: 'heading', label: 'Título', icon: Heading2 },
  { format: 'subheading', label: 'Subtítulo', icon: Heading3 },
  { format: 'bullets', label: 'Lista', icon: List },
  { format: 'numbers', label: 'Lista numerada', icon: ListOrdered },
  { format: 'code', label: 'Código', icon: Code, keys: `${MOD}+E` },
];

// The two views of the same instructions: as they read, or the plain text with
// its Markdown symbols (what the agent receives).
const VIEWS = [
  { id: 'rich', label: 'Ver con formato', icon: Eye },
  { id: 'markdown', label: 'Ver texto con símbolos (#, *)', icon: FileCode2 },
] as const;

const PARAMETERS_HELP = (
  <>
    Un parámetro es un dato que cambia de vez en cuando (plazos en minutos, horarios). Insértalo con
    el botón <strong>Parámetro</strong> o, en la vista de texto con símbolos, escribiendo{' '}
    <code>{'{'}</code> y eligiéndolo. Se ve como{' '}
    <span className='instructions-variable'>{variableToken('nombre')}</span> y el agente lo
    reemplaza por su valor de la pestaña Parámetros.
  </>
);

const INSTRUCTIONS_HELP = (
  <>
    Lo que el agente sabe y cómo responde. Usa títulos y listas para ordenarlo: el agente lee el
    formato. Escribe aquí las reglas; los datos que cambian (estados, posiciones) los consulta solo.
  </>
);

interface InstructionsFieldProps {
  value: string;
  onChange: (value: string) => void;
  parameters: Record<string, string>;
  onParametersChange: (parameters: Record<string, string>) => void;
  /** Opens the Parámetros tab, to create a parameter with its value. */
  onManageParameters: () => void;
}

function ToolButton({
  label,
  keys,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  keys?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type='button'
          aria-label={label}
          aria-pressed={active}
          disabled={disabled}
          // mousedown, not click: the editor must keep its selection.
          onMouseDown={event => {
            event.preventDefault();
            onClick();
          }}
          className={cn(
            'inline-flex h-8 w-8 items-center justify-center rounded-md text-foreground-secondary transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40',
            active && 'bg-primary-light text-foreground'
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side='bottom'>
        {label}
        {keys ? <span className='ml-2 text-foreground-secondary'>{keys}</span> : null}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * "Instrucciones del sistema": a rich view (formatted, like a word processor)
 * and a Markdown view of the same text, with one toolbar for both. The value
 * is always Markdown, which is what the agent reads.
 */
export function InstructionsField({
  value,
  onChange,
  parameters,
  onParametersChange,
  onManageParameters,
}: InstructionsFieldProps) {
  const [view, setView] = useState<InstructionsView>(storedView);
  const rich = useRef<RichEditorHandle>(null);
  const markdown = useRef<MarkdownEditorHandle>(null);
  const [, refreshToolbar] = useReducer((n: number) => n + 1, 0);
  const names = allParameterNames(value, parameters);
  const tooLong = value.length > LIMITS.instructions;

  const choose = (next: InstructionsView) => {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // The choice just is not remembered.
    }
  };

  const apply = (format: Format) =>
    view === 'rich' ? rich.current?.format(format) : markdown.current?.format(format);
  const insert = (text: string) =>
    view === 'rich' ? rich.current?.insertText(text) : markdown.current?.insertText(text);

  return (
    <TooltipProvider delayDuration={300}>
      <div className='flex flex-col gap-1.5'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='flex items-center gap-1.5'>
            <label htmlFor='agent-instructions' className='text-sm font-medium'>
              Instrucciones del sistema
            </label>
            <HelpTip content={INSTRUCTIONS_HELP} />
          </div>
          <div className='flex items-center gap-3'>
            <span className={cn('text-xs', tooLong ? 'text-destructive' : 'text-muted-foreground')}>
              {value.length.toLocaleString('es-CL')} / {LIMITS.instructions.toLocaleString('es-CL')}
            </span>
            <div
              role='group'
              aria-label='Vista de las instrucciones'
              className='flex rounded-lg border border-border bg-muted p-0.5'
            >
              {/* Icons, not "Enriquecida / Markdown": the client does not know those words. */}
              {VIEWS.map(({ id, label, icon: Icon }) => (
                <Tooltip key={id}>
                  <TooltipTrigger asChild>
                    <button
                      type='button'
                      aria-label={label}
                      aria-pressed={view === id}
                      onClick={() => choose(id)}
                      className={cn(
                        'rounded-md px-2 py-1 transition-colors',
                        view === id
                          ? 'bg-card text-foreground shadow-sm'
                          : 'text-foreground-secondary hover:text-foreground'
                      )}
                    >
                      <Icon className='h-4 w-4' aria-hidden />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side='bottom'>{label}</TooltipContent>
                </Tooltip>
              ))}
            </div>
          </div>
        </div>

        <div className='overflow-visible rounded-lg border border-input bg-card focus-within:ring-2 focus-within:ring-ring'>
          <div
            role='toolbar'
            aria-label='Formato'
            className='flex flex-wrap items-center gap-0.5 border-b border-border px-1.5 py-1'
          >
            {TOOLS.map(tool => (
              <ToolButton
                key={tool.format}
                label={tool.label}
                keys={tool.keys}
                active={view === 'rich' && rich.current?.isActive(tool.format)}
                onClick={() => apply(tool.format)}
              >
                <tool.icon className='h-4 w-4' />
              </ToolButton>
            ))}
            <span className='mx-1 h-5 w-px bg-border' aria-hidden />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type='button'
                  className='inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-semibold text-foreground-secondary hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                >
                  <Braces className='h-4 w-4' aria-hidden />
                  Parámetro
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='start' className='w-72'>
                <DropdownMenuLabel className='text-xs font-normal text-muted-foreground'>
                  Inserta un parámetro donde está el cursor
                </DropdownMenuLabel>
                {names.map(name => (
                  <DropdownMenuItem key={name} onSelect={() => insert(variableToken(name))}>
                    <span className='instructions-variable'>{name}</span>
                    <span className='ml-auto truncate pl-2 text-xs text-muted-foreground'>
                      {parameters[name]?.trim() || 'sin valor'}
                    </span>
                  </DropdownMenuItem>
                ))}
                {names.length > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem onSelect={onManageParameters}>
                  <Plus className='mr-2 h-4 w-4' aria-hidden />
                  Crear un parámetro
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <HelpTip content={PARAMETERS_HELP} side='bottom' />
            {view === 'rich' ? (
              <>
                <span className='mx-1 h-5 w-px bg-border' aria-hidden />
                <ToolButton label='Deshacer' keys={`${MOD}+Z`} onClick={() => rich.current?.undo()}>
                  <Undo2 className='h-4 w-4' />
                </ToolButton>
                <ToolButton
                  label='Rehacer'
                  keys={`${MOD}+Shift+Z`}
                  onClick={() => rich.current?.redo()}
                >
                  <Redo2 className='h-4 w-4' />
                </ToolButton>
              </>
            ) : null}
          </div>

          {view === 'rich' ? (
            <RichInstructionsEditor
              id='agent-instructions'
              value={value}
              onChange={onChange}
              handleRef={rich}
              parameters={parameters}
              onParametersChange={onParametersChange}
              onSelectionChange={refreshToolbar}
            />
          ) : (
            <InstructionsEditor
              id='agent-instructions'
              value={value}
              onChange={onChange}
              parameters={parameters}
              onParametersChange={onParametersChange}
              handleRef={markdown}
              bare
            />
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}
