import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { variableToken } from './templateStatus';

const service = vi.hoisted(() => ({
  createTemplate: vi.fn(),
  updateTemplate: vi.fn(),
  fetchTemplates: vi.fn(async () => []),
  uploadTemplateHeader: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href='/'>{children}</a>,
  useNavigate: () => vi.fn(),
  useParams: () => ({}),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/features/whatsapp/services/whatsappService', () => ({
  ...service,
  TemplateRulesError: class extends Error {
    rules: string[] = [];
  },
  WhatsAppAuthError: class extends Error {},
  usingDemoData: true,
}));

const { CreateTemplatePage } = await import('./CreateTemplatePage');

const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Enviar a revisión' }));

describe('CreateTemplatePage validation', () => {
  it('flags nothing before the user tries to submit', () => {
    render(<CreateTemplatePage />);
    expect(screen.getByLabelText(/Nombre/).getAttribute('aria-invalid')).toBe('false');
    expect(screen.getByLabelText('Texto del cuerpo').getAttribute('aria-invalid')).toBe('false');
  });

  it('marks the missing name and body, focuses the first one and does not save', async () => {
    render(<CreateTemplatePage />);
    submit();
    const name = screen.getByLabelText(/Nombre/);
    const body = screen.getByLabelText('Texto del cuerpo');
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    expect(body.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('radiogroup').getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(service.createTemplate).not.toHaveBeenCalled();
  });

  it('clears the mark as soon as the field is fixed', async () => {
    render(<CreateTemplatePage />);
    submit();
    const name = screen.getByLabelText(/Nombre/);
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    fireEvent.change(name, { target: { value: 'confirmacion' } });
    expect(name.getAttribute('aria-invalid')).toBe('false');
  });

  it('flags an example value that is missing and a button without text', async () => {
    render(<CreateTemplatePage />);
    fireEvent.change(screen.getByLabelText('Texto del cuerpo'), {
      target: { value: `Hola ${variableToken('1')}` },
    });
    submit();
    await waitFor(() =>
      expect(screen.getByLabelText(/Cuerpo · /).getAttribute('aria-invalid')).toBe('true')
    );
    expect(service.createTemplate).not.toHaveBeenCalled();
  });
});
