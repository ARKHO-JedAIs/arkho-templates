import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { type LiveState, chatChannel, hasRealtime, subscribe } from '../realtime';
import {
  NEW_CHAT_TITLE,
  mergeMessages,
  previewOf,
  splitSend,
  titleFrom,
  toChatEvent,
} from '../services/mappers';
import {
  ChatAuthError,
  deleteChat,
  fetchCapabilities,
  fetchChats,
  fetchMessages,
  sendMessage,
  uploadAttachment,
} from '../services/chatService';
import { DEFAULT_CAPABILITIES } from '../services/attachments';
import type {
  Chat,
  ChatCapabilities,
  ChatMessage,
  PendingAttachment,
  UploadedAttachment,
} from '../types';

/** How long the agent is shown "writing" before giving up on an answer that never came. */
const TYPING_TIMEOUT_MS = 120_000;
/** Without realtime, how often the open chat is asked for new messages. */
const POLL_MS = 3000;

/** A random id for a chat or a local message. */
export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Everything one send needs, kept so a failed one can be tried again as it was. */
interface SendGroup {
  chatId: string;
  text: string;
  files: { pending: PendingAttachment | null; uploaded: UploadedAttachment | null }[];
  /** The local messages shown for it, in order. */
  localIds: string[];
  /** The local message that carries each file, to show its upload progress. */
  fileLocalIds: string[];
}

export interface UseChat {
  chats: Chat[];
  chatsLoading: boolean;
  chatsError: string | null;
  activeId: string | null;
  messages: ChatMessage[];
  threadLoading: boolean;
  threadError: string | null;
  canLoadOlder: boolean;
  loadingOlder: boolean;
  /** The agent is working on an answer in the open chat. */
  agentTyping: boolean;
  live: LiveState;
  capabilities: ChatCapabilities;
  /** Upload progress (0 to 1) of the messages being sent, by message id. */
  progress: Record<string, number>;
  sessionExpired: boolean;
  select: (chatId: string) => void;
  newChat: () => void;
  remove: (chatId: string) => Promise<void>;
  send: (text: string, attachments: PendingAttachment[]) => void;
  retry: (message: ChatMessage) => void;
  loadOlder: () => void;
  reloadChats: () => void;
  reloadThread: () => void;
}

const draftChat = (chatId: string): Chat => ({
  chatId,
  title: NEW_CHAT_TITLE,
  updatedAt: new Date().toISOString(),
  preview: '',
});

const byRecent = (a: Chat, b: Chat) => b.updatedAt.localeCompare(a.updatedAt);

/**
 * The whole chat screen's state: the conversations of the signed-in user, the open
 * conversation's messages, the agent's typing and the sends in flight.
 *
 * History and realtime events go through the same merge, keyed by message id, so an
 * event that lands while the history loads never shows twice. A message the user
 * sends shows at once (status `sending`) and is replaced by the stored one.
 */
export function useChat(): UseChat {
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatsLoading, setChatsLoading] = useState(true);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [threads, setThreads] = useState<Record<string, ChatMessage[]>>({});
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [cursors, setCursors] = useState<Record<string, string | null>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [typing, setTyping] = useState<Record<string, boolean>>({});
  const [live, setLive] = useState<LiveState>('offline');
  const [capabilities, setCapabilities] = useState<ChatCapabilities>(DEFAULT_CAPABILITIES);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [sessionExpired, setSessionExpired] = useState(false);

  const active = useRef(activeId);
  active.current = activeId;
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  /** Chats whose history was already asked for (or that are new here and have none). */
  const loaded = useRef(new Set<string>());
  /** The sends that failed, by the id of each of their local messages. */
  const groups = useRef(new Map<string, SendGroup>());
  const typingTimers = useRef(new Map<string, number>());

  const expired = useCallback((error: unknown) => {
    if (error instanceof ChatAuthError) {
      setSessionExpired(true);
      return true;
    }
    return false;
  }, []);

  const merge = useCallback((chatId: string, incoming: ChatMessage[]) => {
    setThreads(existing => ({
      ...existing,
      [chatId]: mergeMessages(existing[chatId] ?? [], incoming),
    }));
  }, []);

  const setAgentTyping = useCallback((chatId: string, on: boolean) => {
    const timers = typingTimers.current;
    const previous = timers.get(chatId);
    if (previous !== undefined) window.clearTimeout(previous);
    timers.delete(chatId);
    if (on) {
      timers.set(
        chatId,
        window.setTimeout(
          () => setTyping(state => ({ ...state, [chatId]: false })),
          TYPING_TIMEOUT_MS
        )
      );
    }
    setTyping(state => (state[chatId] === on ? state : { ...state, [chatId]: on }));
  }, []);

  /** The chats list reflects a message that was just stored. */
  const touchChat = useCallback((message: ChatMessage) => {
    setChats(existing => {
      const found = existing.find(chat => chat.chatId === message.chatId);
      const next: Chat = {
        chatId: message.chatId,
        title: found?.title ?? NEW_CHAT_TITLE,
        updatedAt: message.createdAt,
        preview: previewOf(message),
      };
      return [next, ...existing.filter(chat => chat.chatId !== message.chatId)].sort(byRecent);
    });
  }, []);

  const loadChats = useCallback(async () => {
    setChatsLoading(true);
    setChatsError(null);
    try {
      const list = await fetchChats();
      setChats(existing => {
        // A chat created here and not sent yet is not on the backend: keep it.
        const drafts = existing.filter(
          chat => !list.some(item => item.chatId === chat.chatId) && chat.preview === ''
        );
        return [...drafts, ...list].sort(byRecent);
      });
      return list;
    } catch (error) {
      if (!expired(error)) {
        setChatsError(
          error instanceof Error ? error.message : 'No se pudieron cargar tus conversaciones.'
        );
      }
      return [];
    } finally {
      setChatsLoading(false);
    }
  }, [expired]);

  const loadThread = useCallback(
    async (chatId: string) => {
      setThreadLoading(true);
      setThreadError(null);
      try {
        const page = await fetchMessages(chatId);
        loaded.current.add(chatId);
        merge(chatId, page.messages);
        setCursors(existing => ({ ...existing, [chatId]: page.nextBefore }));
      } catch (error) {
        if (!expired(error) && active.current === chatId) {
          setThreadError(
            error instanceof Error ? error.message : 'No se pudo cargar la conversación.'
          );
        }
      } finally {
        if (active.current === chatId) setThreadLoading(false);
      }
    },
    [expired, merge]
  );

  /** A chat that exists only here until its first message is sent. */
  const startDraft = useCallback(() => {
    const chatId = newId();
    loaded.current.add(chatId);
    setChats(existing => [draftChat(chatId), ...existing]);
    setThreads(existing => ({ ...existing, [chatId]: [] }));
    setActiveId(chatId);
    setThreadError(null);
  }, []);

  const newChat = useCallback(() => {
    // An empty chat already waiting is reused instead of piling up empty ones.
    const empty = chatsRef.current.find(
      chat => chat.preview === '' && (threadsRef.current[chat.chatId]?.length ?? 0) === 0
    );
    if (empty) setActiveId(empty.chatId);
    else startDraft();
  }, [startDraft]);

  // First load: the chats, the limits, and the first chat (or a new one) open.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [list, caps] = await Promise.all([
        loadChats(),
        fetchCapabilities().catch(error => {
          expired(error);
          return DEFAULT_CAPABILITIES;
        }),
      ]);
      if (cancelled) return;
      setCapabilities(caps);
      if (list.length > 0) setActiveId(current => current ?? list[0]!.chatId);
      else startDraft();
    })();
    return () => {
      cancelled = true;
    };
    // Only once: later reloads are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Opening a chat loads its history once.
  useEffect(() => {
    if (!activeId) return;
    setThreadError(null);
    if (loaded.current.has(activeId)) {
      setThreadLoading(false);
      return;
    }
    void loadThread(activeId);
  }, [activeId, loadThread]);

  // Realtime: the user's own channel, for every chat.
  useEffect(() => {
    setLive(hasRealtime() ? 'connecting' : 'offline');
    let stop: (() => void) | null = null;
    let settled: number | null = null;
    let stopped = false;
    void chatChannel().then(channel => {
      if (stopped || !channel) return;
      stop = subscribe(
        channel,
        realtimeEvent => {
          setLive('live');
          const event = toChatEvent(realtimeEvent.type, realtimeEvent.payload);
          if (!event) return;
          if (event.type === 'agent_typing') {
            setAgentTyping(event.chatId, true);
          } else if (event.type === 'message') {
            const { message } = event;
            // A chat this tab did not know (made in another tab): the list is asked again.
            if (!chatsRef.current.some(chat => chat.chatId === message.chatId)) void loadChats();
            merge(message.chatId, [message]);
            touchChat(message);
            if (message.role === 'agent') setAgentTyping(message.chatId, false);
          } else {
            setAgentTyping(event.chatId, false);
            setThreads(existing => {
              const list = existing[event.chatId] ?? [];
              const target =
                list.find(message => message.id === event.messageId) ??
                [...list].reverse().find(message => message.role === 'user');
              if (!target) return existing;
              return {
                ...existing,
                [event.chatId]: list.map(message =>
                  message.id === target.id
                    ? { ...message, status: 'failed', error: event.reason }
                    : message
                ),
              };
            });
          }
        },
        {
          onError: () => setLive('error'),
          // Back after a drop: what arrived meanwhile is reloaded (the merge is keyed by id).
          onReconnect: () => {
            setLive('live');
            if (active.current) void loadThread(active.current);
            void loadChats();
          },
        }
      );
      if (stop) {
        settled = window.setTimeout(
          () => setLive(state => (state === 'connecting' ? 'live' : state)),
          1500
        );
      }
    });
    return () => {
      stopped = true;
      if (settled !== null) window.clearTimeout(settled);
      stop?.();
    };
  }, [merge, touchChat, setAgentTyping, loadThread, loadChats]);

  // Without realtime the open chat is asked for news while the agent is working on an answer.
  const waiting = activeId ? Boolean(typing[activeId]) : false;
  useEffect(() => {
    if (live === 'live' || !activeId || !waiting) return;
    const timer = window.setInterval(() => {
      void fetchMessages(activeId)
        .then(page => {
          merge(activeId, page.messages);
          const last = page.messages[page.messages.length - 1];
          if (last?.role === 'agent') {
            setAgentTyping(activeId, false);
            touchChat(last);
          }
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [live, activeId, waiting, merge, setAgentTyping, touchChat]);

  useEffect(() => {
    const timers = typingTimers.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
    };
  }, []);

  /** Uploads what is not uploaded yet, stores the send, and waits for the agent. */
  const deliver = useCallback(
    async (group: SendGroup) => {
      const { chatId } = group;
      try {
        const uploaded = await Promise.all(
          group.files.map(async (file, index) => {
            if (file.uploaded) return file.uploaded;
            const result = await uploadAttachment(chatId, file.pending!, fraction =>
              setProgress(state => ({ ...state, [group.fileLocalIds[index]!]: fraction }))
            );
            file.uploaded = result;
            return result;
          })
        );
        const stored = await sendMessage({ chatId, text: group.text, attachments: uploaded });
        // A stored file shows the local one until its signed URL is loaded.
        const withLocalUrls = stored.map(message => {
          const index = group.files.findIndex(file => file.uploaded?.key === message.media?.key);
          const local = index >= 0 ? group.files[index]?.pending?.previewUrl : null;
          return message.media && !message.media.url && local
            ? { ...message, media: { ...message.media, url: local } }
            : message;
        });
        setThreads(existing => ({
          ...existing,
          [chatId]: mergeMessages(
            (existing[chatId] ?? []).filter(message => !group.localIds.includes(message.id)),
            withLocalUrls
          ),
        }));
        for (const message of stored) touchChat(message);
        setAgentTyping(chatId, true);
      } catch (error) {
        if (expired(error)) return;
        const reason = error instanceof Error ? error.message : 'No se pudo enviar el mensaje.';
        for (const id of group.localIds) groups.current.set(id, group);
        setThreads(existing => ({
          ...existing,
          [chatId]: (existing[chatId] ?? []).map(message =>
            group.localIds.includes(message.id)
              ? { ...message, status: 'failed', error: reason }
              : message
          ),
        }));
        toast.error(reason);
      } finally {
        setProgress(state => {
          const next = { ...state };
          for (const id of group.fileLocalIds) delete next[id];
          return next;
        });
      }
    },
    [expired, setAgentTyping, touchChat]
  );

  /** Shows a send right away, as the backend will store it, and starts it. */
  const start = useCallback(
    (group: Omit<SendGroup, 'localIds' | 'fileLocalIds'>) => {
      const stamp = Date.now();
      const parts = splitSend(
        group.text,
        group.files.map(file => ({
          type: file.pending?.type ?? file.uploaded?.type ?? 'file',
          file,
        }))
      );
      const localIds: string[] = [];
      const fileLocalIds: string[] = group.files.map(() => '');
      const locals = parts.map(({ text, attachment }, index): ChatMessage => {
        const id = `local-${newId()}`;
        localIds.push(id);
        if (attachment) fileLocalIds[group.files.indexOf(attachment.file)] = id;
        const source = attachment?.file.pending ?? null;
        const done = attachment?.file.uploaded ?? null;
        return {
          id,
          chatId: group.chatId,
          role: 'user',
          type: source?.type ?? done?.type ?? 'text',
          text,
          ...(source || done
            ? {
                media: {
                  key: done?.key ?? '',
                  url: source?.previewUrl ?? null,
                  name: source?.name ?? done?.name ?? '',
                  contentType: source?.contentType ?? done?.contentType ?? '',
                  size: source?.size ?? done?.size ?? 0,
                  ...((source?.durationSeconds ?? done?.durationSeconds) !== undefined
                    ? { durationSeconds: source?.durationSeconds ?? done?.durationSeconds }
                    : {}),
                },
              }
            : {}),
          // Spaced by a millisecond so they keep their order.
          createdAt: new Date(stamp + index).toISOString(),
          status: 'sending',
        };
      });
      const full: SendGroup = { ...group, localIds, fileLocalIds };
      setThreads(existing => ({
        ...existing,
        [group.chatId]: mergeMessages(existing[group.chatId] ?? [], locals),
      }));
      setAgentTyping(group.chatId, false);
      void deliver(full);
    },
    [deliver, setAgentTyping]
  );

  const send = useCallback(
    (text: string, attachments: PendingAttachment[]) => {
      const chatId = active.current;
      const body = text.trim();
      if (!chatId || (!body && attachments.length === 0)) return;
      // The name of a new chat is its first words, as the backend will name it.
      const title = titleFrom(body);
      setChats(existing =>
        existing.map(chat =>
          chat.chatId === chatId && chat.title === NEW_CHAT_TITLE && body
            ? { ...chat, title }
            : chat
        )
      );
      start({
        chatId,
        text: body,
        files: attachments.map(pending => ({ pending, uploaded: null })),
      });
    },
    [start]
  );

  const retry = useCallback(
    (message: ChatMessage) => {
      const kept = groups.current.get(message.id);
      const chatId = message.chatId;
      if (kept) {
        // Never stored: the same send again, without uploading again what already went up.
        for (const id of kept.localIds) groups.current.delete(id);
        setThreads(existing => ({
          ...existing,
          [chatId]: (existing[chatId] ?? []).filter(current => !kept.localIds.includes(current.id)),
        }));
        start({ chatId, text: kept.text, files: kept.files });
        return;
      }
      // Stored, but the agent could not answer it: it is sent again as a new message.
      setThreads(existing => ({
        ...existing,
        [chatId]: (existing[chatId] ?? []).filter(current => current.id !== message.id),
      }));
      start({
        chatId,
        text: message.type === 'audio' ? '' : message.text,
        files: message.media
          ? [
              {
                pending: null,
                uploaded: {
                  key: message.media.key,
                  type: message.type === 'text' ? 'file' : message.type,
                  name: message.media.name,
                  contentType: message.media.contentType,
                  size: message.media.size,
                  durationSeconds: message.media.durationSeconds,
                },
              },
            ]
          : [],
      });
    },
    [start]
  );

  const remove = useCallback(
    async (chatId: string) => {
      const draft =
        (threadsRef.current[chatId]?.length ?? 0) === 0 &&
        chatsRef.current.find(chat => chat.chatId === chatId)?.preview === '';
      if (!draft) {
        try {
          await deleteChat(chatId);
        } catch (error) {
          if (!expired(error)) {
            toast.error(
              error instanceof Error ? error.message : 'No se pudo eliminar la conversación.'
            );
          }
          return;
        }
      }
      loaded.current.delete(chatId);
      setThreads(existing => {
        const next = { ...existing };
        delete next[chatId];
        return next;
      });
      const rest = chatsRef.current.filter(chat => chat.chatId !== chatId);
      setChats(rest);
      if (active.current === chatId) {
        if (rest[0]) setActiveId(rest[0].chatId);
        else startDraft();
      }
    },
    [expired, startDraft]
  );

  const loadOlder = useCallback(() => {
    const chatId = active.current;
    const before = chatId ? cursors[chatId] : null;
    if (!chatId || !before || loadingOlder) return;
    setLoadingOlder(true);
    void fetchMessages(chatId, before)
      .then(page => {
        merge(chatId, page.messages);
        setCursors(existing => ({ ...existing, [chatId]: page.nextBefore }));
      })
      .catch(error => {
        if (!expired(error)) {
          toast.error(
            error instanceof Error
              ? error.message
              : 'No se pudieron cargar los mensajes anteriores.'
          );
        }
      })
      .finally(() => setLoadingOlder(false));
  }, [cursors, loadingOlder, merge, expired]);

  const messages = useMemo(() => (activeId ? (threads[activeId] ?? []) : []), [threads, activeId]);

  return {
    chats,
    chatsLoading,
    chatsError,
    activeId,
    messages,
    threadLoading,
    threadError,
    canLoadOlder: Boolean(activeId && cursors[activeId]),
    loadingOlder,
    agentTyping: waiting,
    live,
    capabilities,
    progress,
    sessionExpired,
    select: setActiveId,
    newChat,
    remove,
    send,
    retry,
    loadOlder,
    reloadChats: () => void loadChats(),
    reloadThread: () => {
      if (active.current) void loadThread(active.current);
    },
  };
}
