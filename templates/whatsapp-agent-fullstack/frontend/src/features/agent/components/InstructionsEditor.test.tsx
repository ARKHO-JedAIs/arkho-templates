import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { InstructionsEditor } from './InstructionsEditor';
import { ParametersPanel } from './ParametersPanel';
import { variableToken as v } from '../types';

const BASE = 'Eres el asistente del negocio. ';

function Harness({ initial = {} as Record<string, string> }) {
  const [text, setText] = useState(BASE);
  const [parameters, setParameters] = useState<Record<string, string>>(initial);
  return (
    <>
      <InstructionsEditor
        id='instructions'
        value={text}
        onChange={setText}
        parameters={parameters}
        onParametersChange={setParameters}
      />
      <output data-testid='text'>{text}</output>
      <output data-testid='parameters'>{JSON.stringify(parameters)}</output>
    </>
  );
}

const textarea = () => screen.getByRole('textbox') as HTMLTextAreaElement;
/** Types at the end, like a user: the caret stays after the new text. */
const type = (value: string) => {
  const target = textarea();
  fireEvent.change(target, { target: { value, selectionStart: value.length } });
  target.setSelectionRange(value.length, value.length);
};
const params = () => JSON.parse(screen.getByTestId('parameters').textContent || '{}');

describe('InstructionsEditor', () => {
  it('suggests the parameters when typing {', () => {
    render(<Harness initial={{ tolerancia: '15', horario: '08:00' }} />);
    type(`${BASE}{`);
    const options = screen.getAllByRole('option').map(o => o.textContent);
    expect(options.some(o => o?.includes('tolerancia') && o.includes('15'))).toBe(true);
    expect(options.some(o => o?.includes('horario'))).toBe(true);
  });

  it('inserts an existing parameter with its value without asking again', () => {
    render(<Harness initial={{ tolerancia: '15' }} />);
    type(`${BASE}{tol`);
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    expect(screen.getByTestId('text').textContent).toBe(`${BASE}${v('tolerancia')}`);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('creates a new parameter and asks for its value right there', () => {
    render(<Harness />);
    type(`${BASE}{${'{'}horario`);
    fireEvent.mouseDown(screen.getByRole('option', { name: /Crear/ }));
    expect(screen.getByTestId('text').textContent).toBe(`${BASE}${v('horario')}`);
    const dialog = screen.getByRole('dialog', { name: 'Valor de horario' });
    fireEvent.change(dialog.querySelector('input')!, { target: { value: '08:00 a 18:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar' }));
    expect(params()).toEqual({ horario: '08:00 a 18:00' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks for the value of a variable typed in full; Cancelar removes it', () => {
    render(<Harness />);
    type(`${BASE}${v('saludo')}`);
    expect(screen.getByRole('dialog', { name: 'Valor de saludo' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByTestId('text').textContent).toBe(BASE);
    expect(params()).toEqual({});
  });

  it('Omitir keeps the variable and leaves its value for Parámetros', () => {
    render(<Harness />);
    type(`${BASE}${v('name')}`);
    fireEvent.click(screen.getByRole('button', { name: 'Omitir' }));
    expect(screen.getByTestId('text').textContent).toBe(`${BASE}${v('name')}`);
    expect(params()).toEqual({});
  });

  it('does not ask again for a variable that already has a value', () => {
    render(<Harness initial={{ tolerancia: '15' }} />);
    type(`${BASE}${v('tolerancia')}`);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Escape closes the suggestions', () => {
    render(<Harness initial={{ tolerancia: '15' }} />);
    type(`${BASE}{`);
    fireEvent.keyDown(textarea(), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

function PanelHarness({
  instructions,
  initial,
}: {
  instructions: string;
  initial: Record<string, string>;
}) {
  const [parameters, setParameters] = useState(initial);
  return (
    <>
      <ParametersPanel
        instructions={instructions}
        parameters={parameters}
        onChange={setParameters}
      />
      <output data-testid='parameters'>{JSON.stringify(parameters)}</output>
    </>
  );
}

describe('ParametersPanel', () => {
  it('lists every parameter, in use or not, and deletes only unused ones', () => {
    render(
      <PanelHarness
        instructions={`Plazo de ${v('tolerancia')} minutos; ${v('tolerancia')} en sucursales.`}
        initial={{ tolerancia: '15', horario: '08:00' }}
      />
    );
    const used = within(screen.getByRole('region', { name: 'En uso' }));
    const unused = within(screen.getByRole('region', { name: 'Sin usar' }));
    expect(used.getByText('tolerancia')).toBeTruthy();
    expect(used.getByText('2 veces')).toBeTruthy();
    expect(unused.getByText('horario')).toBeTruthy();
    expect(unused.queryByText('tolerancia')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Eliminar tolerancia' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar horario' }));
    expect(params()).toEqual({ tolerancia: '15' });
  });

  it('adds a new parameter with a valid name', () => {
    render(<PanelHarness instructions='' initial={{}} />);
    fireEvent.change(screen.getByLabelText('Nombre del parámetro'), { target: { value: '1malo' } });
    expect(screen.getByText(/empezando por una letra/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Nombre del parámetro'), {
      target: { value: 'horario' },
    });
    fireEvent.change(screen.getByLabelText('Valor del parámetro'), { target: { value: '08:00' } });
    fireEvent.click(screen.getByRole('button', { name: /Agregar/ }));
    expect(params()).toEqual({ horario: '08:00' });
  });

  it('marks a used parameter without value', () => {
    render(<PanelHarness instructions={`Tolerancia ${v('tolerancia')} min.`} initial={{}} />);
    expect(screen.getByText('Falta su valor.')).toBeTruthy();
  });
});
