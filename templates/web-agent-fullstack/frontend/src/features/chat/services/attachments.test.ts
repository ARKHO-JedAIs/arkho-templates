import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAPABILITIES,
  acceptOf,
  canAttach,
  canRecord,
  checkAttachment,
  contentTypeOf,
  formatBytes,
} from './attachments';

describe('contentTypeOf', () => {
  it('uses the type of the file without its parameters, or its extension', () => {
    expect(contentTypeOf({ name: 'a', type: 'audio/webm;codecs=opus' })).toBe('audio/webm');
    expect(contentTypeOf({ name: 'Foto.JPG', type: '' })).toBe('image/jpeg');
    expect(contentTypeOf({ name: 'x.unknown', type: '' })).toBe('');
  });
});

describe('checkAttachment', () => {
  const caps = DEFAULT_CAPABILITIES;

  it('classifies images, audios and files', () => {
    expect(checkAttachment({ name: 'a.png', type: 'image/png', size: 100 }, caps)).toEqual({
      ok: true,
      type: 'image',
      contentType: 'image/png',
    });
    expect(checkAttachment({ name: 'a.webm', type: 'audio/webm', size: 100 }, caps)).toMatchObject({
      ok: true,
      type: 'audio',
    });
    expect(
      checkAttachment({ name: 'a.pdf', type: 'application/pdf', size: 100 }, caps)
    ).toMatchObject({ ok: true, type: 'file' });
  });

  it('explains a type that is not accepted, an empty file and a heavy one', () => {
    const exe = checkAttachment({ name: 'a.exe', type: 'application/x-msdownload', size: 5 }, caps);
    expect(exe.ok).toBe(false);
    expect(!exe.ok && exe.error).toContain('no se puede enviar');
    const empty = checkAttachment({ name: 'a.png', type: 'image/png', size: 0 }, caps);
    expect(!empty.ok && empty.error).toContain('vacío');
    const heavy = checkAttachment(
      { name: 'a.png', type: 'image/png', size: caps.maxImageBytes + 1 },
      caps
    );
    expect(!heavy.ok && heavy.error).toContain('pesa demasiado');
  });

  it('follows what the backend offers: no images when the list is empty', () => {
    const noImages = { ...caps, acceptedTypes: { ...caps.acceptedTypes, image: [] } };
    expect(checkAttachment({ name: 'a.png', type: 'image/png', size: 5 }, noImages).ok).toBe(false);
  });

  it('accepts a wildcard', () => {
    const wild = { ...caps, acceptedTypes: { image: ['image/*'], file: [], audio: [] } };
    expect(checkAttachment({ name: 'a.bmp', type: 'image/bmp', size: 5 }, wild).ok).toBe(true);
  });
});

describe('what the composer offers', () => {
  it('offers the attach button only when images or files are accepted', () => {
    expect(canAttach(DEFAULT_CAPABILITIES)).toBe(true);
    expect(
      canAttach({
        ...DEFAULT_CAPABILITIES,
        acceptedTypes: { image: [], file: [], audio: ['audio/webm'] },
      })
    ).toBe(false);
  });

  it('offers the microphone only with voice notes on and an audio type accepted', () => {
    expect(canRecord(DEFAULT_CAPABILITIES)).toBe(true);
    expect(canRecord({ ...DEFAULT_CAPABILITIES, voiceNotes: false })).toBe(false);
    expect(
      canRecord({
        ...DEFAULT_CAPABILITIES,
        acceptedTypes: { ...DEFAULT_CAPABILITIES.acceptedTypes, audio: [] },
      })
    ).toBe(false);
  });

  it('builds the picker filter from the accepted types and their extensions', () => {
    const accept = acceptOf({
      ...DEFAULT_CAPABILITIES,
      acceptedTypes: { image: ['image/png'], file: [], audio: [] },
    });
    expect(accept).toBe('image/png,.png');
  });

  it('writes sizes in plain units', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3,0 MB');
  });
});
