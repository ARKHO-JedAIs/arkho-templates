import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../types';

let inboxListener: ((event: { type: string; payload: unknown }) => void) | undefined;

vi.mock('../realtime', () => ({
  INBOX_CHANNEL: 'inbox',
  subscribe: vi.fn((_channel: string, listener: typeof inboxListener) => {
    inboxListener = listener;
    return () => undefined;
  }),
}));

vi.mock('../services/whatsappService', () => ({
  WhatsAppAuthError: class extends Error {},
  fetchConversations: vi.fn(),
}));

const { fetchConversations } = await import('../services/whatsappService');
const { useConversations } = await import('./useConversations');

const conversation = (phone: string, lastMessage: string, at: string): Conversation => ({
  phone,
  name: '',
  lastMessage,
  lastMessageAt: at,
  lastDirection: 'inbound',
  lastInboundAt: at,
  mode: 'assistant',
  takenByName: null,
  takenBy: null,
  takenAt: null,
  pendingChoice: false,
  unreadCount: 0,
});

beforeEach(() => {
  vi.mocked(fetchConversations).mockReset();
  inboxListener = undefined;
});

describe('useConversations reload', () => {
  it('ignores an older response that arrives after a newer one', async () => {
    let resolveFirst: (list: Conversation[]) => void = () => undefined;
    vi.mocked(fetchConversations)
      .mockImplementationOnce(() => new Promise(resolve => (resolveFirst = resolve)))
      .mockResolvedValueOnce([conversation('1', 'new', '2026-10-01T10:05:00Z')]);

    const { result } = renderHook(() => useConversations());
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.conversations[0]?.lastMessage).toBe('new'));

    await act(async () => resolveFirst([conversation('1', 'old', '2026-10-01T10:00:00Z')]));

    expect(result.current.conversations[0]?.lastMessage).toBe('new');
    expect(result.current.loading).toBe(false);
  });

  it('keeps a live update that landed while the reload was in flight', async () => {
    let resolveFetch: (list: Conversation[]) => void = () => undefined;
    vi.mocked(fetchConversations).mockImplementationOnce(
      () => new Promise(resolve => (resolveFetch = resolve))
    );

    const { result } = renderHook(() => useConversations());
    act(() =>
      inboxListener?.({
        type: 'CONVERSATION_UPDATED',
        payload: {
          phone: '1',
          last_message: 'live',
          last_message_at: '2026-10-01T10:05:00Z',
        },
      })
    );
    await act(async () => resolveFetch([conversation('1', 'stale', '2026-10-01T10:00:00Z')]));

    expect(result.current.conversations[0]?.lastMessage).toBe('live');
  });
});
