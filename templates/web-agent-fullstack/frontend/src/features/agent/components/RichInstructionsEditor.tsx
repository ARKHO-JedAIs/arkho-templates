import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { EditorContent, Extension, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { cleanMarkdown, type Format } from '../markdownFormat';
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

/** A variable in the text, as the agent reads it. */
const VARIABLE = /\{\{\s*[A-Za-z][A-Za-z0-9_]{0,99}\s*\}\}/g;

function variableDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, position) => {
    if (!node.isText || !node.text) return;
    for (const match of node.text.matchAll(VARIABLE)) {
      const from = position + (match.index ?? 0);
      decorations.push(
        Decoration.inline(from, from + match[0].length, { class: 'instructions-variable' })
      );
    }
  });
  return DecorationSet.create(doc, decorations);
}

/** Shows every variable as a chip; the text itself stays plain (it is Markdown for the agent). */
const VariableHighlight = Extension.create({
  name: 'variableHighlight',
  addProseMirrorPlugins() {
    const key = new PluginKey('variableHighlight');
    return [
      new Plugin({
        key,
        state: {
          init: (_, { doc }) => variableDecorations(doc),
          apply: (transaction, old) =>
            transaction.docChanged ? variableDecorations(transaction.doc) : old,
        },
        props: {
          decorations: state => key.getState(state) as DecorationSet,
        },
      }),
    ];
  },
});

/** What the toolbar can do in this view. */
export interface RichEditorHandle {
  format: (format: Format) => void;
  insertText: (text: string) => void;
  undo: () => void;
  redo: () => void;
  isActive: (format: Format) => boolean;
}

interface RichInstructionsEditorProps {
  id: string;
  /** Markdown. */
  value: string;
  onChange: (markdown: string) => void;
  handleRef?: Ref<RichEditorHandle>;
  /** The values of the variables: typing `{` suggests them and asks for the value of a new one. */
  parameters: Record<string, string>;
  onParametersChange: (parameters: Record<string, string>) => void;
  /** Re-renders the toolbar when the selection or the marks change. */
  onSelectionChange?: () => void;
}

const ACTIVE: Record<Format, (editor: Editor) => boolean> = {
  bold: editor => editor.isActive('bold'),
  italic: editor => editor.isActive('italic'),
  code: editor => editor.isActive('code'),
  heading: editor => editor.isActive('heading', { level: 2 }),
  subheading: editor => editor.isActive('heading', { level: 3 }),
  bullets: editor => editor.isActive('bulletList'),
  numbers: editor => editor.isActive('orderedList'),
};

interface Suggest {
  /** Document position of the `{`: the chosen name replaces from here to the caret. */
  from: number;
  to: number;
  query: string;
  active: number;
}

interface Fill {
  name: string;
  value: string;
  /** The token as written in the document and what was there before it: Cancelar goes back. */
  from: number;
  to: number;
  original: string;
}

/**
 * The instructions as formatted text, like a word processor: bold, headings
 * and lists show as such and the Markdown marks stay hidden. It reads and
 * writes Markdown, so the agent gets exactly what the Markdown view shows.
 */
export function RichInstructionsEditor({
  id,
  value,
  onChange,
  handleRef,
  parameters,
  onParametersChange,
  onSelectionChange,
}: RichInstructionsEditorProps) {
  const container = useRef<HTMLDivElement>(null);
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  const [fill, setFill] = useState<Fill | null>(null);
  const [anchor, setAnchor] = useState({ top: 0, left: 8 });

  const names = useMemo(() => allParameterNames(value, parameters), [value, parameters]);
  const catalogFull = Object.keys(parameters).length >= MAX_PARAMETERS;
  const options = useMemo<VariableOption[]>(
    () => (suggest ? suggestionOptions(names, suggest.query, catalogFull) : []),
    [suggest, names, catalogFull]
  );

  // The editor's key handler is created once: it reads the live state through these refs.
  const live = useRef<{
    suggest: Suggest | null;
    options: VariableOption[];
    choose: (option: VariableOption) => void;
  }>({ suggest, options, choose: () => undefined });
  live.current.suggest = suggest;
  live.current.options = options;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: false, underline: false }),
      Markdown,
      Placeholder.configure({ placeholder: 'Escribe las instrucciones del agente…' }),
      VariableHighlight,
    ],
    content: value,
    contentType: 'markdown',
    editorProps: {
      handleKeyDown: (_view, event) => {
        const { suggest: open, options: list, choose } = live.current;
        if (!open || list.length === 0) {
          if (open && event.key === 'Escape') {
            setSuggest(null);
            return true;
          }
          return false;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const step = event.key === 'ArrowDown' ? 1 : -1;
          setSuggest({ ...open, active: (open.active + step + list.length) % list.length });
          return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          choose(list[open.active] ?? list[0]!);
          return true;
        }
        if (event.key === 'Escape') {
          setSuggest(null);
          return true;
        }
        return false;
      },
      attributes: {
        id,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Instrucciones del sistema',
        class:
          'instructions-rich min-h-[420px] px-4 py-3 text-sm leading-relaxed focus:outline-none',
      },
    },
    onUpdate: ({ editor: current }) => {
      onChange(cleanMarkdown(current.getMarkdown()));
      detect(current, true);
    },
    onSelectionUpdate: ({ editor: current }) => {
      onSelectionChange?.();
      detect(current, false);
    },
    onBlur: () => setSuggest(null),
    onTransaction: () => onSelectionChange?.(),
  });

  /** Where the caret is, relative to the editor box. */
  const placeAt = (current: Editor, position: number) => {
    try {
      const coords = current.view.coordsAtPos(position);
      const box = container.current?.getBoundingClientRect();
      if (!box) return;
      setAnchor({
        top: coords.bottom - box.top,
        left: Math.max(Math.min(coords.left - box.left, box.width - 288), 8),
      });
    } catch {
      setAnchor({ top: 0, left: 8 });
    }
  };

  /** Looks at the text right before the caret: an open `{`, or a variable just typed in full. */
  const detect = (current: Editor, typed: boolean) => {
    const { selection } = current.state;
    if (!selection.empty) {
      setSuggest(null);
      return;
    }
    const caret = selection.from;
    const { parent, parentOffset } = selection.$from;
    const head = parent.textBetween(0, parentOffset, undefined, '\0');
    const closed = typed ? CLOSED_VARIABLE.exec(head) : null;
    if (closed && isParameterName(closed[1]!) && !parameters[closed[1]!]?.trim()) {
      // Typed in full: Cancelar removes what was just written.
      const from = caret - closed[0].length;
      setSuggest(null);
      placeAt(current, caret);
      setFill({ name: closed[1]!, value: '', from, to: caret, original: '' });
      return;
    }
    const open = OPEN_VARIABLE.exec(head);
    if (open && !head.endsWith('}')) {
      const from = caret - open[0].length;
      setSuggest(previous => ({
        from,
        to: caret,
        query: open[1]!,
        active: previous && previous.from === from ? previous.active : 0,
      }));
      placeAt(current, caret);
    } else {
      setSuggest(null);
    }
  };

  const choose = (option: VariableOption) => {
    if (!editor || !suggest) return;
    const token = variableToken(option.name);
    // Skip a `}}` the user already typed after the caret.
    const after = editor.state.doc.textBetween(
      suggest.to,
      Math.min(suggest.to + 2, editor.state.doc.content.size),
      undefined,
      '\0'
    );
    const skip = /^\}{1,2}/.exec(after)?.[0].length ?? 0;
    const original = editor.state.doc.textBetween(suggest.from, suggest.to, undefined, '\0');
    editor
      .chain()
      .focus()
      .insertContentAt({ from: suggest.from, to: suggest.to + skip }, token)
      .run();
    setSuggest(null);
    if (!parameters[option.name]?.trim()) {
      const end = suggest.from + token.length;
      placeAt(editor, end);
      setFill({ name: option.name, value: '', from: suggest.from, to: end, original });
    }
  };
  live.current.choose = choose;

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
    const end = fill?.to;
    setFill(null);
    if (editor && end !== undefined) editor.chain().focus(end).run();
  };

  /** Cancelar: undo writing the variable. */
  const cancel = () => {
    if (!fill || !editor) return;
    editor
      .chain()
      .focus()
      .insertContentAt({ from: fill.from, to: fill.to }, fill.original || '')
      .run();
    setFill(null);
  };

  // The text cannot change while the value is being asked.
  useEffect(() => {
    editor?.setEditable(fill === null, false);
  }, [editor, fill]);

  // A change from outside (a restored version, "Traer cambios de AWS") replaces the text.
  useEffect(() => {
    if (!editor || cleanMarkdown(editor.getMarkdown()) === value) return;
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
  }, [editor, value]);

  useImperativeHandle(
    handleRef,
    (): RichEditorHandle => ({
      format: format => {
        if (!editor) return;
        const chain = editor.chain().focus();
        ({
          bold: () => chain.toggleBold(),
          italic: () => chain.toggleItalic(),
          code: () => chain.toggleCode(),
          heading: () => chain.toggleHeading({ level: 2 }),
          subheading: () => chain.toggleHeading({ level: 3 }),
          bullets: () => chain.toggleBulletList(),
          numbers: () => chain.toggleOrderedList(),
        })
          [format]()
          .run();
      },
      insertText: text => {
        editor?.chain().focus().insertContent(text).run();
      },
      undo: () => {
        editor?.chain().focus().undo().run();
      },
      redo: () => {
        editor?.chain().focus().redo().run();
      },
      isActive: format => (editor ? ACTIVE[format](editor) : false),
    }),
    [editor]
  );

  return (
    <div ref={container} className='relative'>
      <EditorContent editor={editor} />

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
          onValueChange={next => setFill({ ...fill, value: next })}
          onAccept={accept}
          onOmit={close}
          onCancel={cancel}
        />
      )}
    </div>
  );
}
