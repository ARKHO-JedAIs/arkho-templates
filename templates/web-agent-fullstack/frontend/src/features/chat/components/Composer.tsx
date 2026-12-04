import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  ArrowUp,
  FileAudio,
  FileText,
  Loader2,
  Mic,
  Paperclip,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { type Recording, recordingSupported, useVoiceRecorder } from '../hooks/useVoiceRecorder';
import {
  MAX_TEXT_LENGTH,
  acceptOf,
  canAttach,
  canRecord,
  checkAttachment,
  formatBytes,
  toPending,
} from '../services/attachments';
import type { ChatCapabilities, PendingAttachment } from '../types';
import { clock } from './VoicePlayer';

interface ComposerProps {
  capabilities: ChatCapabilities;
  attachments: PendingAttachment[];
  onAddFiles: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  /** Sends the text and the files, or a voice note alone (text empty). */
  onSend: (text: string, attachments: PendingAttachment[]) => void;
  /** Clears the files once they went into a message. */
  onSent: () => void;
  disabled?: boolean;
  /** A suggestion to put in the box (a new `id` each time, so the same text can come twice). */
  prefill?: { id: number; text: string } | null;
}

function AttachmentChip({
  item,
  onRemove,
}: {
  item: PendingAttachment;
  onRemove: (id: string) => void;
}) {
  const Icon = item.type === 'audio' ? FileAudio : FileText;
  return (
    <li className='relative flex w-44 shrink-0 items-center gap-2 rounded-xl border border-border bg-card p-1.5 pr-8'>
      {item.type === 'image' && item.previewUrl ? (
        <img src={item.previewUrl} alt='' className='h-10 w-10 shrink-0 rounded-lg object-cover' />
      ) : (
        <span className='flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary'>
          <Icon className='h-5 w-5' aria-hidden />
        </span>
      )}
      <span className='flex min-w-0 flex-col'>
        <span className='truncate text-xs font-semibold text-foreground'>{item.name}</span>
        <span className='text-[11px] text-foreground-secondary'>{formatBytes(item.size)}</span>
      </span>
      <button
        type='button'
        onClick={() => onRemove(item.id)}
        aria-label={`Quitar ${item.name}`}
        className='absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full text-foreground-secondary hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      >
        <X className='h-3.5 w-3.5' aria-hidden />
      </button>
    </li>
  );
}

/** The bar that replaces the input while a voice note is being recorded. */
function RecordingBar({
  seconds,
  max,
  onCancel,
  onStop,
}: {
  seconds: number;
  max: number;
  onCancel: () => void;
  onStop: () => void;
}) {
  return (
    <div
      role='group'
      aria-label='Grabando nota de voz'
      className='flex items-center gap-3 rounded-[22px] bg-background-secondary px-2 py-1.5'
    >
      <Button
        type='button'
        variant='ghost'
        size='icon'
        className='h-9 w-9 shrink-0 rounded-full text-destructive hover:text-destructive'
        onClick={onCancel}
        aria-label='Cancelar grabación'
        title='Cancelar'
      >
        <Trash2 className='h-[18px] w-[18px]' aria-hidden />
      </Button>
      <span className='flex items-center gap-2 text-sm font-semibold tabular-nums text-foreground'>
        <span className='h-2.5 w-2.5 animate-pulse rounded-full bg-destructive' aria-hidden />
        <span aria-live='off'>{clock(seconds)}</span>
        <span className='text-xs font-normal text-foreground-secondary'>/ {clock(max)}</span>
      </span>
      <span className='flex h-6 flex-1 items-center justify-center gap-[3px]' aria-hidden>
        {Array.from({ length: 24 }, (_, index) => (
          <span
            key={index}
            className='w-[3px] animate-pulse rounded-full bg-primary/60'
            style={{
              height: `${30 + ((index * 37) % 70)}%`,
              animationDelay: `${(index % 6) * 120}ms`,
            }}
          />
        ))}
      </span>
      <Button
        type='button'
        size='icon'
        className='h-9 w-9 shrink-0 rounded-full'
        onClick={onStop}
        aria-label='Enviar nota de voz'
        title='Enviar nota de voz'
      >
        <Square className='h-4 w-4 fill-current' aria-hidden />
      </Button>
    </div>
  );
}

/**
 * Where the user writes: text (Enter sends, Shift+Enter breaks the line), files by
 * picker, drop or paste, and voice notes. A voice note is sent as soon as it stops.
 */
export function Composer({
  capabilities,
  attachments,
  onAddFiles,
  onRemoveAttachment,
  onSend,
  onSent,
  disabled,
  prefill,
}: ComposerProps) {
  const [text, setText] = useState('');
  const lastPrefill = useRef<number | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const attachable = canAttach(capabilities);
  const recordable = canRecord(capabilities) && recordingSupported();

  const sendRecording = (recording: Recording) => {
    const check = checkAttachment(
      { name: recording.filename, type: recording.contentType, size: recording.blob.size },
      capabilities
    );
    if (!check.ok) {
      toast.error(check.error);
      return;
    }
    onSend('', [toPending(recording.blob, recording.filename, check, recording.durationSeconds)]);
  };

  const recorder = useVoiceRecorder({
    maxSeconds: capabilities.maxAudioSeconds,
    onFinish: sendRecording,
  });

  useEffect(() => {
    if (!prefill || lastPrefill.current === prefill.id) return;
    lastPrefill.current = prefill.id;
    setText(prefill.text);
    // The caret goes to the end, ready to finish the sentence.
    requestAnimationFrame(() => {
      const element = field.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(prefill.text.length, prefill.text.length);
    });
  }, [prefill]);

  const body = text.trim();
  const canSend = !disabled && (body.length > 0 || attachments.length > 0);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    onSend(body, attachments);
    setText('');
    onSent();
    field.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    // Cleared so picking the same file again still fires a change.
    event.target.value = '';
    if (files.length > 0) onAddFiles(files);
  };

  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0 || !attachable) return;
    event.preventDefault();
    onAddFiles(files);
  };

  const recording = recorder.state === 'recording';

  return (
    <form onSubmit={submit} className='flex flex-col gap-2 bg-background px-3 pb-4 pt-1 sm:px-6'>
      <div className='mx-auto flex w-full max-w-3xl flex-col gap-2'>
        {recorder.error ? (
          <p
            role='alert'
            className='flex items-start justify-between gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive'
          >
            <span>{recorder.error}</span>
            <button
              type='button'
              onClick={recorder.clearError}
              aria-label='Cerrar aviso'
              className='shrink-0 rounded hover:opacity-70'
            >
              <X className='h-3.5 w-3.5' aria-hidden />
            </button>
          </p>
        ) : null}

        {attachments.length > 0 && !recording ? (
          <ul aria-label='Archivos por enviar' className='flex gap-2 overflow-x-auto pb-1'>
            {attachments.map(item => (
              <AttachmentChip key={item.id} item={item} onRemove={onRemoveAttachment} />
            ))}
          </ul>
        ) : null}

        {recording ? (
          <RecordingBar
            seconds={recorder.seconds}
            max={capabilities.maxAudioSeconds}
            onCancel={recorder.cancel}
            onStop={recorder.stop}
          />
        ) : (
          <div className='flex flex-col rounded-3xl border border-border bg-background px-3 pb-2 pt-2 shadow-sm focus-within:border-foreground/30'>
            <Textarea
              ref={field}
              value={text}
              onChange={event => setText(event.target.value)}
              onKeyDown={onKeyDown}
              onPaste={paste}
              placeholder={
                attachments.length > 0
                  ? 'Añade un comentario (opcional)'
                  : 'Escribe un mensaje · Enter envía, Shift+Enter salta de línea'
              }
              rows={1}
              maxLength={MAX_TEXT_LENGTH}
              disabled={disabled}
              className='max-h-48 min-h-10 resize-none rounded-[22px] border-0 bg-transparent px-2 py-2 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 [field-sizing:content]'
              aria-label='Mensaje'
            />
            <div className='flex items-center gap-1'>
            {attachable ? (
              <>
                <input
                  ref={picker}
                  type='file'
                  multiple
                  accept={acceptOf(capabilities)}
                  onChange={pick}
                  className='hidden'
                  aria-hidden
                  tabIndex={-1}
                />
                <Button
                  type='button'
                  variant='ghost'
                  size='sm'
                  className='h-9 shrink-0 gap-2 rounded-full px-3 text-foreground-secondary'
                  onClick={() => picker.current?.click()}
                  disabled={disabled}
                  title='Adjuntar archivos o imágenes'
                  aria-label='Adjuntar archivos'
                >
                  <Paperclip className='h-[18px] w-[18px]' aria-hidden />
                  <span className='text-sm font-normal'>Adjuntar</span>
                </Button>
              </>
            ) : null}
              <span className='flex-1' />
            {recordable && body.length === 0 && attachments.length === 0 ? (
              <Button
                type='button'
                size='icon'
                variant='ghost'
                className='h-10 w-10 shrink-0 rounded-full text-foreground-secondary'
                onClick={() => void recorder.start()}
                disabled={disabled || recorder.state === 'starting'}
                title='Grabar una nota de voz'
                aria-label='Grabar nota de voz'
              >
                {recorder.state === 'starting' ? (
                  <Loader2 className='h-[18px] w-[18px] animate-spin' aria-hidden />
                ) : (
                  <Mic className='h-[18px] w-[18px]' aria-hidden />
                )}
              </Button>
            ) : (
              <Button
                type='submit'
                size='icon'
                className={cn('h-10 w-10 shrink-0 rounded-xl')}
                disabled={!canSend}
                title='Enviar'
                aria-label='Enviar'
              >
                <ArrowUp className='h-[18px] w-[18px]' aria-hidden />
              </Button>
            )}
            </div>
          </div>
        )}
        {text.length > MAX_TEXT_LENGTH - 200 ? (
          <p className='text-right text-[11px] tabular-nums text-foreground-secondary'>
            {text.length} / {MAX_TEXT_LENGTH}
          </p>
        ) : null}
        <p className='text-center text-xs text-foreground-secondary'>
          La IA puede cometer errores. Verifica la información importante.
        </p>
      </div>
    </form>
  );
}
