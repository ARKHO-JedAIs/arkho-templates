import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/auth/session', () => ({
  getCurrentUser: vi.fn(),
  signOut: vi.fn(),
  authHeaders: vi.fn(async () => ({})),
  isMockAuth: true,
}));

const { TooltipProvider } = await import('@/components/ui/tooltip');
const { WhatsAppPage } = await import('./WhatsAppPage');
const { mockWhatsApp } = await import('./services/mockWhatsApp');

const renderPage = () =>
  render(
    <TooltipProvider>
      <WhatsAppPage />
    </TooltipProvider>
  );

const openConversation = async (name: string) => {
  const list = await screen.findByRole('complementary', { name: 'Conversaciones' });
  fireEvent.click(await within(list).findByText(name));
};

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
});

describe('WhatsAppPage: taking a conversation with the agent on', { timeout: 20_000 }, () => {
  it('takes it without switching to Persona, writes to the agent and releases it', async () => {
    renderPage();
    await openConversation('Camila Rojas');

    fireEvent.click(await screen.findByRole('button', { name: 'Tomar conversación' }));
    const box = await screen.findByPlaceholderText(
      'Escribe un mensaje: el agente responderá al cliente'
    );
    // The agent is still the one answering: the segment did not move.
    expect(screen.getByRole('button', { name: 'Agente IA' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Persona' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(
      await screen.findByText(/tomó la conversación; el Agente IA sigue respondiendo/)
    ).toBeTruthy();

    fireEvent.change(box, { target: { value: 'Mañana sí hay cupo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() =>
      expect(screen.getAllByText('Mañana sí hay cupo').length).toBeGreaterThan(0)
    );
    await waitFor(
      () =>
        expect(
          screen.getAllByText(/Ya tomé nota y te ayudo con eso enseguida/).length
        ).toBeGreaterThan(0),
      { timeout: 4000 }
    );

    fireEvent.click(screen.getByRole('button', { name: 'Soltar' }));
    expect(await screen.findByRole('button', { name: 'Tomar conversación' })).toBeTruthy();
    expect(await screen.findByText(/soltó la conversación/)).toBeTruthy();
  });

  it('shows the demo conversation held by a colleague and the pending choice notice', async () => {
    renderPage();
    await openConversation('Rodrigo Vera');
    expect(await screen.findByText('Tomada por soporte@example.com.')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText('Tomada').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByText('Paula Núñez'));
    expect(
      await screen.findByText('Esperando que el cliente elija entre el asistente y una persona.')
    ).toBeTruthy();
  });

  it('switching to Persona clears the taken state', async () => {
    renderPage();
    await openConversation('Rodrigo Vera');
    await screen.findByText('Tomada por soporte@example.com.');
    fireEvent.click(screen.getByRole('button', { name: 'Persona' }));
    await waitFor(() => expect(screen.queryByText(/Tomada por/)).toBeNull());
    expect(screen.queryByRole('button', { name: 'Soltar' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Persona' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('WhatsAppPage: pressing the buttons of a message', { timeout: 20_000 }, () => {
  const question = '¿Quieres seguir con el asistente o hablar con una persona?';
  const pending = 'Esperando que el cliente elija entre el asistente y una persona.';

  it('shows a toast and changes nothing when the press fails', async () => {
    renderPage();
    await openConversation('Paula Núñez');
    expect(await screen.findByText(pending)).toBeTruthy();

    const spy = vi
      .spyOn(mockWhatsApp, 'pressButton')
      .mockRejectedValueOnce(new Error('No se pudo pulsar la opción'));
    fireEvent.click(await screen.findByRole('button', { name: 'Pulsar «Persona»' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No se pudo pulsar la opción'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByText(pending)).toBeTruthy();
    spy.mockRestore();
    expect(screen.getByText(question)).toBeTruthy();
  });

  it('presses Persona straight away: notice appears and the pending banner goes', async () => {
    renderPage();
    await openConversation('Paula Núñez');
    expect(await screen.findByText(pending)).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: 'Pulsar «Persona»' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    expect(await screen.findByText(/pulsó «Persona» en nombre del cliente/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(pending)).toBeNull());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Pulsación anotada'));
    expect(screen.getByRole('button', { name: 'Persona' })).toHaveAttribute('aria-pressed', 'true');
  });
});
