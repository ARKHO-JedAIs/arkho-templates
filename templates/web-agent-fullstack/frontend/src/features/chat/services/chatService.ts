import { fetchOrFail, friendlyError, NETWORK_ERROR } from '@/lib/apiErrors';
import { parseJsonBody } from '@/lib/apiFetch';
import { authHeaders, isMockAuth } from '@/lib/auth/session';
import type {
  Chat,
  ChatCapabilities,
  ChatMessage,
  MessagesPage,
  PendingAttachment,
  UploadedAttachment,
} from '../types';
import { DEFAULT_CAPABILITIES } from './attachments';
import { toCapabilities, toChat, toChatMessage } from './mappers';
import { mockChat } from './mockChat';

/** Thrown when the backend rejects the request because the session expired. */
export class ChatAuthError extends Error {}

/**
 * The chat API of the backend (see `docs/CHAT_API.md`), or the in-memory demo.
 *
 * Under mock auth there is no token the API would accept, so the chat runs on
 * demo data instead: every screen can be tried with no backend at all.
 */
export const usingDemoData = isMockAuth;

const BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');

interface ApiBody<T> {
  data?: T;
  error?: { message?: string; code?: string };
}

async function request<T>(path: string, init: RequestInit, failure: string): Promise<T> {
  if (!BASE_URL) throw new Error('VITE_API_BASE_URL no está configurada.');
  const response = await fetchOrFail(`${BASE_URL}${path}`, {
    ...init,
    headers: { ...(await authHeaders()), 'Content-Type': 'application/json' },
  });
  if (response.status === 401) {
    throw new ChatAuthError('Tu sesión expiró. Vuelve a iniciar sesión para continuar.');
  }
  // DELETE answers 204 with no body.
  if (response.status === 204) return undefined as T;
  const body = await parseJsonBody<ApiBody<T>>(response);
  if (!response.ok || !body) throw new Error(friendlyError(response.status, body, failure));
  return body.data as T;
}

export async function fetchChats(): Promise<Chat[]> {
  if (usingDemoData) return mockChat.chats();
  const data = await request<{ conversations?: unknown[] }>(
    '/chat/conversations',
    { method: 'GET' },
    'No se pudieron cargar tus conversaciones'
  );
  return (data?.conversations ?? []).flatMap(item => toChat(item) ?? []);
}

/** The newest page of a chat's messages, or the one before `before` (a `nextBefore`). */
export async function fetchMessages(chatId: string, before?: string): Promise<MessagesPage> {
  if (usingDemoData) return mockChat.messages(chatId, before);
  const query = before ? `?${new URLSearchParams({ before }).toString()}` : '';
  const data = await request<{ messages?: unknown[]; nextBefore?: string }>(
    `/chat/conversations/${encodeURIComponent(chatId)}/messages${query}`,
    { method: 'GET' },
    'No se pudo cargar la conversación'
  );
  return {
    messages: (data?.messages ?? []).flatMap(item => toChatMessage(item) ?? []),
    nextBefore: typeof data?.nextBefore === 'string' && data.nextBefore ? data.nextBefore : null,
  };
}

export interface SendInput {
  chatId: string;
  text: string;
  attachments: UploadedAttachment[];
}

/**
 * Stores what the user wrote: one message per attachment, plus the text. The agent's
 * answer arrives later through the realtime channel, never in this response.
 */
export async function sendMessage(input: SendInput): Promise<ChatMessage[]> {
  if (usingDemoData) return mockChat.send(input);
  const data = await request<{ message?: unknown; messages?: unknown[] }>(
    '/chat/messages',
    {
      method: 'POST',
      body: JSON.stringify({
        chatId: input.chatId,
        ...(input.text ? { text: input.text } : {}),
        ...(input.attachments.length > 0 ? { attachments: input.attachments } : {}),
      }),
    },
    'No se pudo enviar el mensaje'
  );
  const stored = (data?.messages ?? [data?.message]).flatMap(item => toChatMessage(item) ?? []);
  if (stored.length === 0) throw new Error('No se pudo enviar el mensaje. Intenta nuevamente.');
  return stored;
}

export async function deleteChat(chatId: string): Promise<void> {
  if (usingDemoData) return mockChat.remove(chatId);
  await request<unknown>(
    `/chat/conversations/${encodeURIComponent(chatId)}`,
    { method: 'DELETE' },
    'No se pudo eliminar la conversación'
  );
}

/** What the chat accepts; the defaults when the backend does not answer. */
export async function fetchCapabilities(): Promise<ChatCapabilities> {
  if (usingDemoData) return mockChat.capabilities();
  try {
    return toCapabilities(
      await request<unknown>(
        '/chat/voice-config',
        { method: 'GET' },
        'No se pudo leer la configuración'
      )
    );
  } catch (error) {
    if (error instanceof ChatAuthError) throw error;
    return DEFAULT_CAPABILITIES;
  }
}

/** The progress of an upload, from 0 to 1. */
export type UploadProgress = (fraction: number) => void;

/** PUTs the file to its presigned URL; no auth header, the URL is the authorization. */
function putFile(
  url: string,
  file: Blob,
  contentType: string,
  onProgress?: UploadProgress
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error('No se pudo subir el archivo. Intenta nuevamente.'));
    xhr.onerror = () => reject(new Error(NETWORK_ERROR));
    xhr.send(file);
  });
}

/** Asks for an upload URL, uploads the file straight to S3 and returns what the message attaches. */
export async function uploadAttachment(
  chatId: string,
  pending: PendingAttachment,
  onProgress?: UploadProgress
): Promise<UploadedAttachment> {
  if (usingDemoData) return mockChat.upload(chatId, pending, onProgress);
  const data = await request<{
    uploads?: { key?: string; uploadUrl?: string; contentType?: string }[];
  }>(
    '/chat/uploads',
    {
      method: 'POST',
      body: JSON.stringify({
        chatId,
        files: [{ filename: pending.name, contentType: pending.contentType, size: pending.size }],
      }),
    },
    'No se pudo preparar la subida del archivo'
  );
  const ticket = data?.uploads?.[0];
  if (!ticket?.key || !ticket.uploadUrl) {
    throw new Error('No se pudo preparar la subida del archivo. Intenta nuevamente.');
  }
  await putFile(
    ticket.uploadUrl,
    pending.file,
    ticket.contentType || pending.contentType,
    onProgress
  );
  return {
    key: ticket.key,
    type: pending.type,
    name: pending.name,
    contentType: pending.contentType,
    size: pending.size,
    durationSeconds: pending.durationSeconds,
  };
}
