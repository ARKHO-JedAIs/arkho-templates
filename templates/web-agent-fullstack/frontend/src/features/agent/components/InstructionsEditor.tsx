import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  LIMITS,
  MAX_PARAMETERS,
  allParameterNames,
  isParameterName,
  variableToken,
} from '../types';
import {
  CLOSED_VARIABLE,
  OPEN_VARIABLE,
  VariableSuggestions,
  VariableValueDialog,
  suggestionOptions,
  type VariableOption,
} from './VariableAssist';
import { SHORTCUTS, applyFormat, type Format } from '../markdownFormat';

/** What the toolbar can do in the Markdown view. */
export interface MarkdownEditorHandle {
  format: (format: Format) => void;
  insertText: (text: string) => void;
}

interface InstructionsEditorProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  parameters: Record<string, string>;
  onParametersChange: (parameters: Record<string, string>) => void;
  handleRef?: Ref<MarkdownEditorHandle>;
  /** Inside a framed field with its own border (the toolbar's). */
  bare?: boolean;
}

interface Suggest {
  /** Where the `{` starts: the selected name replaces from here to the caret. */
  start: number;
  query: string;
  active: number;
}

interface Fill {
  name: string;
  value: string;
  /** The text and caret before the variable was written: Cancelar goes back to them. */
  before: string;
  beforeCaret: number;
}

type Option = VariableOption;

const MIRRORED = [
  'boxSizing',
  'width',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'letterSpacing',
  'lineHeight',
  'textTransform',
  'wordSpacing',
  'tabSize',
] as const;

/** Where the caret is inside the textarea (px from its top-left), with a mirror div. */
function caretPosition(textarea: HTMLTextAreaElement, position: number) {
  const mirror = document.createElement('div');
  const style = window.getComputedStyle(textarea);
  for (const property of MIRRORED) mirror.style[property] = style[property];
  mirror.style.position = 'absolute';
  mirror.style.visibility = 'hidden';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.overflowWrap = 'break-word';
  mirror.textContent = textarea.value.slice(0, position);
  const marker = document.createElement('span');
  marker.textContent = '​';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
  const top = marker.offsetTop - textarea.scrollTop + lineHeight;
  const left = Math.min(marker.offsetLeft - textarea.scrollLeft, textarea.clientWidth - 288);
  document.body.removeChild(mirror);
  return { top, left: Math.max(left, 8) };
}

/**
 * The instructions textarea with parameters built in: typing `{` suggests the
 * existing parameters (or creating one with the name typed), and a new
 * A variable - picked or typed in full - asks for its value right there.
 */
export function InstructionsEditor({
  id,
  value,
  onChange,
  parameters,
  onParametersChange,
  handleRef,
  bare = false,
}: InstructionsEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  const [fill, setFill] = useState<Fill | null>(null);
  const [anchor, setAnchor] = useState({ top: 0, left: 0 });
  const [pendingCaret, setPendingCaret] = useState<number | null>(null);

  const names = useMemo(() => allParameterNames(value, parameters), [value, parameters]);
  const catalogFull = Object.keys(parameters).length >= MAX_PARAMETERS;

  const options = useMemo<Option[]>(
    () => (suggest ? suggestionOptions(names, suggest.query, catalogFull) : []),
    [suggest, names, catalogFull]
  );

  // Put the caret back after React re-renders the new text.
  useLayoutEffect(() => {
    if (pendingCaret === null || !textareaRef.current) return;
    textareaRef.current.focus();
    textareaRef.current.setSelectionRange(pendingCaret, pendingCaret);
    setPendingCaret(null);
  }, [pendingCaret, value]);

  const placeAt = (position: number) => {
    if (textareaRef.current) setAnchor(caretPosition(textareaRef.current, position));
  };

  const openFill = (name: string, before: string, beforeCaret: number, caret: number) => {
    setSuggest(null);
    placeAt(caret);
    setFill({ name, value: parameters[name] ?? '', before, beforeCaret });
  };

  const detect = (text: string, caret: number, typed: boolean) => {
    const head = text.slice(0, caret);
    const closed = typed ? CLOSED_VARIABLE.exec(head) : null;
    if (closed && isParameterName(closed[1]!) && !parameters[closed[1]!]?.trim()) {
      // Typed in full: Cancelar removes what was just written.
      const start = closed.index;
      openFill(closed[1]!, text.slice(0, start) + text.slice(caret), start, caret);
      return;
    }
    const open = OPEN_VARIABLE.exec(head);
    if (open && !head.endsWith('}')) {
      setSuggest(current => ({
        start: open.index,
        query: open[1]!,
        active: current && current.start === open.index ? current.active : 0,
      }));
      placeAt(caret);
    } else {
      setSuggest(null);
    }
  };

  const choose = (option: Option) => {
    if (!suggest || !textareaRef.current) return;
    const caret = textareaRef.current.selectionStart;
    const token = variableToken(option.name);
    // Skip a `}}` the user already typed after the caret.
    const tail = value.slice(caret).replace(/^\}{1,2}/, '');
    const next = value.slice(0, suggest.start) + token + tail;
    const after = suggest.start + token.length;
    onChange(next);
    setPendingCaret(after);
    setSuggest(null);
    if (!parameters[option.name]?.trim()) {
      openFill(option.name, value, caret, after);
    }
  };

  const accept = () => {
    if (!fill || !fill.value.trim()) return;
    onParametersChange({
      ...parameters,
      [fill.name]: fill.value.trim().slice(0, LIMITS.parameter),
    });
    close();
  };

  /** Omitir: the variable stays in the text; its value is given later in Parámetros. */
  const close = () => {
    const caret = textareaRef.current?.selectionStart ?? null;
    setFill(null);
    if (caret !== null) setPendingCaret(caret);
  };

  /** Cancelar: undo writing the variable. */
  const cancel = () => {
    if (!fill) return;
    onChange(fill.before);
    setPendingCaret(fill.beforeCaret);
    setFill(null);
  };

  const format = (kind: Format) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const edit = applyFormat(value, textarea.selectionStart, textarea.selectionEnd, kind);
    onChange(edit.text);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd);
    });
  };

  useImperativeHandle(handleRef, () => ({
    format,
    insertText: (text: string) => {
      const textarea = textareaRef.current;
      const start = textarea?.selectionStart ?? value.length;
      const end = textarea?.selectionEnd ?? value.length;
      onChange(value.slice(0, start) + text + value.slice(end));
      setPendingCaret(start + text.length);
    },
  }));

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const shortcut = (event.ctrlKey || event.metaKey) && SHORTCUTS[event.key.toLowerCase()];
    if (shortcut) {
      event.preventDefault();
      format(shortcut);
      return;
    }
    if (!suggest || options.length === 0) {
      if (suggest && event.key === 'Escape') setSuggest(null);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setSuggest({ ...suggest, active: (suggest.active + step + options.length) % options.length });
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      choose(options[suggest.active] ?? options[0]!);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setSuggest(null);
    }
  };

  return (
    <div className='relative'>
      <Textarea
        ref={textareaRef}
        id={id}
        value={value}
        onChange={event => {
          const text = event.target.value;
          const typed = text.length > value.length;
          onChange(text);
          detect(text, event.target.selectionStart, typed);
        }}
        onKeyDown={handleKeyDown}
        onClick={event => detect(value, event.currentTarget.selectionStart, false)}
        onBlur={() => setSuggest(null)}
        readOnly={fill !== null}
        aria-autocomplete='list'
        aria-expanded={suggest !== null && options.length > 0}
        aria-controls={suggest ? `${id}-suggestions` : undefined}
        className={cn(
          'min-h-[420px] font-mono text-[13px] leading-relaxed',
          bare && 'rounded-none border-0 focus-visible:ring-0 focus-visible:ring-offset-0'
        )}
      />

      {suggest && (
        <VariableSuggestions
          id={`${id}-suggestions`}
          options={options}
          active={suggest.active}
          parameters={parameters}
          catalogFull={catalogFull}
          anchor={anchor}
          onChoose={choose}
          onHover={index => setSuggest({ ...suggest, active: index })}
        />
      )}

      {fill && (
        <VariableValueDialog
          name={fill.name}
          value={fill.value}
          anchor={anchor}
          onValueChange={value => setFill({ ...fill, value })}
          onAccept={accept}
          onOmit={close}
          onCancel={cancel}
        />
      )}
    </div>
  );
}
