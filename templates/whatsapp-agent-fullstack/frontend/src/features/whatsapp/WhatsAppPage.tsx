import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  ArrowLeft,
  Info,
  Maximize,
  MessagesSquare,
  Minimize,
  Plus,
  RefreshCw,
  Sparkles,
  UserRound,
} from 'lucide-react';
import { toast } from 'sonner';
import useAuthStore from '@/lib/stores/useAuthStore';
import { WhatsAppIcon } from '@/components/brand/WhatsAppIcon';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { ChatThread } from './components/ChatThread';
import { Composer } from './components/Composer';
import { ContactAvatar } from './components/ContactAvatar';
import { ConversationList } from './components/ConversationList';
import { TemplateDialog } from './components/TemplateDialog';
import { useConversation } from './hooks/useConversation';
import { useConversations } from './hooks/useConversations';
import type { LiveState } from './realtime';
import { isWindowOpen, totalUnread, windowHoursLeft } from './services/mappers';
import {
  markConversationRead,
  pressButton,
  sendAgentMessage,
  sendMedia,
  sendMessage,
  sendTemplate,
  setControl,
  usingDemoData,
} from './services/whatsappService';
import type {
  ButtonOption,
  ChatMessage,
  ControlMode,
  PressApplied,
  SendTemplateInput,
} from './types';

const PRESS_TOAST: Record<PressApplied, string> = {
  mode_changed: 'Listo: la conversación cambió',
  agent_queued: 'El Agente IA está respondiendo',
  recorded: 'Pulsación anotada',
};

const LIVE_LABEL: Record<LiveState, { text: string; pill: string; dot: string }> = {
  connecting: { text: 'Conectando…', pill: 'bg-muted', dot: 'bg-muted-foreground' },
  live: { text: 'En vivo', pill: 'bg-success/10', dot: 'bg-success' },
  offline: { text: 'Sin tiempo real', pill: 'bg-muted', dot: 'bg-muted-foreground' },
  error: { text: 'Tiempo real caído', pill: 'bg-warning-light', dot: 'bg-warning' },
};

const pill = 'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs';

/** How often the 24 hour windows are re-checked while the page is open. */
const CLOCK_MS = 60_000;

/** The tab title without the "(N) " unread prefix this page adds. */
const withoutCounter = (title: string) => title.replace(/^\(\d+\) /, '');

export function WhatsAppPage() {
  const navigate = useNavigate();
  const inbox = useConversations();
  const [selected, setSelected] = useState<string | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [templatePhone, setTemplatePhone] = useState<string | null>(null);
  const [changingControl, setChangingControl] = useState(false);
  // The option being sent.
  const [pressing, setPressing] = useState<{ messageId: string; optionId: string } | null>(null);
  const [maximized, setMaximized] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const thread = useConversation(selected);

  useEffect(() => {
    if (!maximized) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setMaximized(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [maximized]);

  const sessionExpired = inbox.authError || thread.authError;
  useEffect(() => {
    if (sessionExpired) void navigate({ to: '/login' });
  }, [sessionExpired, navigate]);

  // A window closes with nobody writing: tick so the pill and the composer follow.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const conversation = inbox.conversations.find(item => item.phone === selected) ?? null;
  const windowOpen = isWindowOpen(conversation, now);
  const hoursLeft = windowHoursLeft(conversation, now);

  // The open conversation is being read: on opening it, and whenever a new
  // message raises its counter while it stays open.
  const { apply } = inbox;
  const unread = conversation?.unreadCount ?? 0;
  const reading = useRef<string | null>(null);

  // How many were unread right when this conversation was opened, so the
  // "N mensajes no leídos" divider (like WhatsApp's own) can stay in place
  // while the badge itself drops to 0 as soon as it opens.
  const [unreadAtOpen, setUnreadAtOpen] = useState(0);
  useEffect(() => {
    setUnreadAtOpen(conversation?.unreadCount ?? 0);
    // Only re-snapshot when a different conversation is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  useEffect(() => {
    if (!conversation || unread === 0 || reading.current === conversation.phone) return;
    const phone = conversation.phone;
    reading.current = phone;
    apply({ ...conversation, unreadCount: 0 });
    markConversationRead(phone)
      .then(updated => {
        if (updated) apply(updated);
      })
      .catch(() => {
        // The badge comes back with the next inbox update; nothing to tell the user.
      })
      .finally(() => {
        if (reading.current === phone) reading.current = null;
      });
  }, [conversation, unread, apply]);

  // "(3) " in the tab title while the page is open: unread messages at a glance.
  const total = totalUnread(inbox.conversations);
  useEffect(() => {
    const base = withoutCounter(document.title);
    document.title = total > 0 ? `(${total}) ${base}` : base;
  }, [total]);
  useEffect(
    () => () => {
      document.title = withoutCounter(document.title);
    },
    []
  );

  const send = async (text: string) => {
    if (!selected) return;
    try {
      const message = await sendMessage(selected, text);
      if (message) thread.add(message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo enviar el mensaje.');
      throw err;
    }
  };

  const sendFile = async (
    file: File,
    mimeType: string,
    caption: string,
    onProgress: (fraction: number) => void
  ) => {
    if (!selected) return;
    try {
      const message = await sendMedia(selected, file, mimeType, caption, onProgress);
      if (message) thread.add(message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo enviar el archivo.');
      throw err;
    }
  };

  /** A failed message goes out again as a new one, through the same path. */
  const retry = (message: ChatMessage) => send(message.text);

  const sendTemplateMessage = async (input: SendTemplateInput) => {
    const message = await sendTemplate(input);
    toast.success('Plantilla enviada.');
    if (message && input.phone === selected) thread.add(message);
    if (!selected) inbox.reload();
  };

  const openTemplate = (phone: string | null) => {
    setTemplatePhone(phone);
    setTemplateOpen(true);
  };

  /** Who answers; `taken` (assistant mode only) takes or releases it with the AI agent still on. */
  const changeControl = async (mode: ControlMode, taken?: boolean) => {
    if (!conversation || changingControl) return;
    if (conversation.mode === mode && taken === undefined) return;
    setChangingControl(true);
    try {
      const updated = await setControl(conversation.phone, mode, taken);
      if (updated) inbox.apply(updated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo cambiar quién responde.');
    } finally {
      setChangingControl(false);
    }
  };

  /** Presses an option for the customer: same effect as tapping it in WhatsApp. */
  const press = async (message: ChatMessage, option: ButtonOption) => {
    if (!selected || pressing) return;
    const phone = selected;
    setPressing({ messageId: message.id, optionId: option.id });
    try {
      const result = await pressButton(phone, message.id, option.id);
      if (result.conversation) inbox.apply(result.conversation);
      if (result.notice && phone === selected) thread.add(result.notice);
      toast.success(PRESS_TOAST[result.applied]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo pulsar la opción.');
    } finally {
      setPressing(null);
    }
  };

  /** A team message while the conversation is taken: the customer sees it and the agent answers. */
  const sendToAgent = async (text: string) => {
    if (!selected) return;
    try {
      const message = await sendAgentMessage(selected, text);
      if (message) thread.add(message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo enviar el mensaje.');
      throw err;
    }
  };

  const live = LIVE_LABEL[thread.live];
  const mode = conversation?.mode ?? 'assistant';
  const takenBy = mode === 'assistant' ? (conversation?.takenBy ?? null) : null;
  const me = useAuthStore(state => state.user);
  const takenByMe = Boolean(takenBy) && (takenBy === me?.email || takenBy === me?.username);
  const segment =
    'flex h-9 items-center gap-1.5 rounded-[9px] px-3 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60';

  return (
    <div
      className={cn(
        'flex min-h-0 flex-col gap-4',
        maximized ? 'fixed inset-0 z-40 h-dvh bg-background p-3 sm:p-6' : 'h-full'
      )}
    >
      <div className='flex flex-wrap items-end justify-between gap-3'>
        <div>
          <h1 className='flex items-center gap-2.5 text-2xl font-bold leading-tight text-foreground'>
            <span className='flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-whatsapp text-whatsapp-foreground'>
              <WhatsAppIcon className='h-[22px] w-[22px]' />
            </span>
            WhatsApp
          </h1>
          <p className='mt-1 text-sm text-foreground-secondary'>
            {usingDemoData
              ? 'Datos de demostración: nada sale del navegador.'
              : 'Conversaciones de tu número de WhatsApp Business.'}
          </p>
        </div>
        <div className='flex items-center gap-2'>
          <Button
            variant='outline'
            size='icon'
            className='h-11 w-11 rounded-[10px]'
            onClick={() => setMaximized(value => !value)}
            title={maximized ? 'Restaurar vista' : 'Maximizar conversaciones'}
            aria-label={maximized ? 'Restaurar vista' : 'Maximizar conversaciones'}
            aria-pressed={maximized}
          >
            {maximized ? (
              <Minimize className='h-[18px] w-[18px]' aria-hidden />
            ) : (
              <Maximize className='h-[18px] w-[18px]' aria-hidden />
            )}
          </Button>
          <Button
            variant='outline'
            size='icon'
            className='h-11 w-11 rounded-[10px]'
            onClick={inbox.reload}
            title='Recargar'
            aria-label='Recargar'
          >
            <RefreshCw className='h-[18px] w-[18px]' aria-hidden />
          </Button>
          <Button className='h-11 rounded-[10px] font-semibold' onClick={() => openTemplate(null)}>
            <Plus className='h-4 w-4' aria-hidden />
            Nueva conversación
          </Button>
        </div>
      </div>

      <div className={cn('flex flex-1 gap-4', maximized ? 'min-h-0' : 'min-h-[28rem]')}>
        <aside
          aria-label='Conversaciones'
          className={cn(
            'w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-border bg-card md:w-80 lg:w-[22rem]',
            selected ? 'hidden md:flex' : 'flex'
          )}
        >
          {inbox.error ? (
            <p className='px-4 py-10 text-center text-sm text-destructive-strong'>{inbox.error}</p>
          ) : (
            <ConversationList
              conversations={inbox.conversations}
              selected={selected}
              onSelect={setSelected}
              loading={inbox.loading}
              now={now}
            />
          )}
        </aside>

        {selected ? (
          <ChatThread
            messages={thread.messages}
            unreadCount={unreadAtOpen}
            loading={thread.loading}
            error={thread.error}
            onReload={thread.reload}
            onRetry={windowOpen ? retry : undefined}
            canLoadOlder={thread.canLoadOlder}
            loadingOlder={thread.loadingOlder}
            onLoadOlder={thread.loadOlder}
            onMediaExpired={thread.reload}
            onPressOption={(message, option) => void press(message, option)}
            pressing={pressing}
            windowOpen={windowOpen}
            header={
              <div className='flex flex-wrap items-center justify-between gap-2.5'>
                <div className='flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2'>
                  <div className='flex min-w-0 items-center gap-2.5'>
                    <Button
                      variant='ghost'
                      size='icon'
                      className='-ml-2 h-11 w-11 md:hidden'
                      onClick={() => setSelected(null)}
                      title='Volver'
                      aria-label='Volver'
                    >
                      <ArrowLeft className='h-5 w-5' aria-hidden />
                    </Button>
                    <ContactAvatar
                      name={conversation?.name ?? ''}
                      phone={selected}
                      className='size-10'
                    />
                    <div className='min-w-0'>
                      <p className='truncate text-[15px] font-semibold text-foreground'>
                        {conversation?.name || `+${selected}`}
                      </p>
                      <p className='text-xs text-foreground-secondary'>+{selected}</p>
                    </div>
                  </div>
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className={cn(pill, 'font-semibold text-foreground', live.pill)}>
                      <span className={cn('h-[7px] w-[7px] rounded-full', live.dot)} aria-hidden />
                      {live.text}
                    </span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type='button'
                          className={cn(
                            pill,
                            'cursor-help focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                            windowOpen
                              ? 'bg-muted font-medium text-foreground'
                              : 'bg-warning-light font-semibold text-warning-strong'
                          )}
                        >
                          {windowOpen
                            ? `Puedes responder · quedan ${hoursLeft} h`
                            : 'Requiere plantilla para responder'}
                          <Info className='h-3.5 w-3.5' aria-hidden />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent className='max-w-72 text-sm leading-relaxed'>
                        {windowOpen
                          ? 'Puedes enviar mensajes durante las 24 horas siguientes al último mensaje del contacto. Cada nuevo mensaje suyo reinicia el plazo. Al vencer, necesitas una plantilla aprobada para volver a escribirle.'
                          : 'El plazo para enviar mensajes terminó o el contacto aún no ha escrito. Envía una plantilla aprobada para retomar la conversación. Cuando el contacto responda, tendrás 24 horas para enviar mensajes.'}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                </div>
                <div
                  role='group'
                  aria-label='Quién responde'
                  className='flex items-center gap-1 rounded-xl bg-muted p-1'
                >
                  <button
                    type='button'
                    aria-pressed={mode === 'assistant'}
                    onClick={() => void changeControl('assistant')}
                    disabled={!conversation || changingControl}
                    title='Las respuestas automáticas contestan esta conversación'
                    className={cn(
                      segment,
                      mode === 'assistant'
                        ? 'bg-agent-strong text-agent-foreground shadow-sm'
                        : 'text-foreground-secondary hover:text-foreground'
                    )}
                  >
                    <Sparkles className='h-4 w-4' aria-hidden />
                    Agente IA
                  </button>
                  <button
                    type='button'
                    aria-pressed={mode === 'human'}
                    onClick={() => void changeControl('human')}
                    disabled={!conversation || changingControl}
                    title='Pausa las respuestas automáticas mientras atiendes'
                    className={cn(
                      segment,
                      mode === 'human'
                        ? 'bg-card text-foreground shadow-sm'
                        : 'text-foreground-secondary hover:text-foreground'
                    )}
                  >
                    <UserRound className='h-4 w-4' aria-hidden />
                    Persona
                  </button>
                </div>
              </div>
            }
            footer={
              <>
                {conversation?.pendingChoice ? (
                  <p role='status' className='bg-muted px-4 py-2 text-xs text-foreground-secondary'>
                    Esperando que el cliente elija entre el asistente y una persona.
                  </p>
                ) : null}
                <Composer
                  windowOpen={windowOpen}
                  mode={mode}
                  onSend={send}
                  onSendMedia={sendFile}
                  onTemplate={() => openTemplate(selected)}
                  onTakeOver={() => void changeControl('assistant', true)}
                  takingOver={changingControl}
                  takenBy={takenBy}
                  takenByMe={takenByMe}
                  onAgentSend={sendToAgent}
                  onRelease={() => void changeControl('assistant', false)}
                />
              </>
            }
          />
        ) : (
          <div className='chat-wallpaper hidden flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-border text-sm text-foreground-secondary md:flex'>
            <span className='flex h-12 w-12 items-center justify-center rounded-full bg-card shadow-sm'>
              <MessagesSquare className='h-6 w-6' aria-hidden />
            </span>
            <p className='rounded-full bg-card px-3 py-1 shadow-sm'>Elige una conversación.</p>
          </div>
        )}
      </div>

      <TemplateDialog
        open={templateOpen}
        onOpenChange={setTemplateOpen}
        phone={templatePhone}
        onSend={sendTemplateMessage}
      />
    </div>
  );
}

export default WhatsAppPage;
