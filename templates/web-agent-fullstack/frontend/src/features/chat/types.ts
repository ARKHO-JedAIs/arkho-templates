/** What a message carries besides its text. */
export type MessageType = 'text' | 'image' | 'file' | 'audio';

/** Who wrote it: the signed-in user, or the AI agent. */
export type MessageRole = 'user' | 'agent';

/**
 * `sent`: stored by the backend. `sending`: shown at once while the request goes
 * (only ever local). `failed`: the backend could not take it or the agent could
 * not answer it; the user can retry.
 */
export type MessageStatus = 'sending' | 'sent' | 'failed';

export interface MessageMedia {
  /** The S3 key the upload used; what the backend knows the file by. */
  key: string;
  /** A temporary URL to show it (the backend signs it, so it expires), or a local one while sending. */
  url: string | null;
  name: string;
  contentType: string;
  size: number;
  /** Audio only. */
  durationSeconds?: number;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  role: MessageRole;
  type: MessageType;
  /** The text, the caption of a file, or the transcript of an audio the user sent. */
  text: string;
  media?: MessageMedia;
  /** ISO 8601. */
  createdAt: string;
  status: MessageStatus;
  /** Why it failed, in the user's words, when the backend said. */
  error?: string;
}

/** One conversation of the signed-in user with the agent. */
export interface Chat {
  chatId: string;
  title: string;
  /** ISO 8601 of the last message (or of the creation of an empty chat). */
  updatedAt: string;
  /** A short text of the last message, for the list. */
  preview: string;
}

/** What the backend lets the chat do (`GET /chat/voice-config`). */
export interface ChatCapabilities {
  /** The agent also answers by voice. */
  voiceReplies: boolean;
  /** The user may record voice notes (the backend transcribes them). */
  voiceNotes: boolean;
  maxAudioSeconds: number;
  maxAudioBytes: number;
  maxImageBytes: number;
  maxFileBytes: number;
  /** MIME types per kind; a wildcard such as `image/*` is allowed; empty = not offered. */
  acceptedTypes: Record<'image' | 'file' | 'audio', string[]>;
}

/** An event of the per-user realtime channel. */
export type ChatEvent =
  | { type: 'agent_typing'; chatId: string }
  | { type: 'message'; message: ChatMessage }
  | { type: 'message_failed'; chatId: string; messageId: string | null; reason?: string };

/** A file the user chose, not sent yet. */
export interface PendingAttachment {
  id: string;
  file: Blob;
  name: string;
  contentType: string;
  size: number;
  type: Exclude<MessageType, 'text'>;
  /** A local URL to preview it (images) or to play it (audio). */
  previewUrl: string | null;
  durationSeconds?: number;
}

/** A file already in S3, ready to attach to a message. */
export interface UploadedAttachment {
  key: string;
  type: Exclude<MessageType, 'text'>;
  name: string;
  contentType: string;
  size: number;
  durationSeconds?: number;
}

export interface MessagesPage {
  /** Oldest first. */
  messages: ChatMessage[];
  /** Present when there are older messages: pass it as `before` for the next page. */
  nextBefore: string | null;
}
