import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { toChatMessage } from '../services/mappers';
import type { ChatMessage } from '../types';
import { ChatThread } from './ChatThread';

const at = (seconds: number) => new Date(Date.UTC(2026, 9, 1, 10, 0, seconds)).toISOString();

const message = (seconds: number, fields: Record<string, unknown>): ChatMessage =>
  toChatMessage({
    phone: '56911111111',
    date: at(seconds),
    direction: 'inbound',
    message_id: `wamid.${seconds}`,
    ...fields,
  })!;

const messages: ChatMessage[] = [
  message(1, { type: 'request_welcome', message: '[Abrió el chat]' }),
  message(2, {
    type: 'text',
    message: 'Vi el anuncio',
    referral: { source_type: 'ad', headline: 'Oferta' },
  }),
  message(3, {
    type: 'image',
    message: '[Imagen] foto',
    media: { url: 'https://example.com/a.jpg', mimeType: 'image/jpeg', caption: 'foto' },
    reaction: { emoji: '👍' },
  }),
  message(4, { type: 'text', message: 'Respuesta', direction: 'outbound', reply_to: 'wamid.3' }),
  message(5, {
    type: 'document',
    media: { url: 'https://example.com/a.pdf', mimeType: 'application/pdf', filename: 'a.pdf' },
  }),
  message(6, { type: 'video', media: { mimeType: 'video/mp4', error: 'download_failed' } }),
  message(7, { type: 'location', payload: { latitude: -33.4, longitude: -70.6, name: 'Oficina' } }),
  message(8, { type: 'contacts', payload: { contacts: [{ name: 'Ana', phones: ['+569'] }] } }),
  message(9, { type: 'button_reply', message: 'Sí', payload: { id: 'yes', title: 'Sí' } }),
  message(10, {
    type: 'nfm_reply',
    payload: { body: 'Sent', response: { comuna: 'Providencia' } },
  }),
  message(11, {
    type: 'order',
    payload: {
      items: [{ product_retailer_id: 'SKU-1', quantity: 2, item_price: 10, currency: 'CLP' }],
    },
  }),
  message(12, { type: 'system', message: 'Cambió su número' }),
  message(13, { type: 'unsupported', message: '[Tipo de mensaje no soportado]' }),
  message(14, {
    type: 'interactive',
    direction: 'outbound',
    message: '¿Qué área quieres ver? [Alimento] [Todas las áreas]',
  }),
];

describe('ChatThread message types', () => {
  it('renders every type', () => {
    render(<ChatThread messages={messages} />);
    expect(screen.getByText('El contacto abrió el chat por primera vez.')).toBeInTheDocument();
    expect(screen.getByText(/Desde anuncio/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Reacción: 👍' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Ver la imagen en tamaño completo' })
    ).toBeInTheDocument();
    // The quoted block shows the caption of the image it answers.
    expect(screen.getAllByText('foto').length).toBeGreaterThan(1);
    expect(screen.getByRole('link', { name: 'Descargar a.pdf' })).toBeInTheDocument();
    expect(screen.getByText('No se pudo descargar el archivo de WhatsApp.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Abrir en Google Maps/ })).toHaveAttribute(
      'href',
      'https://www.google.com/maps/search/?api=1&query=-33.4,-70.6'
    );
    expect(screen.getByText('Ana')).toBeInTheDocument();
    expect(screen.getByText('Respuesta a botón')).toBeInTheDocument();
    expect(screen.getByText('Providencia')).toBeInTheDocument();
    expect(screen.getByText(/SKU-1/)).toBeInTheDocument();
    expect(screen.getByText('Cambió su número')).toBeInTheDocument();
    expect(screen.getByText('Tipo de mensaje no soportado')).toBeInTheDocument();
    // Our message with buttons or a list: its body, and each title under it.
    expect(screen.getByText('¿Qué área quieres ver?')).toBeInTheDocument();
    expect(screen.getByText('Todas las áreas')).toBeInTheDocument();
    expect(screen.getAllByText('Tipo de mensaje no soportado')).toHaveLength(1);
  });

  it('draws takeover notices centered, with who and when', () => {
    const notice = (seconds: number, kind: string, by: string) =>
      message(seconds, { direction: 'internal', type: 'event', payload: { kind, by } });
    render(
      <ChatThread
        messages={[notice(20, 'human_takeover', 'Ana'), notice(30, 'assistant_resumed', 'Ana')]}
      />
    );
    expect(screen.getByText(/^Ana tomó la conversación · /)).toBeInTheDocument();
    expect(screen.getByText(/^El Agente IA retomó la conversación · /)).toBeInTheDocument();
  });

  it('asks for fresh URLs once when a file fails to load', () => {
    const onMediaExpired = vi.fn();
    render(<ChatThread messages={[messages[2]!]} onMediaExpired={onMediaExpired} />);
    fireEvent.error(screen.getAllByRole('img', { name: 'foto' })[0]!);
    expect(onMediaExpired).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Actualizando el enlace del archivo…')).toBeInTheDocument();
  });

  it('draws a sticker without a bubble behind it', () => {
    const sticker = message(50, {
      type: 'sticker',
      message: '[Sticker]',
      media: { url: 'https://example.com/s.webp', mimeType: 'image/webp' },
    });
    const text = message(51, { type: 'text', message: 'hola' });
    render(<ChatThread messages={[sticker, text]} />);
    const stickerBubble = screen
      .getByRole('img', { name: 'Sticker' })
      .closest('div.relative.rounded-2xl');
    expect(stickerBubble).toHaveClass('bg-transparent');
    expect(stickerBubble).not.toHaveClass('bg-card', 'shadow-sm');
    const textBubble = screen.getByText('hola').closest('div.relative.rounded-2xl');
    expect(textBubble).toHaveClass('bg-card', 'shadow-sm');
  });

  it('shows the template message itself, not just its name', () => {
    const sent = message(40, {
      type: 'template',
      direction: 'outbound',
      message: 'Hola, bienvenido.',
      template: 'saludo_inicial',
      language: 'es',
    });
    render(<ChatThread messages={[sent]} />);
    expect(screen.getByText('Hola, bienvenido.')).toBeInTheDocument();
    expect(screen.getByText('PLANTILLA · saludo_inicial')).toBeInTheDocument();
  });

  it('falls back to the old "name (language)" format for messages stored before the fix', () => {
    // Pre-fix messages already carried `template`, just never `language` - the
    // field whose absence is what the bubble actually keys the fallback off.
    const sent = message(41, {
      type: 'template',
      direction: 'outbound',
      message: 'recordatorio_cita (es): Diego, jueves 10:00',
      template: 'recordatorio_cita',
    });
    render(<ChatThread messages={[sent]} />);
    expect(screen.getByText('Diego, jueves 10:00')).toBeInTheDocument();
    expect(screen.getByText('PLANTILLA · recordatorio_cita')).toBeInTheDocument();
  });
});

describe('ChatThread inbox notices', () => {
  const notice = (kind: string, by: string, text = '') =>
    message(60, { type: 'event', direction: 'internal', message: text, payload: { kind, by } });

  it('draws a taken conversation with the agent still answering', () => {
    render(<ChatThread messages={[notice('conversation_taken', 'ana@example.com')]} />);
    expect(
      screen.getByText(/ana@example.com tomó la conversación; el Agente IA sigue respondiendo/)
    ).toBeInTheDocument();
  });

  it('draws a released conversation', () => {
    render(<ChatThread messages={[notice('conversation_released', 'ana@example.com')]} />);
    expect(screen.getByText(/ana@example.com soltó la conversación/)).toBeInTheDocument();
  });

  it('shows the provided text of a customer choice and a generic one for unknown kinds', () => {
    render(
      <ChatThread
        messages={[
          notice('choice_asked', '', 'Se le preguntó al cliente'),
          notice('choice_made', '', 'El cliente eligió una persona'),
          notice('something_new', '', 'Aviso nuevo'),
        ]}
      />
    );
    expect(screen.getByText(/Se le preguntó al cliente/)).toBeInTheDocument();
    expect(screen.getByText(/El cliente eligió una persona/)).toBeInTheDocument();
    expect(screen.getByText(/Aviso nuevo/)).toBeInTheDocument();
  });
});

describe('ChatThread: pressable options', () => {
  const withOptions = message(20, {
    type: 'interactive',
    direction: 'outbound',
    message: '¿Seguimos? [Asistente] [Persona]',
    button_options: [
      { id: 'choose_assistant', title: 'Asistente' },
      { id: 'choose_person', title: 'Persona' },
    ],
  });
  const plainOld = message(21, {
    type: 'interactive',
    direction: 'outbound',
    message: '¿Qué prefieres? [Catálogo]',
  });

  it('makes each option a button that reports the press', () => {
    const onPressOption = vi.fn();
    render(<ChatThread messages={[withOptions]} onPressOption={onPressOption} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pulsar «Persona»' }));
    expect(onPressOption).toHaveBeenCalledWith(withOptions, {
      id: 'choose_person',
      title: 'Persona',
    });
  });

  it('keeps messages without options as plain titles', () => {
    render(<ChatThread messages={[plainOld]} onPressOption={vi.fn()} />);
    expect(screen.getByText('Catálogo')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pulsar/ })).toBeNull();
  });

  it('disables the options and explains why when the 24 h window is closed', () => {
    const onPressOption = vi.fn();
    render(
      <ChatThread messages={[withOptions]} onPressOption={onPressOption} windowOpen={false} />
    );
    const button = screen.getByRole('button', { name: 'Pulsar «Asistente»' });
    expect(button).toBeDisabled();
    expect(screen.getByText(/Requiere plantilla/)).toBeInTheDocument();
    fireEvent.click(button);
    expect(onPressOption).not.toHaveBeenCalled();
  });

  it('shows the pressed option loading and disables the rest of its message', () => {
    render(
      <ChatThread
        messages={[withOptions]}
        onPressOption={vi.fn()}
        pressing={{ messageId: withOptions.id, optionId: 'choose_person' }}
      />
    );
    expect(screen.getByRole('button', { name: 'Pulsar «Persona»' })).toHaveAttribute(
      'aria-busy',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Pulsar «Asistente»' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Pulsar «Persona»' })).toBeDisabled();
  });

  it('draws the notice of a press from the web with its text', () => {
    const notice = message(22, {
      direction: 'internal',
      type: 'event',
      message: 'ana@example.com pulsó «Persona» en nombre del cliente',
      payload: { kind: 'button_pressed_web', by: 'ana@example.com' },
    });
    render(<ChatThread messages={[notice]} />);
    expect(screen.getByText(/pulsó «Persona» en nombre del cliente/)).toBeInTheDocument();
  });
});
