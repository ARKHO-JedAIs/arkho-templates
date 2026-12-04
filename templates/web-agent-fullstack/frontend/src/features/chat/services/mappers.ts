import type {
  Chat,
  ChatCapabilities,
  ChatEvent,
  ChatMessage,
  MessageMedia,
  MessageType,
} from '../types';
import { DEFAULT_CAPABILITIES } from './attachments';

/** What a chat is called until the backend names it from the first message. */
export const NEW_CHAT_TITLE = 'Nueva conversación';

/**
 * The backend's JSON as the screens use it. Every field is checked on arrival:
 * an item that does not look like a message is dropped, never shown half-built.
 */

type Raw = Record<string, unknown>;

const isRecord = (value: unknown): value is Raw =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const count = (value: unknown): number => (typeof value === 'number' && value >= 0 ? value : 0);

const TYPES: MessageType[] = ['text', 'image', 'file', 'audio'];

function toMedia(raw: unknown): MessageMedia | undefined {
  if (!isRecord(raw)) return undefined;
  const duration = typeof raw.durationSeconds === 'number' ? raw.durationSeconds : undefined;
  return {
    key: text(raw.key),
    url: text(raw.url) || null,
    name: text(raw.name),
    contentType: text(raw.contentType),
    size: count(raw.size),
    ...(duration !== undefined ? { durationSeconds: duration } : {}),
  };
}

export function toChatMessage(raw: unknown): ChatMessage | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id);
  const chatId = text(raw.chatId);
  const createdAt = text(raw.createdAt);
  if (!id || !chatId || !createdAt) return null;
  const role = raw.role === 'agent' ? 'agent' : raw.role === 'user' ? 'user' : null;
  if (!role) return null;
  const type = TYPES.find(item => item === raw.type) ?? 'text';
  const media = toMedia(raw.media);
  return {
    id,
    chatId,
    role,
    type,
    text: text(raw.text),
    ...(media ? { media } : {}),
    createdAt,
    status: raw.status === 'failed' ? 'failed' : 'sent',
    ...(text(raw.error) ? { error: text(raw.error) } : {}),
  };
}

/** A row of `GET /chat/conversations`: `{ id, title, lastMessage, lastMessageAt }`. */
export function toChat(raw: unknown): Chat | null {
  if (!isRecord(raw)) return null;
  const chatId = text(raw.id);
  if (!chatId) return null;
  return {
    chatId,
    title: text(raw.title) || NEW_CHAT_TITLE,
    updatedAt: text(raw.lastMessageAt) || new Date(0).toISOString(),
    preview: text(raw.lastMessage).replace(/\s+/g, ' ').slice(0, 120),
  };
}

// An empty list is an answer: that kind of file is not offered.
const stringList = (value: unknown, fallback: string[]): string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string')
    ? (value as string[])
    : fallback;
const positive = (value: unknown, fallback: number): number =>
  typeof value === 'number' && value > 0 ? value : fallback;

export function toCapabilities(raw: unknown): ChatCapabilities {
  const base = DEFAULT_CAPABILITIES;
  if (!isRecord(raw)) return base;
  const accepted = isRecord(raw.acceptedTypes) ? raw.acceptedTypes : {};
  return {
    voiceReplies: raw.voiceReplies === true,
    voiceNotes: raw.voiceNotes === true,
    maxAudioSeconds: positive(raw.maxAudioSeconds, base.maxAudioSeconds),
    maxAudioBytes: positive(raw.maxAudioBytes, base.maxAudioBytes),
    maxImageBytes: positive(raw.maxImageBytes, base.maxImageBytes),
    maxFileBytes: positive(raw.maxFileBytes, base.maxFileBytes),
    acceptedTypes: {
      image: stringList(accepted.image, base.acceptedTypes.image),
      file: stringList(accepted.file, base.acceptedTypes.file),
      audio: stringList(accepted.audio, base.acceptedTypes.audio),
    },
  };
}

/** A realtime event, or null when it is not one the chat knows. */
export function toChatEvent(type: string, payload: Raw | null): ChatEvent | null {
  if (!payload) return null;
  if (type === 'agent_typing') {
    const chatId = text(payload.chatId);
    return chatId ? { type, chatId } : null;
  }
  if (type === 'message') {
    // The payload is the message itself or wraps it.
    const message = toChatMessage(isRecord(payload.message) ? payload.message : payload);
    return message ? { type, message } : null;
  }
  if (type === 'message_failed') {
    const chatId = text(payload.chatId);
    if (!chatId) return null;
    return {
      type,
      chatId,
      messageId: text(payload.messageId) || null,
      ...(text(payload.reason) ? { reason: text(payload.reason) } : {}),
    };
  }
  return null;
}

/** Messages by creation time; the same id keeps the newest version of it. */
export function mergeMessages(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(existing.map(message => [message.id, message]));
  for (const message of incoming) {
    const previous = byId.get(message.id);
    // A local copy that already carries a file keeps its local URL until the signed one arrives.
    byId.set(
      message.id,
      previous?.media?.url && message.media && !message.media.url
        ? { ...message, media: { ...message.media, url: previous.media.url } }
        : message
    );
  }
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** One message the backend stores for a send: a text, or a file with or without a caption. */
export interface MessagePart<T> {
  text: string;
  attachment: T | null;
}

/**
 * How a send is split, the way the backend stores it: one message per attachment,
 * the text as the caption of the first one that is not audio; with none, or for
 * audio, the text is a message of its own that comes first.
 */
export function splitSend<T extends { type: string }>(
  text: string,
  attachments: T[]
): MessagePart<T>[] {
  const captioned = attachments.findIndex(item => item.type !== 'audio');
  const parts: MessagePart<T>[] = [];
  if (text && captioned < 0) parts.push({ text, attachment: null });
  attachments.forEach((attachment, index) =>
    parts.push({ text: index === captioned ? text : '', attachment })
  );
  return parts;
}

/** A message shown before the backend stored it. */
export const isLocal = (message: Pick<ChatMessage, 'id'>) => message.id.startsWith('local-');

/** What the chats list shows of a message. */
export function previewOf(message: Pick<ChatMessage, 'type' | 'text' | 'role'>): string {
  const body = message.text.trim().replace(/\s+/g, ' ');
  if (body) return body.slice(0, 120);
  if (message.type === 'image') return 'Imagen';
  if (message.type === 'audio') return 'Audio';
  if (message.type === 'file') return 'Archivo';
  return '';
}

/** A title from the first words of the first message, as the backend makes it. */
export function titleFrom(textValue: string): string {
  const clean = textValue.trim().replace(/\s+/g, ' ');
  if (!clean) return NEW_CHAT_TITLE;
  return clean.length > 60 ? `${clean.slice(0, 60).trimEnd()}…` : clean;
}
