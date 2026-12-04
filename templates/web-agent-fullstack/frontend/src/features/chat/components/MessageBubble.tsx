import { memo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  ImageOff,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ArkhoMark } from '@/components/brand/ArkhoMark';
import { cn } from '@/lib/utils';
import { formatBytes } from '../services/attachments';
import { isLocal } from '../services/mappers';
import type { ChatMessage, MessageMedia } from '../types';
import { Markdown } from './Markdown';
import { Transcript } from './Transcript';
import { VoicePlayer } from './VoicePlayer';

const hour = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' });

/** "14:05". */
export const timeOf = (iso: string) => hour.format(new Date(iso));

interface MediaProps {
  message: ChatMessage;
  media: MessageMedia;
  /** The file's URL stopped working (they expire): asks the chat for fresh ones. */
  onRefresh: () => void;
}

function BrokenMedia({ text, onRefresh }: { text: string; onRefresh?: () => void }) {
  return (
    <p className='flex items-center gap-2 rounded-xl bg-muted px-3 py-2 text-xs text-foreground-secondary'>
      <ImageOff className='h-4 w-4 shrink-0' aria-hidden />
      <span>{text}</span>
      {onRefresh ? (
        <button
          type='button'
          onClick={onRefresh}
          className='font-semibold text-primary underline-offset-2 hover:underline'
        >
          Recargar
        </button>
      ) : null}
    </p>
  );
}

function ImageMedia({ message, media, onRefresh }: MediaProps) {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [open, setOpen] = useState(false);
  if (!media.url) return <BrokenMedia text='La imagen no está disponible.' />;
  if (state === 'error') {
    return <BrokenMedia text='No se pudo cargar la imagen.' onRefresh={onRefresh} />;
  }
  const alt = message.text || media.name || 'Imagen';
  return (
    <div className={cn('relative', state === 'loading' && 'min-h-28 min-w-40')}>
      {state === 'loading' ? (
        <span className='absolute inset-0 flex items-center justify-center rounded-xl bg-muted'>
          <Loader2 className='h-5 w-5 animate-spin text-foreground-secondary' aria-hidden />
          <span className='sr-only'>Cargando imagen…</span>
        </span>
      ) : null}
      <button
        type='button'
        onClick={() => setOpen(true)}
        aria-label='Ver la imagen en tamaño completo'
        className='block overflow-hidden rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      >
        <img
          src={media.url}
          alt={alt}
          onLoad={() => setState('ready')}
          onError={() => setState('error')}
          className={cn(
            'block max-h-72 w-full object-cover sm:max-w-xs',
            state === 'loading' && 'opacity-0'
          )}
        />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className='max-w-4xl'>
          <DialogHeader>
            <DialogTitle className='truncate'>{media.name || 'Imagen'}</DialogTitle>
            <DialogDescription>{message.text || 'Imagen de la conversación'}</DialogDescription>
          </DialogHeader>
          <img
            src={media.url}
            alt={alt}
            className='max-h-[75vh] w-full rounded-lg object-contain'
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function fileIcon(contentType: string) {
  if (
    contentType.includes('sheet') ||
    contentType.includes('excel') ||
    contentType === 'text/csv'
  ) {
    return FileSpreadsheet;
  }
  if (
    contentType.startsWith('text/') ||
    contentType.includes('pdf') ||
    contentType.includes('word')
  ) {
    return FileText;
  }
  return FileIcon;
}

function FileMedia({ media }: MediaProps) {
  const Icon = fileIcon(media.contentType);
  const body = (
    <>
      <span className='flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary'>
        <Icon className='h-5 w-5' aria-hidden />
      </span>
      <span className='flex min-w-0 flex-1 flex-col'>
        <span className='truncate text-sm font-semibold text-foreground'>
          {media.name || 'Archivo'}
        </span>
        <span className='text-xs text-foreground-secondary'>
          {formatBytes(media.size)}
          {media.contentType
            ? ` · ${media.contentType.split('/')[1]?.toUpperCase().slice(0, 12)}`
            : ''}
        </span>
      </span>
      {media.url ? (
        <Download className='h-4 w-4 shrink-0 text-foreground-secondary' aria-hidden />
      ) : null}
    </>
  );
  const style =
    'flex w-72 max-w-full items-center gap-3 rounded-xl border border-border/70 bg-background/70 p-2';
  return media.url ? (
    <a
      href={media.url}
      download={media.name || undefined}
      target='_blank'
      rel='noreferrer noopener'
      aria-label={`Descargar ${media.name || 'el archivo'}`}
      className={cn(
        style,
        'transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      )}
    >
      {body}
    </a>
  ) : (
    <div className={style}>{body}</div>
  );
}

interface MessageBubbleProps {
  message: ChatMessage;
  /** Upload progress (0 to 1) while the message's file goes up. */
  progress?: number;
  onRetry: (message: ChatMessage) => void;
  onRefreshMedia: () => void;
}

/** One message: the user's on the right, the agent's on the left. */
export const MessageBubble = memo(function MessageBubble({
  message,
  progress,
  onRetry,
  onRefreshMedia,
}: MessageBubbleProps) {
  const [copied, setCopied] = useState(false);
  const mine = message.role === 'user';
  const failed = message.status === 'failed';
  const sending = message.status === 'sending';
  const media = message.media;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('No se pudo copiar el mensaje.');
    }
  };

  const time = (
    <time dateTime={message.createdAt} className='tabular-nums'>
      {timeOf(message.createdAt)}
    </time>
  );

  return (
    <div
      role='group'
      aria-label={mine ? 'Mensaje tuyo' : 'Mensaje del agente'}
      className={cn(
        'group/message flex w-full items-start gap-3 animate-in fade-in slide-in-from-bottom-1 duration-200',
        mine ? 'justify-end' : 'justify-start'
      )}
    >
      {mine ? null : <ArkhoMark tile size={28} className='mt-0.5' />}

      <div
        className={cn(
          'flex flex-col',
          mine ? 'max-w-[85%] items-end sm:max-w-[75%]' : 'min-w-0 flex-1'
        )}
      >
        <div
          className={cn(
            'flex flex-col gap-2 text-[15px] leading-7 break-words',
            mine ? 'rounded-3xl bg-muted px-4 py-2.5 text-foreground' : 'text-foreground',
            failed && 'border border-destructive/60',
            sending && 'opacity-80'
          )}
        >
          {media && message.type === 'image' ? (
            <ImageMedia message={message} media={media} onRefresh={onRefreshMedia} />
          ) : null}
          {media && message.type === 'file' ? (
            <FileMedia message={message} media={media} onRefresh={onRefreshMedia} />
          ) : null}
          {media && message.type === 'audio' ? (
            media.url ? (
              <VoicePlayer
                key={media.url}
                url={media.url}
                voice
                knownDuration={media.durationSeconds}
                onError={onRefreshMedia}
                footer={time}
              />
            ) : (
              <BrokenMedia text='El audio no está disponible.' />
            )
          ) : null}

          {message.type === 'audio' ? (
            message.text ? (
              <Transcript text={message.text} />
            ) : null
          ) : message.text ? (
            mine ? (
              <p className='whitespace-pre-wrap'>{message.text}</p>
            ) : (
              <Markdown>{message.text}</Markdown>
            )
          ) : null}

          {sending && progress !== undefined && progress < 1 ? (
            <div
              role='progressbar'
              aria-label='Subiendo el archivo'
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
              className='h-1.5 w-full overflow-hidden rounded-full bg-foreground/10'
            >
              <div
                className='h-full rounded-full bg-primary transition-[width]'
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
          ) : null}
        </div>

        <div className='mt-1 flex min-h-5 items-center gap-2 px-1 text-xs text-foreground-secondary'>
          {message.type === 'audio' && media?.url ? null : time}
          {sending ? (
            <span className='flex items-center gap-1'>
              <Loader2 className='h-3 w-3 animate-spin' aria-hidden />
              Enviando…
            </span>
          ) : null}
          {failed ? (
            <span className='flex items-center gap-1.5 text-destructive'>
              <AlertCircle className='h-3.5 w-3.5 shrink-0' aria-hidden />
              <span>
                {message.error ||
                  (isLocal(message) ? 'No se pudo enviar.' : 'El agente no pudo responder.')}
              </span>
              <button
                type='button'
                onClick={() => onRetry(message)}
                className='inline-flex items-center gap-1 font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
              >
                <RotateCcw className='h-3 w-3' aria-hidden />
                Reintentar
              </button>
            </span>
          ) : null}
          {!mine && message.text && message.type !== 'audio' ? (
            <button
              type='button'
              onClick={() => void copy()}
              aria-label='Copiar mensaje'
              className={cn(
                'flex h-5 w-5 items-center justify-center rounded opacity-0 transition-opacity focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover/message:opacity-100',
                copied ? 'text-success' : 'hover:text-foreground'
              )}
            >
              {copied ? <Check className='h-3.5 w-3.5' /> : <Copy className='h-3.5 w-3.5' />}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
});
