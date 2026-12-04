import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The demo bus is only used under mock auth.
vi.mock('@/lib/auth/session', () => ({
  isMockAuth: true,
  getIdToken: () => Promise.resolve(null),
}));

import { DEMO_USER_CHANNEL, subscribe, type RealtimeEvent } from '../realtime';
import type { PendingAttachment } from '../types';
import { mockChat } from './mockChat';

/** Lets the demo's simulated latency and agent timers run. */
const settle = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function listen() {
  const events: RealtimeEvent[] = [];
  const stop = subscribe(DEMO_USER_CHANNEL, event => events.push(event));
  return { events, stop: () => stop?.() };
}

describe('mockChat', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockChat.reset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists three demo chats, the most recent first', async () => {
    const pending = mockChat.chats();
    await settle(400);
    const chats = await pending;
    expect(chats).toHaveLength(3);
    expect([...chats].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))).toEqual(chats);
  });

  it('has a showcase chat with every kind of message', async () => {
    const pending = mockChat.messages('demo-showcase');
    await settle(400);
    const { messages, nextBefore } = await pending;
    expect(nextBefore).toBeNull();
    const kinds = new Set(messages.map(message => message.type));
    expect(kinds).toEqual(new Set(['text', 'image', 'audio', 'file']));
    expect(messages.some(message => message.role === 'agent' && message.type === 'audio')).toBe(
      true
    );
  });

  it('stores what the user sends and answers with typing, then a message', async () => {
    const { events, stop } = await listen();
    const sending = mockChat.send({ chatId: 'new-chat', text: 'hola', attachments: [] });
    await settle(400);
    const stored = await sending;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ role: 'user', type: 'text', text: 'hola', status: 'sent' });

    await settle(4000);
    expect(events.map(event => event.type)).toEqual(['agent_typing', 'message']);
    expect(events[0]!.payload).toEqual({ chatId: 'new-chat' });
    expect((events[1]!.payload as { message: { role: string } }).message.role).toBe('agent');
    stop();
  });

  it('names a new chat from its first message', async () => {
    const sending = mockChat.send({
      chatId: 'fresh',
      text: 'Consulta sobre precios',
      attachments: [],
    });
    await settle(400);
    await sending;
    const listing = mockChat.chats();
    await settle(400);
    const chats = await listing;
    expect(chats.find(chat => chat.chatId === 'fresh')?.title).toBe('Consulta sobre precios');
  });

  it('answers a voice note with its transcript and an audio reply', async () => {
    const { events, stop } = await listen();
    const pending: PendingAttachment = {
      id: 'p1',
      file: new Blob(['x'], { type: 'audio/webm' }),
      name: 'nota.webm',
      contentType: 'audio/webm',
      size: 1,
      type: 'audio',
      previewUrl: null,
      durationSeconds: 3,
    };
    URL.createObjectURL = () => 'blob:voice';
    const uploading = mockChat.upload('c', pending);
    await settle(600);
    const uploaded = await uploading;
    const sending = mockChat.send({ chatId: 'c', text: '', attachments: [uploaded] });
    await settle(400);
    const [stored] = await sending;
    expect(stored).toMatchObject({ type: 'audio', text: '' });

    await settle(6000);
    const messages = events
      .filter(event => event.type === 'message')
      .map(
        event =>
          (event.payload as { message: { role: string; type: string; text: string } }).message
      );
    // The user's audio again with its transcript, then the agent's text and its audio.
    expect(messages[0]).toMatchObject({ role: 'user', type: 'audio' });
    expect(messages[0]!.text).not.toBe('');
    expect(messages.slice(1).map(message => message.type)).toEqual(['text', 'audio']);
    stop();
  });

  it('fails once on "error" and works when the same text is sent again', async () => {
    const { events, stop } = await listen();
    const first = mockChat.send({ chatId: 'c', text: 'quiero un error', attachments: [] });
    await settle(400);
    const [stored] = await first;
    await settle(4000);
    expect(events.map(event => event.type)).toEqual(['agent_typing', 'message_failed']);
    expect(events[1]!.payload).toMatchObject({ chatId: 'c', messageId: stored!.id });

    events.length = 0;
    const second = mockChat.send({ chatId: 'c', text: 'quiero un error', attachments: [] });
    await settle(400);
    await second;
    await settle(4000);
    expect(events.map(event => event.type)).toEqual(['agent_typing', 'message']);
    stop();
  });

  it('deletes a chat', async () => {
    const first = mockChat.chats();
    await settle(400);
    await first;
    const removing = mockChat.remove('demo-second');
    await settle(400);
    await removing;
    const listing = mockChat.chats();
    await settle(400);
    expect((await listing).some(chat => chat.chatId === 'demo-second')).toBe(false);
  });
});
