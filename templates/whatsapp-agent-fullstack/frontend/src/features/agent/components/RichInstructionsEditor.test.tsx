import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRef, useState } from 'react';
import { Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { describe, expect, it, vi } from 'vitest';
import { applyFormat, cleanMarkdown } from '../markdownFormat';
import { variableToken as v } from '../types';
import { RichInstructionsEditor, type RichEditorHandle } from './RichInstructionsEditor';

const PROMPT = [
  '# Asistente',
  '## Datos',
  `- Usa \`buscar_pedidos\`; plazo de ${v('plazo_respuesta')} minutos.`,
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
      <RichInstructionsEditor
        id='rich'
        value={PROMPT}
        onChange={onChange}
        parameters={{}}
        onParametersChange={vi.fn()}
      />
    );
    await waitFor(() =>
      expect(container.querySelector('.instructions-variable')?.textContent).toBe(
        v('plazo_respuesta')
      )
    );
    expect(container.querySelector('h2')?.textContent).toBe('Datos');
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('cleanMarkdown', () => {
  const slash = String.fromCharCode(92);
  it('drops the escapes the agent should not see, keeps the others', () => {
    expect(cleanMarkdown(`plazo${slash}_respuesta`)).toBe('plazo_respuesta');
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

function Harness({ initial = {} }: { initial?: Record<string, string> }) {
  const [text, setText] = useState('Hola ');
  const [params, setParams] = useState(initial);
  return (
    <>
      <RichInstructionsEditor
        id='rich'
        value={text}
        onChange={setText}
        parameters={params}
        onParametersChange={setParams}
        handleRef={handle}
      />
      <output data-testid='text'>{text}</output>
      <output data-testid='params'>{JSON.stringify(params)}</output>
    </>
  );
}
let handle = createRef<RichEditorHandle>();

describe('RichInstructionsEditor: parameters', () => {
  const typeIn = async (text: string) => {
    await waitFor(() => expect(handle.current).toBeTruthy());
    act(() => handle.current!.insertText(text));
  };

  it('suggests the parameters when a brace is typed and inserts the chosen one', async () => {
    handle = createRef<RichEditorHandle>();
    render(<Harness initial={{ horario: '9 a 18' }} />);
    await typeIn('{{ho');
    const list = await screen.findByRole('listbox');
    expect(within(list).getByText('horario')).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('option', { name: /horario/ }));
    await waitFor(() => expect(screen.getByTestId('text').textContent).toContain(v('horario')));
    expect(screen.queryByRole('listbox')).toBeNull();
    // It already has a value, so nothing is asked.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers to create a new parameter and asks for its value', async () => {
    handle = createRef<RichEditorHandle>();
    render(<Harness />);
    await typeIn('{{plazo_nuevo');
    fireEvent.mouseDown(await screen.findByRole('option', { name: /Crear/ }));
    const dialog = await screen.findByRole('dialog', { name: /Valor de plazo_nuevo/ });
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '15' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Aceptar' }));
    await waitFor(() =>
      expect(screen.getByTestId('params').textContent).toBe(JSON.stringify({ plazo_nuevo: '15' }))
    );
    expect(screen.getByTestId('text').textContent).toContain(v('plazo_nuevo'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('goes back to what was typed when the value is cancelled after choosing', async () => {
    handle = createRef<RichEditorHandle>();
    render(<Harness />);
    await typeIn('{{plazo_nuevo');
    fireEvent.mouseDown(await screen.findByRole('option', { name: /Crear/ }));
    const dialog = await screen.findByRole('dialog', { name: /Valor de plazo_nuevo/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('text').textContent).not.toContain(v('plazo_nuevo'));
    expect(screen.getByTestId('params').textContent).toBe('{}');
  });

  it('asks for the value of a variable typed in full, and cancelling removes it', async () => {
    handle = createRef<RichEditorHandle>();
    render(<Harness />);
    await typeIn(v('plazo_nuevo'));
    const dialog = await screen.findByRole('dialog', { name: /Valor de plazo_nuevo/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('text').textContent).not.toContain('plazo_nuevo');
  });

  it('keeps the variable but leaves its value for Parámetros on Omitir', async () => {
    handle = createRef<RichEditorHandle>();
    render(<Harness />);
    await typeIn('{{plazo_nuevo');
    fireEvent.mouseDown(await screen.findByRole('option', { name: /Crear/ }));
    const dialog = await screen.findByRole('dialog', { name: /Valor de plazo_nuevo/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Omitir' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('text').textContent).toContain(v('plazo_nuevo'));
    expect(screen.getByTestId('params').textContent).toBe('{}');
  });
});
