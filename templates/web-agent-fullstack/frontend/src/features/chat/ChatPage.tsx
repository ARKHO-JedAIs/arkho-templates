import { useEffect, useState, type DragEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  ArrowLeft,
  Maximize,
  Minimize,
  Paperclip,
  PanelLeftClose,
  PanelLeftOpen,
  SquarePen,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ChatSidebar } from './components/ChatSidebar';
import { Composer } from './components/Composer';
import { MessageList } from './components/MessageList';
import { useAttachments } from './hooks/useAttachments';
import { useChat } from './hooks/useChat';
import type { LiveState } from './realtime';
import { canAttach } from './services/attachments';
import { usingDemoData } from './services/chatService';

const LIVE_LABEL: Record<LiveState, { text: string; pill: string; dot: string }> = {
  connecting: { text: 'Conectando…', pill: 'bg-muted', dot: 'bg-muted-foreground' },
  live: { text: 'En vivo', pill: 'bg-success/10', dot: 'bg-success' },
  offline: { text: 'Sin tiempo real', pill: 'bg-muted', dot: 'bg-muted-foreground' },
  error: { text: 'Tiempo real caído', pill: 'bg-warning-light', dot: 'bg-warning' },
};

const COLLAPSED_KEY = 'chat.conversations.collapsed';

/** The list of conversations stays folded between visits, like the user left it. */
const readCollapsed = () => {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
};

const hasFiles = (event: DragEvent) => [...event.dataTransfer.types].includes('Files');

export function ChatPage() {
  const navigate = useNavigate();
  const chat = useChat();
  const attachments = useAttachments(chat.capabilities);
  const [showList, setShowList] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [dragging, setDragging] = useState(false);
  const [prefill, setPrefill] = useState<{ id: number; text: string } | null>(null);
  const attachable = canAttach(chat.capabilities);

  useEffect(() => {
    if (chat.sessionExpired) void navigate({ to: '/login' });
  }, [chat.sessionExpired, navigate]);

  useEffect(() => {
    if (!maximized) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setMaximized(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [maximized]);

  const active = chat.chats.find(item => item.chatId === chat.activeId) ?? null;
  const live = LIVE_LABEL[chat.live];

  const toggleCollapsed = () => {
    setCollapsed(value => {
      try {
        window.localStorage.setItem(COLLAPSED_KEY, String(!value));
      } catch {
        // Without storage it just does not persist.
      }
      return !value;
    });
  };

  const select = (chatId: string) => {
    chat.select(chatId);
    setShowList(false);
  };
  const newChat = () => {
    chat.newChat();
    setShowList(false);
  };

  const onDragOver = (event: DragEvent) => {
    if (!attachable || !hasFiles(event)) return;
    event.preventDefault();
    setDragging(true);
  };
  const onDrop = (event: DragEvent) => {
    if (!attachable || !hasFiles(event)) return;
    event.preventDefault();
    setDragging(false);
    attachments.addFiles([...event.dataTransfer.files]);
  };

  return (
    <div
      className={cn(
        'flex min-h-0 flex-col',
        maximized ? 'fixed inset-0 z-40 h-dvh bg-background p-3 sm:p-6' : 'h-full'
      )}
    >
      <h1 className='sr-only'>Chat</h1>

      <div
        className={cn(
          'flex flex-1 overflow-hidden rounded-2xl border border-border bg-background shadow-sm',
          maximized ? 'min-h-0' : 'min-h-[28rem]'
        )}
      >
        <aside
          aria-label='Conversaciones'
          className={cn(
            'w-full shrink-0 flex-col overflow-hidden border-r border-border/60 bg-background-secondary md:w-64 lg:w-72',
            showList ? 'flex' : collapsed ? 'hidden' : 'hidden md:flex'
          )}
        >
          <ChatSidebar
            chats={chat.chats}
            activeId={chat.activeId}
            loading={chat.chatsLoading}
            error={chat.chatsError}
            onSelect={select}
            onNew={newChat}
            onDelete={chat.remove}
            onReload={chat.reloadChats}
          />
        </aside>

        <section
          aria-label='Conversación'
          onDragEnter={onDragOver}
          onDragOver={onDragOver}
          onDragLeave={event => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setDragging(false);
            }
          }}
          onDrop={onDrop}
          className={cn(
            'relative min-w-0 flex-1 flex-col overflow-hidden bg-background',
            showList ? 'hidden md:flex' : 'flex'
          )}
        >
          <header className='flex items-center justify-between gap-3 bg-background px-3 py-2.5 sm:px-5'>
            <div className='flex min-w-0 items-center gap-2.5'>
              <Button
                variant='ghost'
                size='icon'
                className='-ml-1 h-10 w-10 md:hidden'
                onClick={() => setShowList(true)}
                title='Ver conversaciones'
                aria-label='Ver conversaciones'
              >
                <ArrowLeft className='h-5 w-5' aria-hidden />
              </Button>
              <Button
                variant='ghost'
                size='icon'
                className='-ml-1 hidden h-10 w-10 md:inline-flex'
                onClick={toggleCollapsed}
                title={collapsed ? 'Mostrar conversaciones' : 'Ocultar conversaciones'}
                aria-label={collapsed ? 'Mostrar conversaciones' : 'Ocultar conversaciones'}
                aria-expanded={!collapsed}
              >
                {collapsed ? (
                  <PanelLeftOpen className='h-5 w-5' aria-hidden />
                ) : (
                  <PanelLeftClose className='h-5 w-5' aria-hidden />
                )}
              </Button>
              {collapsed ? (
                <Button
                  variant='ghost'
                  size='icon'
                  className='hidden h-10 w-10 md:inline-flex'
                  onClick={newChat}
                  title='Nueva conversación'
                  aria-label='Nueva conversación'
                >
                  <SquarePen className='h-5 w-5' aria-hidden />
                </Button>
              ) : null}
              <div className='min-w-0'>
                <p className='truncate text-[15px] font-semibold text-foreground'>
                  {active?.title ?? 'Agente IA'}
                </p>
                <p className='truncate text-xs text-foreground-secondary'>
                  {chat.agentTyping
                    ? 'Escribiendo…'
                    : usingDemoData
                      ? 'Demostración, nada sale del navegador: prueba «imagen», «archivo», «audio» o «error»'
                      : 'Agente IA'}
                </p>
              </div>
            </div>
            <div className='flex shrink-0 items-center gap-1'>
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold text-foreground',
                  live.pill
                )}
              >
                <span className={cn('h-[7px] w-[7px] rounded-full', live.dot)} aria-hidden />
                {live.text}
              </span>
              <Button
                variant='ghost'
                size='icon'
                className='h-9 w-9'
                onClick={() => setMaximized(value => !value)}
                title={maximized ? 'Restaurar vista' : 'Maximizar el chat'}
                aria-label={maximized ? 'Restaurar vista' : 'Maximizar el chat'}
                aria-pressed={maximized}
              >
                {maximized ? (
                  <Minimize className='h-[18px] w-[18px]' aria-hidden />
                ) : (
                  <Maximize className='h-[18px] w-[18px]' aria-hidden />
                )}
              </Button>
            </div>
          </header>

          <MessageList
            chatId={chat.activeId}
            messages={chat.messages}
            loading={chat.threadLoading}
            error={chat.threadError}
            agentTyping={chat.agentTyping}
            capabilities={chat.capabilities}
            progress={chat.progress}
            canLoadOlder={chat.canLoadOlder}
            loadingOlder={chat.loadingOlder}
            onLoadOlder={chat.loadOlder}
            onRetry={chat.retry}
            onReload={chat.reloadThread}
            onSuggest={text => setPrefill({ id: Date.now(), text })}
          />

          <Composer
            capabilities={chat.capabilities}
            attachments={attachments.items}
            onAddFiles={attachments.addFiles}
            onRemoveAttachment={attachments.remove}
            onSend={chat.send}
            onSent={attachments.clear}
            disabled={!chat.activeId}
            prefill={prefill}
          />

          {dragging ? (
            <div
              aria-hidden
              className='pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-semibold text-foreground'
            >
              <Paperclip className='h-7 w-7 text-primary' />
              Suelta los archivos para adjuntarlos
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

export default ChatPage;
