import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../types';
import { MessageBubble } from './MessageBubble';

const message = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm1',
  chatId: 'c1',
  role: 'agent',
  type: 'text',
  text: 'Hola',
  createdAt: '2026-12-03T10:00:00.000Z',
  status: 'sent',
  ...extra,
});

function show(extra: Partial<ChatMessage> = {}, props: { progress?: number } = {}) {
  const onRetry = vi.fn();
  const onRefreshMedia = vi.fn();
  render(
    <MessageBubble
      message={message(extra)}
      onRetry={onRetry}
      onRefreshMedia={onRefreshMedia}
      {...props}
    />
  );
  return { onRetry, onRefreshMedia };
}

describe('MessageBubble: text', () => {
  it('shows the agent text as formatted text, with links that open apart', () => {
    show({ text: 'Mira **esto**:\n\n- uno\n- dos\n\n[la guía](https://example.com)' });
    expect(screen.getByRole('group', { name: 'Mensaje del agente' })).toBeTruthy();
    expect(screen.getByText('esto').tagName).toBe('STRONG');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    const link = screen.getByRole('link', { name: 'la guía' });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('shows raw HTML of an answer as text, never as markup', () => {
    show({ text: 'Hola <img src=x onerror=alert(1)> <b>negrita</b>' });
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText(/negrita/)).toBeTruthy();
  });

  it('shows what the user wrote as it is, on the right', () => {
    show({ role: 'user', text: '**no es negrita**\nsegunda línea' });
    expect(screen.getByRole('group', { name: 'Mensaje tuyo' })).toBeTruthy();
    expect(screen.getByText(/\*\*no es negrita\*\*/)).toBeTruthy();
  });

  it('copies the agent answer', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show({ text: 'Copia esto' });
    fireEvent.click(screen.getByRole('button', { name: 'Copiar mensaje' }));
    expect(writeText).toHaveBeenCalledWith('Copia esto');
  });
});

describe('MessageBubble: files', () => {
  const media = {
    key: 'k',
    url: 'https://files/x',
    name: 'informe.pdf',
    contentType: 'application/pdf',
    size: 2048,
  };

  it('opens an image in full size', () => {
    show({
      type: 'image',
      text: 'Una foto',
      media: { ...media, name: 'foto.png', contentType: 'image/png' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ver la imagen en tamaño completo' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getAllByAltText('Una foto')).toHaveLength(2);
    expect(within(screen.getByRole('dialog')).getByText('Una foto')).toBeTruthy();
  });

  it('asks to reload when an image URL stopped working', () => {
    const { onRefreshMedia } = show({
      type: 'image',
      media: { ...media, name: 'foto.png', contentType: 'image/png' },
    });
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByText('No se pudo cargar la imagen.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Recargar' }));
    expect(onRefreshMedia).toHaveBeenCalled();
  });

  it('shows a file as a download with its name and size', () => {
    show({ type: 'file', text: 'Aquí va', media });
    const link = screen.getByRole('link', { name: 'Descargar informe.pdf' });
    expect(link.getAttribute('href')).toBe('https://files/x');
    expect(link.getAttribute('download')).toBe('informe.pdf');
    expect(link.textContent).toContain('2 KB');
    expect(screen.getByText('Aquí va')).toBeTruthy();
  });

  it('plays an audio and keeps its transcript hidden until asked for', () => {
    show({
      role: 'user',
      type: 'audio',
      text: 'Necesito ayuda con algo',
      media: { ...media, name: 'nota.webm', contentType: 'audio/webm', durationSeconds: 75 },
    });
    expect(screen.getByRole('button', { name: 'Reproducir' })).toBeTruthy();
    // The duration is known before the file loads.
    expect(screen.getByText('1:15')).toBeTruthy();
    expect(screen.queryByText(/Necesito ayuda/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Ver transcripción/ }));
    expect(screen.getByText(/Necesito ayuda con algo/)).toBeTruthy();
  });

  it('says so when a file has no URL', () => {
    show({ type: 'audio', media: { ...media, url: null } });
    expect(screen.getByText('El audio no está disponible.')).toBeTruthy();
  });
});

describe('MessageBubble: status', () => {
  it('shows a message that is going out, with the upload progress', () => {
    show(
      {
        role: 'user',
        status: 'sending',
        type: 'file',
        media: { key: '', url: null, name: 'a.pdf', contentType: 'application/pdf', size: 1 },
      },
      { progress: 0.4 }
    );
    expect(screen.getByText('Enviando…')).toBeTruthy();
    expect(
      screen.getByRole('progressbar', { name: 'Subiendo el archivo' }).getAttribute('aria-valuenow')
    ).toBe('40');
  });

  it('offers to retry a message that was never sent', () => {
    const { onRetry } = show({
      id: 'local-1',
      role: 'user',
      status: 'failed',
      error: 'Sin conexión',
    });
    expect(screen.getByText('Sin conexión')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ id: 'local-1' }));
  });

  it('says the agent could not answer a stored message, and offers to retry', () => {
    const { onRetry } = show({ id: 'real-1', role: 'user', status: 'failed' });
    expect(screen.getByText('El agente no pudo responder.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalled();
  });
});
