import { useEffect, useImperativeHandle, type Ref } from 'react';
import { EditorContent, Extension, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { cleanMarkdown, type Format } from '../markdownFormat';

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
  onSelectionChange,
}: RichInstructionsEditorProps) {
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
      attributes: {
        id,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Instrucciones del sistema',
        class:
          'instructions-rich min-h-[420px] px-4 py-3 text-sm leading-relaxed focus:outline-none',
      },
    },
    onUpdate: ({ editor: current }) => onChange(cleanMarkdown(current.getMarkdown())),
    onSelectionUpdate: () => onSelectionChange?.(),
    onTransaction: () => onSelectionChange?.(),
  });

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

  return <EditorContent editor={editor} />;
}
