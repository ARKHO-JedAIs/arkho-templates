import { render, waitFor } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { describe, expect, it, vi } from 'vitest';
import { applyFormat, cleanMarkdown } from '../markdownFormat';
import { variableToken as v } from '../types';
import { RichInstructionsEditor } from './RichInstructionsEditor';

const PROMPT = [
  '# Asistente',
  '## Datos',
  `- Usa \`buscar_pedidos\`; plazo de ${v('tolerancia_atraso')} minutos.`,
  '- *Entregado*: ENTREGADO, PARCIAL y MANUAL.',
  'Ejemplo:',
  '📦 *Pedido 115239 — ANA PÉREZ* (SUCURSAL CENTRO)',
  'Retiro · En camino',
].join('\n');

const lines = (text: string) => text.split('\n').filter(line => line.trim());

describe('RichInstructionsEditor', () => {
  it('keeps every line of the Markdown the agent reads', () => {
    const editor = new Editor({
      extensions: [StarterKit.configure({ link: false, underline: false }), Markdown],
      content: PROMPT,
      contentType: 'markdown',
    });
    expect(lines(cleanMarkdown(editor.getMarkdown()))).toEqual(lines(PROMPT));
    editor.destroy();
  });

  it('shows the parameters as chips and does not report a change on load', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <RichInstructionsEditor id='rich' value={PROMPT} onChange={onChange} />
    );
    await waitFor(() =>
      expect(container.querySelector('.instructions-variable')?.textContent).toBe(
        v('tolerancia_atraso')
      )
    );
    expect(container.querySelector('h2')?.textContent).toBe('Datos');
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('cleanMarkdown', () => {
  const slash = String.fromCharCode(92);
  it('drops the escapes the agent should not see, keeps the others', () => {
    expect(cleanMarkdown(`tolerancia${slash}_atraso`)).toBe('tolerancia_atraso');
    expect(cleanMarkdown(`${v(` hora${slash}_inicio `)}`)).toBe(v(' hora_inicio '));
    expect(cleanMarkdown(`${slash}_no es cursiva${slash}_`)).toBe(
      `${slash}_no es cursiva${slash}_`
    );
  });
});

describe('applyFormat', () => {
  it('wraps and unwraps the selection', () => {
    const bold = applyFormat('hola mundo', 5, 10, 'bold');
    expect(bold.text).toBe('hola **mundo**');
    expect(applyFormat(bold.text, bold.selectionStart, bold.selectionEnd, 'bold').text).toBe(
      'hola mundo'
    );
  });

  it('prefixes and numbers the selected lines', () => {
    expect(applyFormat('uno\ndos', 0, 7, 'bullets').text).toBe('- uno\n- dos');
    expect(applyFormat('uno\ndos', 0, 7, 'numbers').text).toBe('1. uno\n2. dos');
    expect(applyFormat('## Título', 0, 9, 'heading').text).toBe('Título');
  });
});
