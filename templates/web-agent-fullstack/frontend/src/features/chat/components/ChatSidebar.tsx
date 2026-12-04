import { useMemo, useState } from 'react';
import { Plus, Search, Trash2 } from 'lucide-react';
import { AvatarRowsSkeleton } from '@/components/skeletons';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { Chat } from '../types';

/** The group of the list a chat belongs to, by the day of its last message. */
export function groupOf(iso: string, preview: string, now = new Date()): string {
  // A chat with no message yet is today's.
  if (!preview) return 'Hoy';
  const startOfDay = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(new Date(iso))) / 86_400_000);
  if (days <= 0) return 'Hoy';
  if (days === 1) return 'Ayer';
  if (days <= 7) return 'Últimos 7 días';
  return 'Anteriores';
}

/** Lower case without accents, so "reunion" finds "Reunión". */
const fold = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

interface ChatSidebarProps {
  chats: readonly Chat[];
  activeId: string | null;
  loading: boolean;
  error: string | null;
  onSelect: (chatId: string) => void;
  onNew: () => void;
  onDelete: (chatId: string) => Promise<void>;
  onReload: () => void;
}

/** The user's conversations: a new-chat button, a search, and each chat with its delete action. */
export function ChatSidebar({
  chats,
  activeId,
  loading,
  error,
  onSelect,
  onNew,
  onDelete,
  onReload,
}: ChatSidebarProps) {
  const [query, setQuery] = useState('');
  const [toDelete, setToDelete] = useState<Chat | null>(null);
  const [deleting, setDeleting] = useState(false);

  const visible = useMemo(() => {
    const needle = fold(query.trim());
    if (!needle) return chats;
    return chats.filter(chat => fold(`${chat.title} ${chat.preview}`).includes(needle));
  }, [chats, query]);

  // The list arrives newest first, so the groups come out in order.
  const groups = useMemo(() => {
    const result: { label: string; chats: Chat[] }[] = [];
    for (const chat of visible) {
      const label = groupOf(chat.updatedAt, chat.preview);
      const last = result[result.length - 1];
      if (last?.label === label) last.chats.push(chat);
      else result.push({ label, chats: [chat] });
    }
    return result;
  }, [visible]);

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await onDelete(toDelete.chatId);
    } finally {
      setDeleting(false);
      setToDelete(null);
    }
  };

  let body;
  if (loading && chats.length === 0) {
    body = <AvatarRowsSkeleton label='Cargando conversaciones' rows={5} />;
  } else if (error && chats.every(chat => chat.preview === '')) {
    // Only the empty chat started here is left: the list itself could not be read.
    body = (
      <div role='alert' className='flex flex-col items-center gap-2 px-4 py-10 text-center'>
        <p className='text-sm text-foreground-secondary'>{error}</p>
        <Button variant='outline' size='sm' onClick={onReload}>
          Reintentar
        </Button>
      </div>
    );
  } else if (visible.length === 0) {
    body = (
      <p className='px-4 py-10 text-center text-sm text-foreground-secondary'>
        Ninguna conversación coincide con la búsqueda.
      </p>
    );
  } else {
    body = (
      <div className='flex flex-col gap-2 px-2 pb-3'>
        {groups.map(group => (
          <div key={group.label} role='group' aria-label={group.label}>
            <h3 className='px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-foreground-secondary'>
              {group.label}
            </h3>
            <ul className='flex flex-col gap-0.5'>
              {group.chats.map(chat => {
                const active = chat.chatId === activeId;
                return (
                  <li key={chat.chatId} className='group/chat relative'>
                    <button
                      type='button'
                      onClick={() => onSelect(chat.chatId)}
                      aria-current={active ? 'true' : undefined}
                      className={cn(
                        'flex w-full flex-col rounded-lg px-3 py-2 pr-10 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        active ? 'bg-muted' : 'hover:bg-muted/60'
                      )}
                    >
                      <span className='truncate text-sm text-foreground'>{chat.title}</span>
                    </button>
                    <button
                      type='button'
                      onClick={() => setToDelete(chat)}
                      aria-label={`Eliminar la conversación ${chat.title}`}
                      title='Eliminar conversación'
                      className='absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-foreground-secondary opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-focus-within/chat:opacity-100 group-hover/chat:opacity-100 max-md:opacity-100'
                    >
                      <Trash2 className='h-4 w-4' aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <div className='flex flex-col gap-1 p-3'>
        <Button
          onClick={onNew}
          className='h-11 w-full justify-center gap-2 rounded-xl font-semibold'
        >
          <Plus className='h-4 w-4' aria-hidden />
          Nueva conversación
        </Button>
        <label htmlFor='chat-search' className='sr-only'>
          Buscar conversación
        </label>
        <div className='flex h-10 items-center gap-2 rounded-xl border border-border bg-background px-3 focus-within:ring-2 focus-within:ring-ring'>
          <Search className='h-4 w-4 shrink-0 text-foreground-secondary' aria-hidden />
          <input
            id='chat-search'
            type='search'
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder='Buscar conversación'
            className='min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-foreground-secondary focus:outline-none'
          />
        </div>
      </div>
      {/* `relative` keeps the screen-reader-only labels (absolute) inside this scroll box. */}
      <div className='relative min-h-0 flex-1 overflow-y-auto'>{body}</div>

      <AlertDialog open={toDelete !== null} onOpenChange={open => !open && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar esta conversación?</AlertDialogTitle>
            <AlertDialogDescription>
              Se borrarán «{toDelete?.title}», sus mensajes y los archivos que enviaste. No se puede
              deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={event => {
                event.preventDefault();
                void confirmDelete();
              }}
              disabled={deleting}
              className='bg-destructive text-destructive-foreground hover:bg-destructive/90'
            >
              {deleting ? 'Eliminando…' : 'Eliminar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
