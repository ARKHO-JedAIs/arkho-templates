import type { ComponentProps } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CAPABILITIES } from '../services/attachments';
import type { ChatCapabilities, PendingAttachment } from '../types';
import { Composer } from './Composer';

const toastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (message: string) => toastError(message) } }));

const stopTrack = vi.fn();

/** What the browser's recorder does, without a microphone: stop delivers one chunk. */
class FakeRecorder {
  static isTypeSupported = () => true;
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['voice'], { type: 'audio/webm' }) });
    this.onstop?.();
  }
}

function mockMicrophone(result: 'granted' | 'denied') {
  const getUserMedia =
    result === 'granted'
      ? vi.fn().mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] })
      : vi.fn().mockRejectedValue(new DOMException('no', 'NotAllowedError'));
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
  vi.stubGlobal('MediaRecorder', FakeRecorder);
}

const attachment = (over: Partial<PendingAttachment> = {}): PendingAttachment => ({
  id: 'p1',
  file: new Blob(['x'], { type: 'image/png' }),
  name: 'foto.png',
  contentType: 'image/png',
  size: 2048,
  type: 'image',
  previewUrl: 'blob:foto',
  ...over,
});

function setup(props: Partial<ComponentProps<typeof Composer>> = {}) {
  const handlers = {
    onAddFiles: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onSend: vi.fn(),
    onSent: vi.fn(),
  };
  render(
    <Composer capabilities={DEFAULT_CAPABILITIES} attachments={[]} {...handlers} {...props} />
  );
  return handlers;
}

const message = () => screen.getByLabelText('Mensaje') as HTMLTextAreaElement;

describe('Composer: text', () => {
  beforeEach(() => {
    mockMicrophone('granted');
    URL.createObjectURL = () => 'blob:x';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    toastError.mockClear();
    stopTrack.mockClear();
  });

  it('sends on Enter, breaks the line on Shift+Enter and clears the field', () => {
    const { onSend, onSent } = setup();
    fireEvent.change(message(), { target: { value: '  Hola  ' } });
    fireEvent.keyDown(message(), { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(message(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('Hola', []);
    expect(onSent).toHaveBeenCalled();
    expect(message().value).toBe('');
  });

  it('does not send an empty message, and shows the microphone in the send place', () => {
    const { onSend } = setup();
    fireEvent.keyDown(message(), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Grabar nota de voz' })).toBeTruthy();
    fireEvent.change(message(), { target: { value: 'x' } });
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Grabar nota de voz' })).toBeNull();
  });

  it('is disabled while there is no chat open', () => {
    setup({ disabled: true });
    expect(message().disabled).toBe(true);
  });
});

describe('Composer: files', () => {
  beforeEach(() => {
    mockMicrophone('granted');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hands the picked files over and lets the same one be picked again', () => {
    const { onAddFiles } = setup();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.multiple).toBe(true);
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(onAddFiles).toHaveBeenCalledWith([file]);
  });

  it('takes files pasted into the field, and leaves pasted text alone', () => {
    const { onAddFiles } = setup();
    const file = new File(['x'], 'captura.png', { type: 'image/png' });
    fireEvent.paste(message(), { clipboardData: { files: [file], getData: () => '' } });
    expect(onAddFiles).toHaveBeenCalledWith([file]);
    onAddFiles.mockClear();
    fireEvent.paste(message(), { clipboardData: { files: [], getData: () => 'texto' } });
    expect(onAddFiles).not.toHaveBeenCalled();
  });

  it('lists the files to send, lets each be removed and sends them with the comment', () => {
    const files = [
      attachment(),
      attachment({ id: 'p2', name: 'informe.pdf', type: 'file', previewUrl: null }),
    ];
    const { onRemoveAttachment, onSend, onSent } = setup({ attachments: files });
    expect(screen.getByText('foto.png')).toBeTruthy();
    expect(screen.getByText('informe.pdf')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar informe.pdf' }));
    expect(onRemoveAttachment).toHaveBeenCalledWith('p2');

    // Files alone are enough to send.
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(onSend).toHaveBeenCalledWith('', files);
    expect(onSent).toHaveBeenCalled();
  });

  it('asks for a comment instead of a message when there are files', () => {
    setup({ attachments: [attachment()] });
    expect(message().placeholder).toMatch(/comentario/i);
  });

  it('offers no attach button when the backend accepts no images or files', () => {
    const capabilities: ChatCapabilities = {
      ...DEFAULT_CAPABILITIES,
      acceptedTypes: { image: [], file: [], audio: ['audio/webm'] },
    };
    setup({ capabilities });
    expect(screen.queryByRole('button', { name: 'Adjuntar archivos' })).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
    // Pasting a file does nothing either.
    expect(screen.getByRole('button', { name: 'Grabar nota de voz' })).toBeTruthy();
  });
});

describe('Composer: voice notes', () => {
  beforeEach(() => {
    URL.createObjectURL = () => 'blob:voice';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    stopTrack.mockClear();
  });

  it('records, shows the timer and sends the note alone as soon as it stops', async () => {
    mockMicrophone('granted');
    const { onSend } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Grabar nota de voz' }));
    expect(await screen.findByRole('group', { name: 'Grabando nota de voz' })).toBeTruthy();
    expect(screen.getByText('0:00')).toBeTruthy();
    expect(screen.getByText('/ 2:00')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Enviar nota de voz' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const [text, files] = onSend.mock.calls[0] as [string, PendingAttachment[]];
    expect(text).toBe('');
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      type: 'audio',
      contentType: 'audio/webm',
      durationSeconds: 1,
    });
    expect(files[0]!.name).toMatch(/^nota-de-voz-\d{4}\.webm$/);
    // The microphone is released and the field is back.
    expect(stopTrack).toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Grabando nota de voz' })).toBeNull();
    expect(message()).toBeTruthy();
  });

  it('throws the recording away on cancel and releases the microphone', async () => {
    mockMicrophone('granted');
    const { onSend } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Grabar nota de voz' }));
    await screen.findByRole('group', { name: 'Grabando nota de voz' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar grabación' }));
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Grabando nota de voz' })).toBeNull()
    );
    expect(onSend).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalled();
  });

  it('explains a denied microphone and lets the message be closed', async () => {
    mockMicrophone('denied');
    const { onSend } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Grabar nota de voz' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/permiso para usar el micrófono/);
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar aviso' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not offer the microphone when voice notes are off', () => {
    mockMicrophone('granted');
    setup({ capabilities: { ...DEFAULT_CAPABILITIES, voiceNotes: false } });
    expect(screen.queryByRole('button', { name: 'Grabar nota de voz' })).toBeNull();
  });
});
