import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Mic, Pause, Play } from 'lucide-react';
import { cn } from '@/lib/utils';

const BARS = 40;
const SPEEDS = [1, 1.5, 2] as const;

/**
 * Bar heights (0.15 to 1) that look like a voice note's waveform. Reading the
 * real one would mean downloading and decoding the whole file, which a
 * presigned media URL does not allow from the browser (no CORS), so the shape
 * is derived from the URL's file name: the same audio always draws the same.
 * Speech is drawn as it sounds: the loudness wanders from bar to bar instead of
 * jumping, with short pauses between words and a softer start and end.
 */
export function waveform(seed: string, bars = BARS): number[] {
  let state = 0;
  for (const char of seed) state = (state * 31 + char.charCodeAt(0)) >>> 0;
  const next = () => {
    state = (state * 1103515245 + 12345) >>> 0;
    return (state >>> 8) / 0x1000000;
  };
  let level = 0.55;
  return Array.from({ length: bars }, (_, index) => {
    level = Math.max(0.2, Math.min(1, level + (next() - 0.5) * 0.85));
    const pause = next() < 0.08;
    const jitter = 0.78 + next() * 0.22;
    const taper = Math.min(1, 0.55 + 0.15 * Math.min(index, bars - 1 - index));
    const height = pause ? 0.15 + next() * 0.08 : level * jitter * taper;
    return Math.round(Math.max(0.15, Math.min(1, height)) * 1000) / 1000;
  });
}

/** "75" -> "1:15" */
export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

interface VoicePlayerProps {
  url: string;
  /** A voice note (recorded in the chat) shows a microphone; another audio file does not. */
  voice?: boolean;
  /** The duration, when the message already knows it: shown before the file loads. */
  knownDuration?: number;
  onReady?: () => void;
  onError?: () => void;
  /** The message's time and status, on the same line as the duration. */
  footer?: ReactNode;
}

/** An audio message: play, waveform with progress, time and speed. */
export function VoicePlayer({
  url,
  voice,
  knownDuration,
  onReady,
  onError,
  footer,
}: VoicePlayerProps) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [measured, setMeasured] = useState(0);
  const [current, setCurrent] = useState(0);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const bars = useMemo(() => waveform(url.split('?')[0] ?? url), [url]);
  // Recorded files often report an infinite duration until played: the known one is used then.
  const duration = Number.isFinite(measured) && measured > 0 ? measured : (knownDuration ?? 0);
  const progress = duration > 0 ? Math.min(1, current / duration) : 0;

  const toggle = () => {
    const element = audio.current;
    if (!element) return;
    if (element.paused) void element.play().catch(() => setPlaying(false));
    else element.pause();
  };

  const seek = (fraction: number) => {
    const element = audio.current;
    if (!element || !duration) return;
    element.currentTime = Math.max(0, Math.min(1, fraction)) * duration;
    setCurrent(element.currentTime);
  };

  const nextSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!;
    setSpeed(next);
    if (audio.current) audio.current.playbackRate = next;
  };

  return (
    <div className='flex w-72 max-w-full items-center gap-1.5 py-0.5 sm:w-80'>
      <audio
        ref={audio}
        src={url}
        preload='metadata'
        onLoadedMetadata={event => {
          setMeasured(event.currentTarget.duration);
          onReady?.();
        }}
        onTimeUpdate={event => setCurrent(event.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrent(0);
        }}
        onError={() => onError?.()}
        className='hidden'
      >
        <track kind='captions' />
      </audio>

      {/* The speed takes the microphone's place once the audio starts. */}
      {playing || current > 0 ? (
        <button
          type='button'
          onClick={nextSpeed}
          aria-label={`Velocidad ${speed}x`}
          className='flex h-7 min-w-[2.75rem] shrink-0 items-center justify-center rounded-full bg-foreground-secondary/80 px-2 text-xs font-bold text-card hover:bg-foreground-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
        >
          {String(speed).replace('.', ',')}×
        </button>
      ) : voice ? (
        <span className='flex h-7 min-w-[2.75rem] shrink-0 items-center justify-center' aria-hidden>
          <Mic className='h-5 w-5 text-primary' />
        </span>
      ) : null}

      <button
        type='button'
        onClick={toggle}
        aria-label={playing ? 'Pausar' : 'Reproducir'}
        className='flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-foreground-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      >
        {playing ? (
          <Pause className='h-6 w-6 fill-current' aria-hidden />
        ) : (
          <Play className='ml-0.5 h-6 w-6 fill-current' aria-hidden />
        )}
      </button>

      <div className='flex min-w-0 flex-1 flex-col gap-0.5 pt-3'>
        <div
          role='slider'
          tabIndex={0}
          aria-label={voice ? 'Avance de la nota de voz' : 'Avance del audio'}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(current)}
          aria-valuetext={`${clock(current)} de ${clock(duration)}`}
          onClick={event => {
            const box = event.currentTarget.getBoundingClientRect();
            seek((event.clientX - box.left) / box.width);
          }}
          onKeyDown={event => {
            if (event.key === 'ArrowRight') seek(progress + 0.05);
            else if (event.key === 'ArrowLeft') seek(progress - 0.05);
            else if (event.key === ' ' || event.key === 'Enter') {
              event.preventDefault();
              toggle();
            }
          }}
          className='relative flex h-8 cursor-pointer items-center justify-between rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
        >
          {bars.map((height, index) => (
            <span
              key={index}
              aria-hidden
              style={{ height: `${Math.round(height * 100)}%` }}
              className={cn(
                'w-[3px] shrink-0 rounded-full transition-colors duration-150',
                (index + 0.5) / bars.length <= progress
                  ? 'bg-primary'
                  : 'bg-foreground-secondary/30'
              )}
            />
          ))}
          <span
            aria-hidden
            className='absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary shadow ring-2 ring-card'
            style={{ left: `${progress * 100}%` }}
          />
        </div>
        <div className='flex items-center justify-between gap-2 text-[11px] tabular-nums text-foreground-secondary'>
          <span>{clock(playing || current > 0 ? current : duration)}</span>
          {footer}
        </div>
      </div>
    </div>
  );
}
