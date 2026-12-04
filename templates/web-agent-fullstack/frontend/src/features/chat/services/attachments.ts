import type { ChatCapabilities, MessageType, PendingAttachment } from '../types';

const MB = 1024 * 1024;

/**
 * What the chat accepts until the backend says otherwise (`GET /chat/voice-config`
 * answers the real limits, and the backend checks again on every upload).
 */
export const DEFAULT_CAPABILITIES: ChatCapabilities = {
  voiceReplies: false,
  voiceNotes: true,
  maxAudioSeconds: 120,
  maxAudioBytes: 10 * MB,
  maxImageBytes: 3_750_000,
  maxFileBytes: 4_500_000,
  acceptedTypes: {
    image: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
    file: [
      'application/pdf',
      'text/plain',
      'text/csv',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ],
    audio: ['audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/aac'],
  },
};

/** Browsers leave `File.type` empty for some formats: the extension decides then. */
const BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  webm: 'audio/webm',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** The MIME type a file is uploaded with: its own (without parameters), or its extension's. */
export function contentTypeOf(file: { name: string; type: string }): string {
  const own = file.type.split(';')[0]!.trim().toLowerCase();
  if (own) return own;
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return BY_EXTENSION[extension] ?? '';
}

const matches = (accepted: string[], contentType: string) =>
  accepted.some(entry =>
    entry.endsWith('/*') ? contentType.startsWith(entry.slice(0, -1)) : entry === contentType
  );

/** The `accept` of the file picker. */
export function acceptOf(capabilities: ChatCapabilities): string {
  const accepted = [
    ...capabilities.acceptedTypes.image,
    ...capabilities.acceptedTypes.file,
    ...capabilities.acceptedTypes.audio,
  ];
  const extensions = Object.entries(BY_EXTENSION)
    .filter(([, contentType]) => matches(accepted, contentType))
    .map(([extension]) => `.${extension}`);
  return [...accepted, ...extensions].join(',');
}

/** Whether there is anything to offer in the attach button. */
export function canAttach(capabilities: ChatCapabilities): boolean {
  return capabilities.acceptedTypes.image.length + capabilities.acceptedTypes.file.length > 0;
}

/** Whether the microphone is offered. */
export function canRecord(capabilities: ChatCapabilities): boolean {
  return capabilities.voiceNotes && capabilities.acceptedTypes.audio.length > 0;
}

export type AttachmentCheck =
  | { ok: true; type: Exclude<MessageType, 'text'>; contentType: string }
  | { ok: false; error: string };

/** Whether the chat takes the file, and as which kind of message. */
export function checkAttachment(
  file: { name: string; type: string; size: number },
  capabilities: ChatCapabilities
): AttachmentCheck {
  const contentType = contentTypeOf(file);
  const type = (['image', 'audio', 'file'] as const).find(kind =>
    matches(capabilities.acceptedTypes[kind], contentType)
  );
  if (!type) {
    return {
      ok: false,
      error: `«${file.name}»: este tipo de archivo no se puede enviar. Prueba con imágenes, audios, PDF u Office.`,
    };
  }
  if (file.size <= 0) return { ok: false, error: `«${file.name}» está vacío.` };
  const maxBytes = {
    image: capabilities.maxImageBytes,
    audio: capabilities.maxAudioBytes,
    file: capabilities.maxFileBytes,
  }[type];
  if (file.size > maxBytes) {
    return {
      ok: false,
      error: `«${file.name}» pesa demasiado: el máximo son ${formatBytes(maxBytes)}.`,
    };
  }
  return { ok: true, type, contentType };
}

/** "48213" -> "47 KB" */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0).replace('.', ',')} MB`;
}

/** Most files a single message can carry (the backend's limit). */
export const MAX_ATTACHMENTS = 4;
/** Longest text of a message (the backend's limit). */
export const MAX_TEXT_LENGTH = 2000;

let counter = 0;
/** Turns a checked file into a pending attachment, with a local URL for images and audio. */
export function toPending(
  file: File | Blob,
  name: string,
  check: Extract<AttachmentCheck, { ok: true }>,
  durationSeconds?: number
): PendingAttachment {
  counter += 1;
  return {
    id: `pending-${Date.now()}-${counter}`,
    file,
    name,
    contentType: check.contentType,
    size: file.size,
    type: check.type,
    previewUrl: check.type === 'file' ? null : URL.createObjectURL(file),
    durationSeconds,
  };
}
