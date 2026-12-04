import { useCallback, useEffect, useRef, useState } from 'react';

export interface Recording {
  blob: Blob;
  durationSeconds: number;
  /** The MIME type without parameters, e.g. `audio/webm`. */
  contentType: string;
  /** A file name with the right extension. */
  filename: string;
}

type RecorderState = 'idle' | 'starting' | 'recording';

/** The formats a browser may record in, best first. */
const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

const EXTENSION: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
};

export const recordingSupported = () =>
  typeof navigator !== 'undefined' &&
  Boolean(navigator.mediaDevices?.getUserMedia) &&
  typeof MediaRecorder !== 'undefined';

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder.isTypeSupported !== 'function') return undefined;
  return MIME_CANDIDATES.find(type => MediaRecorder.isTypeSupported(type));
}

/** What went wrong with the microphone, in the user's words. */
function describe(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'No tenemos permiso para usar el micrófono. Actívalo en la barra de direcciones del navegador.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No encontramos un micrófono conectado.';
  }
  return 'No se pudo usar el micrófono. Intenta nuevamente.';
}

interface Options {
  /** Recording stops by itself at this length. */
  maxSeconds: number;
  /** Called with the finished recording when it stops (not when it is cancelled). */
  onFinish: (recording: Recording) => void;
}

/**
 * A voice note recorder over `MediaRecorder`: start, stop (delivers the file) or
 * cancel (throws it away), with the elapsed seconds and a limit that stops it.
 * The microphone is released as soon as it ends, and on unmount.
 */
export function useVoiceRecorder({ maxSeconds, onFinish }: Options) {
  const [state, setState] = useState<RecorderState>('idle');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const startedAt = useRef(0);
  const timer = useRef<number | null>(null);
  const discard = useRef(false);
  const finish = useRef(onFinish);
  finish.current = onFinish;
  const max = useRef(maxSeconds);
  max.current = maxSeconds;

  const release = useCallback(() => {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
    recorder.current = null;
  }, []);

  const stop = useCallback(() => {
    const active = recorder.current;
    if (active && active.state !== 'inactive') active.stop();
  }, []);

  const cancel = useCallback(() => {
    discard.current = true;
    const active = recorder.current;
    if (active && active.state !== 'inactive') active.stop();
    else release();
    setState('idle');
    setSeconds(0);
  }, [release]);

  const start = useCallback(async () => {
    if (state !== 'idle') return;
    setError(null);
    if (!recordingSupported()) {
      setError('Este navegador no permite grabar audio.');
      return;
    }
    setState('starting');
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.current = media;
      const mimeType = pickMimeType();
      const active = new MediaRecorder(media, mimeType ? { mimeType } : undefined);
      recorder.current = active;
      chunks.current = [];
      discard.current = false;
      active.ondataavailable = event => {
        if (event.data.size > 0) chunks.current.push(event.data);
      };
      active.onstop = () => {
        const elapsed = Math.max(1, Math.round((Date.now() - startedAt.current) / 1000));
        const type = (active.mimeType || mimeType || 'audio/webm').split(';')[0]!.toLowerCase();
        const blob = new Blob(chunks.current, { type: active.mimeType || mimeType || type });
        const keep = !discard.current && blob.size > 0;
        release();
        setState('idle');
        setSeconds(0);
        if (!keep) return;
        const stamp = new Date().toTimeString().slice(0, 5).replace(':', '');
        finish.current({
          blob,
          durationSeconds: Math.min(elapsed, max.current),
          contentType: type,
          filename: `nota-de-voz-${stamp}.${EXTENSION[type] ?? 'webm'}`,
        });
      };
      active.onerror = () => {
        discard.current = true;
        setError('La grabación se interrumpió. Intenta nuevamente.');
        release();
        setState('idle');
      };
      startedAt.current = Date.now();
      active.start();
      setState('recording');
      timer.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAt.current) / 1000);
        setSeconds(elapsed);
        if (elapsed >= max.current) stop();
      }, 250);
    } catch (reason) {
      release();
      setState('idle');
      setError(describe(reason));
    }
  }, [state, release, stop]);

  // Leaving the screen never leaves the microphone on.
  useEffect(
    () => () => {
      discard.current = true;
      const active = recorder.current;
      if (active && active.state !== 'inactive') active.stop();
      release();
    },
    [release]
  );

  return { state, seconds, error, start, stop, cancel, clearError: () => setError(null) };
}
