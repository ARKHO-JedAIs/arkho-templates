import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Composer } from './Composer';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const setup = (props: Partial<ComponentProps<typeof Composer>> = {}) => {
  const handlers = {
    onSend: vi.fn().mockResolvedValue(undefined),
    onAgentSend: vi.fn().mockResolvedValue(undefined),
    onSendMedia: vi.fn().mockResolvedValue(undefined),
    onTemplate: vi.fn(),
    onTakeOver: vi.fn(),
    onRelease: vi.fn(),
  };
  render(<Composer windowOpen mode='assistant' {...handlers} {...props} />);
  return handlers;
};

describe('Composer states', () => {
  it('offers to take the conversation while the agent answers on its own', () => {
    const { onTakeOver } = setup();
    expect(screen.getByText('El Agente IA está respondiendo.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tomar conversación' }));
    expect(onTakeOver).toHaveBeenCalledTimes(1);
  });

  it('lets the taker write to the customer while the agent keeps answering', async () => {
    const { onAgentSend, onSend } = setup({ takenBy: 'me@example.com', takenByMe: true });
    expect(screen.getByText('Tomaste la conversación.')).toBeInTheDocument();
    expect(
      screen.getByText(/Tu mensaje lo ve el cliente y el Agente IA le responde\./)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Adjuntar archivo' })).toBeNull();
    const box = screen.getByPlaceholderText('Escribe un mensaje: el agente responderá al cliente');
    fireEvent.change(box, { target: { value: 'Hola, ya revisamos' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(onAgentSend).toHaveBeenCalledWith('Hola, ya revisamos'));
    expect(onSend).not.toHaveBeenCalled();
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(''));
  });

  it('releases the conversation with Soltar', () => {
    const { onRelease } = setup({ takenBy: 'me@example.com', takenByMe: true });
    fireEvent.click(screen.getByRole('button', { name: 'Soltar' }));
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it('shows who holds it and lets another person take it over', () => {
    const { onTakeOver } = setup({ takenBy: 'ana@example.com', takenByMe: false });
    expect(screen.getByText('Tomada por ana@example.com.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tomar conversación' }));
    expect(onTakeOver).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft when sending to the agent fails', async () => {
    const onAgentSend = vi.fn().mockRejectedValue(new Error('x'));
    setup({ takenBy: 'me@example.com', takenByMe: true, onAgentSend });
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'texto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(onAgentSend).toHaveBeenCalled());
    expect((box as HTMLTextAreaElement).value).toBe('texto');
  });

  it('in person mode writes straight to the customer, with attachments', async () => {
    const { onSend, onAgentSend } = setup({ mode: 'human', takenBy: 'me@example.com' });
    expect(screen.getByRole('button', { name: 'Adjuntar archivo' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Soltar' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hola' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Hola'));
    expect(onAgentSend).not.toHaveBeenCalled();
  });

  it('the closed window wins in every mode', () => {
    setup({ windowOpen: false, takenBy: 'me@example.com', takenByMe: true });
    expect(screen.getByRole('button', { name: 'Elegir plantilla' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Soltar' })).toBeNull();
  });
});
