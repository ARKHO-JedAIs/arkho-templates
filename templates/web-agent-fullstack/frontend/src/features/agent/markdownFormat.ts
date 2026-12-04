import { variableToken } from './types';

/** Formatting the toolbar and the shortcuts apply, in both views of the instructions. */
export type Format = 'bold' | 'italic' | 'heading' | 'subheading' | 'bullets' | 'numbers' | 'code';

export interface Edit {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

const WRAPS: Partial<Record<Format, string>> = { bold: '**', italic: '*', code: '`' };
const LINE_PREFIXES: Partial<Record<Format, string>> = {
  heading: '## ',
  subheading: '### ',
  bullets: '- ',
};

/** Shortcut key (with Ctrl or Cmd) -> format. */
export const SHORTCUTS: Record<string, Format> = { b: 'bold', i: 'italic', e: 'code' };

/**
 * `format` applied to the selection of a Markdown text. Inline formats wrap
 * the selection (or unwrap it when it is already wrapped); line formats prefix
 * every selected line (or remove the prefix when all have it).
 */
export function applyFormat(text: string, start: number, end: number, format: Format): Edit {
  const wrap = WRAPS[format];
  if (wrap) {
    const before = text.slice(0, start);
    const selected = text.slice(start, end);
    const after = text.slice(end);
    if (before.endsWith(wrap) && after.startsWith(wrap)) {
      return {
        text: before.slice(0, -wrap.length) + selected + after.slice(wrap.length),
        selectionStart: start - wrap.length,
        selectionEnd: end - wrap.length,
      };
    }
    return {
      text: before + wrap + selected + wrap + after,
      selectionStart: start + wrap.length,
      selectionEnd: end + wrap.length,
    };
  }

  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nextBreak = text.indexOf('\n', end);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const lines = text.slice(lineStart, lineEnd).split('\n');
  const prefixOf = (index: number) =>
    format === 'numbers' ? `${index + 1}. ` : (LINE_PREFIXES[format] ?? '');
  const pattern = format === 'numbers' ? /^\d+\. / : null;
  const has = (line: string, index: number) =>
    pattern ? pattern.test(line) : line.startsWith(prefixOf(index));
  const allHave = lines.every(has);
  const changed = lines.map((line, index) => {
    const bare = line.replace(/^(#{1,6} |- |\d+\. )/, '');
    return allHave ? bare : prefixOf(index) + bare;
  });
  const block = changed.join('\n');
  return {
    text: text.slice(0, lineStart) + block + text.slice(lineEnd),
    selectionStart: lineStart,
    selectionEnd: lineStart + block.length,
  };
}

/**
 * The rich view's Markdown without escapes the agent should not see: inside a
 * a variable (an escaped `\_` would stop it from being replaced) and an
 * underscore between letters, which never starts emphasis in Markdown.
 */
const BACKSLASH = String.fromCharCode(92);

export function cleanMarkdown(markdown: string): string {
  return markdown
    .replace(/\{\{([^{}]*)\}\}/g, (_, inner: string) =>
      variableToken(inner.split(BACKSLASH).join(''))
    )
    .split(`${BACKSLASH}_`)
    .reduce((joined, part, index) => {
      if (index === 0) return part;
      const intraword = /\w$/.test(joined) && /^\w/.test(part);
      return joined + (intraword ? '_' : `${BACKSLASH}_`) + part;
    }, '');
}
