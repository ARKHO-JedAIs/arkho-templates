import { useCallback, useEffect, useRef, useState } from 'react';
import { INBOX_CHANNEL, subscribe } from '../realtime';
import { toConversation, upsertConversation } from '../services/mappers';
import { WhatsAppAuthError, fetchConversations } from '../services/whatsappService';
import type { Conversation } from '../types';

/** The inbox: every conversation, reordered live as messages come and go. */
export function useConversations() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [authError, setAuthError] = useState(false);

  // Only the newest reload may write: an older response arriving late would
  // overwrite what a newer reload or a live event already showed.
  const latest = useRef(0);
  // Live updates received while a reload is in flight: the response was read
  // before them, so they are applied on top of it instead of being lost.
  const liveDuring = useRef(new Map<string, Conversation>());

  const reload = useCallback(async () => {
    const request = ++latest.current;
    liveDuring.current.clear();
    setLoading(true);
    setError(null);
    try {
      const fetched = await fetchConversations();
      if (request !== latest.current) return;
      const live = [...liveDuring.current.values()];
      setConversations(live.reduce(upsertConversation, fetched));
    } catch (err) {
      if (request !== latest.current) return;
      if (err instanceof WhatsAppAuthError) setAuthError(true);
      else
        setError(err instanceof Error ? err.message : 'No se pudieron cargar las conversaciones.');
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, []);

  /** A conversation changed here (sent, taken over): show it without waiting for the event. */
  const apply = useCallback((conversation: Conversation) => {
    liveDuring.current.set(conversation.phone, conversation);
    setConversations(list => upsertConversation(list, conversation));
  }, []);

  useEffect(() => {
    const requests = latest;
    void reload();
    const stop = subscribe(
      INBOX_CHANNEL,
      event => {
        if (event.type !== 'CONVERSATION_UPDATED') return;
        const conversation = toConversation(event.payload);
        if (conversation) apply(conversation);
      },
      // Back after a drop: the list is reloaded, since updates were missed.
      { onReconnect: () => void reload() }
    );
    return () => {
      // A reload still in flight must not write into an unmounted inbox.
      requests.current++;
      stop?.();
    };
  }, [reload, apply]);

  return { conversations, loading, error, authError, reload: () => void reload(), apply };
}
