import { describe, expect, it } from 'vitest';
import {
  isLocal,
  mergeMessages,
  previewOf,
  splitSend,
  titleFrom,
  toCapabilities,
  toChat,
  toChatEvent,
  toChatMessage,
} from './mappers';
import { DEFAULT_CAPABILITIES } from './attachments';
import type { ChatMessage } from '../types';

const raw = {
  id: 'm1',
  chatId: 'c1',
  role: 'agent',
  type: 'text',
  text: 'Hola',
  createdAt: '2026-12-03T10:00:00.000Z',
  status: 'sent',
};

const message = (id: string, createdAt: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  chatId: 'c1',
  role: 'user',
  type: 'text',
  text: id,
  createdAt,
  status: 'sent',
  ...extra,
});

describe('toChatMessage', () => {
  it('reads a stored message', () => {
    expect(toChatMessage(raw)).toEqual({
      id: 'm1',
      chatId: 'c1',
      role: 'agent',
      type: 'text',
      text: 'Hola',
      createdAt: '2026-12-03T10:00:00.000Z',
      status: 'sent',
    });
  });

  it('reads the media of a file, with its duration only when it has one', () => {
    const audio = toChatMessage({
      ...raw,
      type: 'audio',
      media: {
        key: 'k',
        url: 'https://x/a.mp3',
        name: 'a.mp3',
        contentType: 'audio/mpeg',
        size: 10,
        durationSeconds: 4,
      },
    });
    expect(audio?.media).toEqual({
      key: 'k',
      url: 'https://x/a.mp3',
      name: 'a.mp3',
      contentType: 'audio/mpeg',
      size: 10,
      durationSeconds: 4,
    });
    const file = toChatMessage({ ...raw, type: 'file', media: { key: 'k', name: 'a.pdf' } });
    expect(file?.media?.url).toBeNull();
    expect(file?.media).not.toHaveProperty('durationSeconds');
  });

  it('keeps a failed status and drops what is not a message', () => {
    expect(toChatMessage({ ...raw, status: 'failed' })?.status).toBe('failed');
    expect(toChatMessage({ ...raw, role: 'bot' })).toBeNull();
    expect(toChatMessage({ ...raw, id: '' })).toBeNull();
    expect(toChatMessage(null)).toBeNull();
    expect(toChatMessage('text')).toBeNull();
  });
});

describe('toChat', () => {
  it('reads a row of the conversations list', () => {
    expect(
      toChat({
        id: 'c1',
        title: 'Hola',
        lastMessage: 'Qué  tal\nhoy',
        lastMessageAt: '2026-12-03T10:00:00.000Z',
      })
    ).toEqual({
      chatId: 'c1',
      title: 'Hola',
      updatedAt: '2026-12-03T10:00:00.000Z',
      preview: 'Qué tal hoy',
    });
    expect(toChat({ title: 'x' })).toBeNull();
    expect(toChat({ id: 'c2' })?.title).toBe('Nueva conversación');
  });
});

describe('toCapabilities', () => {
  it('uses the defaults without an answer', () => {
    expect(toCapabilities(null)).toEqual(DEFAULT_CAPABILITIES);
  });

  it('follows the backend, an empty list meaning not offered', () => {
    const capabilities = toCapabilities({
      voiceReplies: true,
      voiceNotes: false,
      maxAudioSeconds: 30,
      maxFileBytes: 1000,
      acceptedTypes: { image: [], file: ['application/pdf'], audio: ['audio/webm'] },
    });
    expect(capabilities.voiceReplies).toBe(true);
    expect(capabilities.voiceNotes).toBe(false);
    expect(capabilities.maxAudioSeconds).toBe(30);
    expect(capabilities.maxFileBytes).toBe(1000);
    expect(capabilities.maxImageBytes).toBe(DEFAULT_CAPABILITIES.maxImageBytes);
    expect(capabilities.acceptedTypes).toEqual({
      image: [],
      file: ['application/pdf'],
      audio: ['audio/webm'],
    });
  });
});

describe('toChatEvent', () => {
  it('reads the three realtime events', () => {
    expect(toChatEvent('agent_typing', { chatId: 'c1' })).toEqual({
      type: 'agent_typing',
      chatId: 'c1',
    });
    expect(toChatEvent('message', { chatId: 'c1', message: raw })).toMatchObject({
      type: 'message',
      message: { id: 'm1' },
    });
    expect(
      toChatEvent('message_failed', { chatId: 'c1', messageId: 'm1', reason: 'No pude' })
    ).toEqual({ type: 'message_failed', chatId: 'c1', messageId: 'm1', reason: 'No pude' });
  });

  it('ignores what it does not know or cannot read', () => {
    expect(toChatEvent('other', { chatId: 'c1' })).toBeNull();
    expect(toChatEvent('message', { chatId: 'c1', message: { id: 'x' } })).toBeNull();
    expect(toChatEvent('agent_typing', null)).toBeNull();
  });
});

describe('mergeMessages', () => {
  it('orders by time and keeps the newest version of a message', () => {
    const merged = mergeMessages(
      [message('b', '2026-12-03T10:02:00.000Z'), message('a', '2026-12-03T10:01:00.000Z')],
      [
        message('b', '2026-12-03T10:02:00.000Z', { text: 'edited' }),
        message('c', '2026-12-03T10:03:00.000Z'),
      ]
    );
    expect(merged.map(item => item.id)).toEqual(['a', 'b', 'c']);
    expect(merged[1]!.text).toBe('edited');
  });

  it('keeps the local file URL until the signed one arrives', () => {
    const media = { key: 'k', name: 'a.png', contentType: 'image/png', size: 1 };
    const merged = mergeMessages(
      [
        message('m', '2026-12-03T10:00:00.000Z', {
          type: 'image',
          media: { ...media, url: 'blob:local' },
        }),
      ],
      [message('m', '2026-12-03T10:00:00.000Z', { type: 'image', media: { ...media, url: null } })]
    );
    expect(merged[0]!.media?.url).toBe('blob:local');
  });
});

describe('splitSend', () => {
  const photo = { type: 'image', name: 'a' };
  const voice = { type: 'audio', name: 'b' };

  it('is a single text message without files', () => {
    expect(splitSend('hola', [])).toEqual([{ text: 'hola', attachment: null }]);
  });

  it('puts the text as the caption of the first file that is not audio', () => {
    expect(splitSend('mira', [photo, voice])).toEqual([
      { text: 'mira', attachment: photo },
      { text: '', attachment: voice },
    ]);
  });

  it('makes the text a message of its own, first, when only audio goes with it', () => {
    expect(splitSend('hola', [voice])).toEqual([
      { text: 'hola', attachment: null },
      { text: '', attachment: voice },
    ]);
  });

  it('does not make a message out of an empty text', () => {
    expect(splitSend('', [voice])).toEqual([{ text: '', attachment: voice }]);
  });
});

describe('small helpers', () => {
  it('previews a message by its text or its kind', () => {
    expect(previewOf({ type: 'text', text: '  hola   mundo ', role: 'user' })).toBe('hola mundo');
    expect(previewOf({ type: 'image', text: '', role: 'user' })).toBe('Imagen');
    expect(previewOf({ type: 'audio', text: '', role: 'agent' })).toBe('Audio');
    expect(previewOf({ type: 'file', text: '', role: 'agent' })).toBe('Archivo');
  });

  it('titles a chat with its first words, cut at 60 characters', () => {
    expect(titleFrom('  Hola  ')).toBe('Hola');
    expect(titleFrom('')).toBe('Nueva conversación');
    expect(titleFrom('x'.repeat(80))).toBe(`${'x'.repeat(60)}…`);
  });

  it('knows a message that was not stored yet', () => {
    expect(isLocal({ id: 'local-1' })).toBe(true);
    expect(isLocal({ id: 'abc' })).toBe(false);
  });
});
