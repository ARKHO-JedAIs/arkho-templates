import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CAPABILITIES } from './services/attachments';
import type { Chat, ChatMessage, MessagesPage, UploadedAttachment } from './types';

const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

// The realtime channel: the test pushes events by hand.
let push: (type: string, payload: Record<string, unknown>) => void = () => undefined;
vi.mock('./realtime', () => ({
  hasRealtime: () => true,
  chatChannel: () => Promise.resolve('chat-user'),
  subscribe: (_channel: string, onEvent: (event: unknown) => void) => {
    push = (type, payload) => onEvent({ id: 'chat-user', type, payload });
    return () => undefined;
  },
}));

const service = vi.hoisted(() => ({
  fetchChats: vi.fn(),
  fetchMessages: vi.fn(),
  sendMessage: vi.fn(),
  deleteChat: vi.fn(),
  fetchCapabilities: vi.fn(),
  uploadAttachment: vi.fn(),
}));
vi.mock('./services/chatService', async original => ({
  ...(await original<typeof import('./services/chatService')>()),
  ...service,
  usingDemoData: false,
}));

const { ChatAuthError } = await import('./services/chatService');
const { ChatPage } = await import('./ChatPage');

const at = (minute: number) => `2026-12-03T10:${String(minute).padStart(2, '0')}:00.000Z`;

const chat = (chatId: string, title: string, minute: number, preview = 'algo'): Chat => ({
  chatId,
  title,
  updatedAt: at(minute),
  preview,
});

const message = (id: string, chatId: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  chatId,
  role: 'agent',
  type: 'text',
  text: id,
  createdAt: at(1),
  status: 'sent',
  ...extra,
});

const page = (messages: ChatMessage[]): MessagesPage => ({ messages, nextBefore: null });

beforeEach(() => {
  vi.clearAllMocks();
  URL.createObjectURL = () => 'blob:preview';
  URL.revokeObjectURL = () => undefined;
  service.fetchChats.mockResolvedValue([
    chat('c2', 'Ideas para un nombre', 20),
    chat('c1', 'Presupuesto', 10),
  ]);
  service.fetchMessages.mockImplementation(async (chatId: string) =>
    page(
      chatId === 'c2'
        ? [
            message('u1', 'c2', { role: 'user', text: 'Dame ideas', createdAt: at(18) }),
            message('a1', 'c2', { text: 'Claro, aquí van', createdAt: at(19) }),
          ]
        : [message('a0', 'c1', { text: 'Resumen del presupuesto' })]
    )
  );
  service.fetchCapabilities.mockResolvedValue(DEFAULT_CAPABILITIES);
  service.deleteChat.mockResolvedValue(undefined);
  service.sendMessage.mockImplementation(
    async ({
      chatId,
      text,
      attachments,
    }: {
      chatId: string;
      text: string;
      attachments: UploadedAttachment[];
    }) => {
      const first = attachments[0];
      return [
        message('stored-1', chatId, {
          role: 'user',
          text,
          type: first?.type ?? 'text',
          createdAt: at(30),
          ...(first
            ? {
                media: {
                  key: first.key,
                  url: null,
                  name: first.name,
                  contentType: first.contentType,
                  size: first.size,
                },
              }
            : {}),
        }),
      ];
    }
  );
});

const thread = () => within(screen.getByRole('region', { name: 'Conversación' }));

/** The "Nueva conversación" action of the list (an empty chat carries the same words as its title). */
const newChatButton = () =>
  within(screen.getByRole('complementary', { name: 'Conversaciones' }))
    .getAllByRole('button', { name: 'Nueva conversación' })
    .find(button => !button.hasAttribute('aria-current'))!;

const field = () => screen.findByLabelText('Mensaje');

async function type(text: string) {
  fireEvent.change(await field(), { target: { value: text } });
  fireEvent.keyDown(await field(), { key: 'Enter' });
}

describe('ChatPage: conversations', () => {
  beforeEach(() => window.localStorage.removeItem('chat.conversations.collapsed'));

  it('lists the conversations and opens the most recent one', async () => {
    render(<ChatPage />);
    expect(await screen.findByText('Claro, aquí van')).toBeTruthy();
    expect(screen.getByText('Dame ideas')).toBeTruthy();
    const list = screen.getByRole('complementary', { name: 'Conversaciones' });
    expect(within(list).getByText('Presupuesto')).toBeTruthy();
    expect(
      within(list).getByText('Ideas para un nombre').closest('button')?.getAttribute('aria-current')
    ).toBe('true');
  });

  it('folds the list of conversations, remembers it and offers a new chat from the header', async () => {
    window.localStorage.removeItem('chat.conversations.collapsed');
    const first = render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    expect(screen.getByRole('button', { name: 'Ocultar conversaciones' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Ocultar conversaciones' }));
    expect(
      screen.getByRole('complementary', { name: 'Conversaciones', hidden: true }).className
    ).toMatch(/(^| )hidden( |$)/);
    expect(thread().getByRole('button', { name: 'Nueva conversación' })).toBeTruthy();
    expect(window.localStorage.getItem('chat.conversations.collapsed')).toBe('true');

    first.unmount();
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    expect(screen.getByRole('button', { name: 'Mostrar conversaciones' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar conversaciones' }));
    expect(window.localStorage.getItem('chat.conversations.collapsed')).toBe('false');
    window.localStorage.removeItem('chat.conversations.collapsed');
  });

  it('opens another conversation and loads its history once', async () => {
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    fireEvent.click(screen.getByText('Presupuesto'));
    expect(await screen.findByText('Resumen del presupuesto')).toBeTruthy();
    fireEvent.click(screen.getByText('Ideas para un nombre'));
    expect(await screen.findByText('Claro, aquí van')).toBeTruthy();
    expect(service.fetchMessages.mock.calls.filter(call => call[0] === 'c1')).toHaveLength(1);
    expect(service.fetchMessages.mock.calls.filter(call => call[0] === 'c2')).toHaveLength(1);
  });

  it('starts with a new empty chat and a welcome when there are no conversations', async () => {
    service.fetchChats.mockResolvedValue([]);
    render(<ChatPage />);
    expect(await screen.findByText('¿En qué te puedo ayudar?')).toBeTruthy();
    expect(service.fetchMessages).not.toHaveBeenCalled();
    expect(screen.getAllByText('Nueva conversación').length).toBeGreaterThan(0);
  });

  it('offers ways in on an empty chat: a suggestion fills the box without sending it', async () => {
    service.fetchChats.mockResolvedValue([]);
    render(<ChatPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Generar contenido/ }));
    const box = (await field()) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe('Ayúdame a redactar un texto sobre: '));
    expect(service.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByText(/La IA puede cometer errores/)).toBeTruthy();
  });

  it('hides the suggestions that need files or images when the chat does not take them', async () => {
    service.fetchChats.mockResolvedValue([]);
    service.fetchCapabilities.mockResolvedValue({
      ...DEFAULT_CAPABILITIES,
      acceptedTypes: { image: [], file: [], audio: [] },
    });
    render(<ChatPage />);
    await screen.findByRole('button', { name: /Generar contenido/ });
    expect(screen.queryByRole('button', { name: /Analizar documentos/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Analizar imágenes/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Resolver preguntas/ })).toBeTruthy();
  });

  it('writes to a new conversation with an id of its own', async () => {
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    fireEvent.click(newChatButton());
    expect(await screen.findByText('¿En qué te puedo ayudar?')).toBeTruthy();
    await type('Primera pregunta');
    await waitFor(() => expect(service.sendMessage).toHaveBeenCalledTimes(1));
    const sent = service.sendMessage.mock.calls[0]![0];
    expect(sent.text).toBe('Primera pregunta');
    expect(sent.chatId).not.toBe('c1');
    expect(sent.chatId).not.toBe('c2');
    // Its title is its first words.
    const list = screen.getByRole('complementary', { name: 'Conversaciones' });
    expect(within(list).getAllByText('Primera pregunta').length).toBeGreaterThan(0);
    // No second empty chat is made while one is waiting.
    fireEvent.click(screen.getByText('Presupuesto'));
    fireEvent.click(newChatButton());
    fireEvent.click(newChatButton());
    // The action itself plus one single empty chat.
    expect(within(list).getAllByRole('button', { name: 'Nueva conversación' })).toHaveLength(2);
  });

  it('deletes a conversation after confirming, and moves to another', async () => {
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    fireEvent.click(
      screen.getByRole('button', { name: 'Eliminar la conversación Ideas para un nombre' })
    );
    expect(screen.getByText('¿Eliminar esta conversación?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(service.deleteChat).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('button', { name: 'Eliminar la conversación Ideas para un nombre' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    await waitFor(() => expect(service.deleteChat).toHaveBeenCalledWith('c2'));
    expect(await screen.findByText('Resumen del presupuesto')).toBeTruthy();
    const list = screen.getByRole('complementary', { name: 'Conversaciones' });
    expect(within(list).queryByText('Ideas para un nombre')).toBeNull();
  });

  it('keeps the conversation when it cannot be deleted', async () => {
    service.deleteChat.mockRejectedValue(new Error('No se pudo eliminar la conversación'));
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar la conversación Presupuesto' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    await waitFor(() => expect(service.deleteChat).toHaveBeenCalled());
    const list = screen.getByRole('complementary', { name: 'Conversaciones' });
    await waitFor(() => expect(within(list).getByText('Presupuesto')).toBeTruthy());
  });

  it('filters the list by title, ignoring accents', async () => {
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    fireEvent.change(screen.getByLabelText('Buscar conversación'), {
      target: { value: 'PRESUPUESTO' },
    });
    const list = screen.getByRole('complementary', { name: 'Conversaciones' });
    expect(within(list).queryByText('Ideas para un nombre')).toBeNull();
    fireEvent.change(screen.getByLabelText('Buscar conversación'), { target: { value: 'zzz' } });
    expect(screen.getByText('Ninguna conversación coincide con la búsqueda.')).toBeTruthy();
  });

  it('sends the user to sign in when the session expired', async () => {
    service.fetchChats.mockRejectedValue(new ChatAuthError('expired'));
    render(<ChatPage />);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/login' }));
  });

  it('shows the error of the list and retries', async () => {
    service.fetchChats.mockRejectedValueOnce(new Error('No se pudieron cargar tus conversaciones'));
    render(<ChatPage />);
    const alert = await screen.findAllByText('No se pudieron cargar tus conversaciones');
    expect(alert.length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'Reintentar' })[0]!);
    expect(await screen.findByText('Presupuesto')).toBeTruthy();
  });
});

describe('ChatPage: talking to the agent', () => {
  it('shows the message at once, then the stored one, waits for the agent and shows its answer', async () => {
    let finish: (value: ChatMessage[]) => void = () => undefined;
    service.sendMessage.mockImplementationOnce(
      () => new Promise<ChatMessage[]>(resolve => (finish = resolve))
    );
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    await type('¿Y otra más?');
    // Optimistic: visible and marked as going out.
    expect(await screen.findByText('¿Y otra más?')).toBeTruthy();
    expect(screen.getByText('Enviando…')).toBeTruthy();
    expect(((await field()) as HTMLTextAreaElement).value).toBe('');

    await act(async () =>
      finish([message('stored-9', 'c2', { role: 'user', text: '¿Y otra más?', createdAt: at(30) })])
    );
    await waitFor(() => expect(screen.queryByText('Enviando…')).toBeNull());
    expect(thread().getAllByText('¿Y otra más?')).toHaveLength(1);
    // The agent is working on it.
    expect(screen.getByRole('status', { name: 'El agente está escribiendo' })).toBeTruthy();

    act(() =>
      push('message', {
        chatId: 'c2',
        message: message('a-new', 'c2', { text: 'Otra idea **brillante**', createdAt: at(31) }),
      })
    );
    expect(await screen.findByText('brillante')).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'El agente está escribiendo' })).toBeNull();
  });

  it('shows the typing of the agent from the realtime event, only in its chat', async () => {
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    act(() => push('agent_typing', { chatId: 'c1' }));
    expect(screen.queryByRole('status', { name: 'El agente está escribiendo' })).toBeNull();
    act(() => push('agent_typing', { chatId: 'c2' }));
    expect(screen.getByRole('status', { name: 'El agente está escribiendo' })).toBeTruthy();
  });

  it('does not show twice a message that arrives by event and by response', async () => {
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    await type('Una vez');
    await waitFor(() => expect(service.sendMessage).toHaveBeenCalled());
    act(() =>
      push('message', {
        chatId: 'c2',
        message: message('stored-1', 'c2', { role: 'user', text: 'Una vez', createdAt: at(30) }),
      })
    );
    await waitFor(() => expect(thread().getAllByText('Una vez')).toHaveLength(1));
  });

  it('marks a message the agent could not answer and sends it again on retry', async () => {
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    await type('Esto falla');
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'El agente está escribiendo' })).toBeTruthy()
    );
    act(() =>
      push('message_failed', {
        chatId: 'c2',
        messageId: 'stored-1',
        reason: 'No pude responder ahora.',
      })
    );
    expect(await screen.findByText('No pude responder ahora.')).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'El agente está escribiendo' })).toBeNull();

    service.sendMessage.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(service.sendMessage).toHaveBeenCalledTimes(1));
    expect(service.sendMessage.mock.calls[0]![0]).toMatchObject({
      chatId: 'c2',
      text: 'Esto falla',
    });
    await waitFor(() => expect(screen.queryByText('No pude responder ahora.')).toBeNull());
  });

  it('keeps a message that could not be sent, says why, and retries it', async () => {
    service.sendMessage.mockRejectedValueOnce(
      new Error('No pudimos conectarnos. Revisa tu conexión.')
    );
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    await type('Sin red');
    expect(await screen.findByText('No pudimos conectarnos. Revisa tu conexión.')).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'El agente está escribiendo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(service.sendMessage).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText('No pudimos conectarnos. Revisa tu conexión.')).toBeNull()
    );
    expect(thread().getAllByText('Sin red')).toHaveLength(1);
  });

  it('shows the error of a conversation that cannot be loaded and retries', async () => {
    service.fetchMessages.mockRejectedValueOnce(new Error('No se pudo cargar la conversación'));
    render(<ChatPage />);
    expect(await screen.findByText('No se pudo cargar la conversación')).toBeTruthy();
    const alert = screen.getByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Claro, aquí van')).toBeTruthy();
  });
});

describe('ChatPage: files', () => {
  const pick = async (files: File[]) => {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files } });
  };

  it('uploads a picked image and sends it with the comment', async () => {
    service.uploadAttachment.mockImplementation(async (_chatId, pending) => ({
      key: 'uploads/u/c2/foto.png',
      type: pending.type,
      name: pending.name,
      contentType: pending.contentType,
      size: pending.size,
    }));
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    await pick([new File(['png'], 'foto.png', { type: 'image/png' })]);
    expect(await screen.findByText('foto.png')).toBeTruthy();
    fireEvent.change(await field(), { target: { value: 'Mira esta foto' } });
    fireEvent.keyDown(await field(), { key: 'Enter' });

    await waitFor(() => expect(service.sendMessage).toHaveBeenCalledTimes(1));
    expect(service.uploadAttachment.mock.calls[0]![0]).toBe('c2');
    expect(service.sendMessage.mock.calls[0]![0]).toMatchObject({
      chatId: 'c2',
      text: 'Mira esta foto',
      attachments: [{ key: 'uploads/u/c2/foto.png', type: 'image', name: 'foto.png' }],
    });
    // The tray empties and the message shows the picture.
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Archivos por enviar' })).toBeNull()
    );
    expect(await screen.findByAltText('Mira esta foto')).toBeTruthy();
  });

  it('does not take a file the backend does not accept, and says why', async () => {
    const { toast } = await import('sonner');
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    await pick([new File(['x'], 'virus.exe', { type: 'application/x-msdownload' })]);
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('no se puede enviar'));
    expect(screen.queryByRole('list', { name: 'Archivos por enviar' })).toBeNull();
  });

  it('keeps the uploaded files when the send fails, so the retry does not upload again', async () => {
    service.uploadAttachment.mockImplementation(async (_chatId, pending) => ({
      key: 'k1',
      type: pending.type,
      name: pending.name,
      contentType: pending.contentType,
      size: pending.size,
    }));
    service.sendMessage.mockRejectedValueOnce(new Error('No se pudo enviar el mensaje'));
    render(<ChatPage />);
    await screen.findByText('Claro, aquí van');
    await pick([new File(['pdf'], 'informe.pdf', { type: 'application/pdf' })]);
    await screen.findByText('informe.pdf');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByText('No se pudo enviar el mensaje')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(service.sendMessage).toHaveBeenCalledTimes(2));
    expect(service.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(service.sendMessage.mock.calls[1]![0].attachments).toHaveLength(1);
  });

  it('shows an image of the agent and a file to download', async () => {
    service.fetchMessages.mockResolvedValue(
      page([
        message('img', 'c2', {
          type: 'image',
          text: 'Aquí tienes',
          media: {
            key: 'k',
            url: 'https://f/i.png',
            name: 'i.png',
            contentType: 'image/png',
            size: 5,
          },
        }),
        message('doc', 'c2', {
          type: 'file',
          text: '',
          createdAt: at(2),
          media: {
            key: 'k2',
            url: 'https://f/d.pdf',
            name: 'guia.pdf',
            contentType: 'application/pdf',
            size: 900,
          },
        }),
      ])
    );
    render(<ChatPage />);
    expect(await screen.findByAltText('Aquí tienes')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Descargar guia.pdf' })).toBeTruthy();
  });
});
