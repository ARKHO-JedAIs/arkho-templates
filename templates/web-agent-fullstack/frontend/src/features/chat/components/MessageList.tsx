import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  CircleHelp,
  FileText,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import { ArkhoMark } from '@/components/brand/ArkhoMark';
import { ChatSkeleton } from '@/components/skeletons';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { canAttach, canRecord } from '../services/attachments';
import type { ChatCapabilities, ChatMessage } from '../types';
import { MessageBubble } from './MessageBubble';

const dayKey = (iso: string) => new Date(iso).toDateString();
const longDay = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'long' });

function dayLabel(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return 'Hoy';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Ayer';
  return (
    longDay.format(date) +
    (date.getFullYear() === today.getFullYear() ? '' : ` de ${date.getFullYear()}`)
  );
}

/** The agent working on an answer. */
export function TypingIndicator() {
  return (
    <div className='flex items-center gap-3' role='status' aria-label='El agente está escribiendo'>
      <ArkhoMark tile size={32} state='busy' />
      <span className='text-sm text-foreground-secondary'>Pensando…</span>
    </div>
  );
}

interface Suggestion {
  title: string;
  hint: string;
  /** What lands in the box: the user finishes it and sends it. */
  text: string;
  icon: LucideIcon;
  available: boolean;
}

/** Four neutral ways in; those that need files or images show only when the chat takes them. */
function suggestionsFor(capabilities: ChatCapabilities): Suggestion[] {
  const files = capabilities.acceptedTypes.file.length > 0;
  const images = capabilities.acceptedTypes.image.length > 0;
  return [
    {
      title: 'Analizar documentos',
      hint: 'Extrae información relevante',
      text: 'Analiza el documento que voy a adjuntar y resume sus puntos clave.',
      icon: FileText,
      available: files,
    },
    {
      title: 'Generar contenido',
      hint: 'Crea textos e ideas',
      text: 'Ayúdame a redactar un texto sobre: ',
      icon: Sparkles,
      available: true,
    },
    {
      title: 'Analizar imágenes',
      hint: 'Comprende contenido visual',
      text: 'Describe la imagen que voy a adjuntar y dime qué detalles destacan.',
      icon: ImageIcon,
      available: images,
    },
    {
      title: 'Resolver preguntas',
      hint: 'Encuentra respuestas rápidas',
      text: 'Tengo una pregunta: ',
      icon: CircleHelp,
      available: true,
    },
  ].filter(item => item.available);
}

function Welcome({
  capabilities,
  onSuggest,
}: {
  capabilities: ChatCapabilities;
  onSuggest: (text: string) => void;
}) {
  const abilities = [
    'escribirme tus preguntas',
    canAttach(capabilities) ? 'adjuntar imágenes y archivos' : null,
    canRecord(capabilities) ? 'grabar una nota de voz' : null,
  ].filter(Boolean) as string[];
  const suggestions = suggestionsFor(capabilities);
  return (
    <div className='mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center gap-3 px-4 text-center'>
      <ArkhoMark tile size={72} state='idle' className='mb-2' />
      <h2 className='text-3xl font-semibold tracking-tight text-foreground'>
        ¿En qué te puedo ayudar?
      </h2>
      <p className='text-sm text-foreground-secondary'>
        Esta es una conversación directa con el Agente IA. Puedes {abilities.join(', ')}.
      </p>
      <ul className='mt-4 grid w-full grid-cols-1 gap-3 text-left sm:grid-cols-2'>
        {suggestions.map(({ title, hint, text, icon: Icon }) => (
          <li key={title}>
            <button
              type='button'
              onClick={() => onSuggest(text)}
              className='flex h-full w-full flex-col gap-1 rounded-xl border border-border bg-background p-4 transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            >
              <span className='flex items-center gap-2 text-sm font-semibold text-foreground'>
                <Icon className='h-4 w-4 text-foreground-secondary' aria-hidden />
                {title}
              </span>
              <span className='text-xs text-foreground-secondary'>{hint}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface MessageListProps {
  chatId: string | null;
  messages: ChatMessage[];
  loading: boolean;
  error: string | null;
  agentTyping: boolean;
  capabilities: ChatCapabilities;
  progress: Record<string, number>;
  canLoadOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  onRetry: (message: ChatMessage) => void;
  onReload: () => void;
  /** Puts a suggestion in the writing box. */
  onSuggest: (text: string) => void;
}

/** How close to the bottom still counts as "reading the latest". */
const NEAR_BOTTOM_PX = 96;

/**
 * The thread: messages with a separator per day, the typing indicator, and the
 * scroll rules of a chat: it follows new messages while you are at the bottom
 * (and always after you send one), and leaves you where you are when you scrolled up.
 */
export function MessageList({
  chatId,
  messages,
  loading,
  error,
  agentTyping,
  capabilities,
  progress,
  canLoadOlder,
  loadingOlder,
  onLoadOlder,
  onRetry,
  onReload,
  onSuggest,
}: MessageListProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const stick = useRef(true);
  const lastId = messages[messages.length - 1]?.id;
  const lastMine = messages[messages.length - 1]?.role === 'user';
  const heightBefore = useRef<number | null>(null);

  const toBottom = (smooth: boolean) => {
    const element = scroller.current;
    if (!element) return;
    if (smooth && typeof element.scrollTo === 'function') {
      element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' });
    } else {
      element.scrollTop = element.scrollHeight;
    }
  };

  // A different chat opens at the latest message.
  useLayoutEffect(() => {
    stick.current = true;
    setAtBottom(true);
    toBottom(false);
  }, [chatId]);

  // New messages: follow them when reading the latest, or when it is the user's own.
  useLayoutEffect(() => {
    if (heightBefore.current !== null) return;
    if (stick.current || lastMine) toBottom(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastId, agentTyping, loading]);

  // Older messages are added on top: the scroll stays on what was being read.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (loadingOlder) {
      heightBefore.current = element?.scrollHeight ?? null;
    } else if (heightBefore.current !== null && element) {
      element.scrollTop += element.scrollHeight - heightBefore.current;
      heightBefore.current = null;
    }
  }, [loadingOlder, messages.length]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const onScroll = () => {
      const near = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
      stick.current = near;
      setAtBottom(near);
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => element.removeEventListener('scroll', onScroll);
  }, []);

  const empty = messages.length === 0 && !loading && !error;

  return (
    <div className='relative flex min-h-0 flex-1 flex-col'>
      <div
        ref={scroller}
        role='log'
        aria-live='polite'
        aria-label='Conversación con el agente'
        className='flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-4 sm:px-6'
      >
        <div className='mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6'>
          {canLoadOlder ? (
            <Button
              variant='ghost'
              size='sm'
              className='mx-auto shrink-0'
              onClick={onLoadOlder}
              disabled={loadingOlder}
            >
              {loadingOlder ? <Loader2 className='h-4 w-4 animate-spin' aria-hidden /> : null}
              Cargar mensajes anteriores
            </Button>
          ) : null}

          {loading && messages.length === 0 ? <ChatSkeleton /> : null}

          {error ? (
            <div
              role='alert'
              className='mx-auto flex max-w-sm flex-col items-center gap-2 py-8 text-center'
            >
              <p className='text-sm text-foreground-secondary'>{error}</p>
              <Button variant='outline' size='sm' onClick={onReload}>
                Reintentar
              </Button>
            </div>
          ) : null}

          {empty ? <Welcome capabilities={capabilities} onSuggest={onSuggest} /> : null}

          {messages.map((message, index) => {
            const previous = messages[index - 1];
            const newDay = !previous || dayKey(previous.createdAt) !== dayKey(message.createdAt);
            return (
              <div key={message.id} className='flex flex-col gap-6'>
                {newDay ? (
                  <div className='my-1 flex justify-center'>
                    <span className='rounded-full bg-muted px-3 py-1 text-xs font-medium text-foreground-secondary'>
                      {dayLabel(message.createdAt)}
                    </span>
                  </div>
                ) : null}
                <MessageBubble
                  message={message}
                  progress={progress[message.id]}
                  onRetry={onRetry}
                  onRefreshMedia={onReload}
                />
              </div>
            );
          })}

          {agentTyping ? <TypingIndicator /> : null}
        </div>
      </div>

      <Button
        type='button'
        size='icon'
        variant='outline'
        aria-label='Ir al último mensaje'
        onClick={() => toBottom(true)}
        className={cn(
          'absolute bottom-3 right-4 h-9 w-9 rounded-full bg-card shadow-md transition-all',
          atBottom ? 'pointer-events-none translate-y-2 opacity-0' : 'opacity-100'
        )}
        tabIndex={atBottom ? -1 : 0}
      >
        <ArrowDown className='h-4 w-4' aria-hidden />
      </Button>
    </div>
  );
}
