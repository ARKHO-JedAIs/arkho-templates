import { DEMO_USER_CHANNEL, publishDemoEvent } from '../realtime';
import type {
  Chat,
  ChatCapabilities,
  ChatMessage,
  MessagesPage,
  PendingAttachment,
  UploadedAttachment,
} from '../types';
import { DEFAULT_CAPABILITIES } from './attachments';
import { NEW_CHAT_TITLE, previewOf, splitSend, titleFrom } from './mappers';

/**
 * In-memory chat for `VITE_AUTH_PROVIDER=mock`: three demo conversations and an
 * agent that answers a moment after you write, through the same event path the
 * AppSync channel uses (typing, then the message). Nothing leaves the browser:
 * the demo pictures and sounds are generated inline.
 *
 * Try writing "imagen", "archivo", "audio" or "error" to see each kind of answer,
 * or attach a file or record a voice note.
 */

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const svg = (width: number, height: number, body: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`
  )}`;

const DEMO_PICTURE = svg(
  480,
  300,
  '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="lightskyblue"/><stop offset="1" stop-color="aliceblue"/></linearGradient></defs>' +
    '<rect width="480" height="300" fill="url(#g)"/>' +
    '<circle cx="380" cy="80" r="36" fill="gold"/>' +
    '<path d="M0 300 L150 120 L260 240 L330 170 L480 300 Z" fill="seagreen"/>' +
    '<text x="20" y="40" font-family="sans-serif" font-size="22" fill="white">Imagen de demostración</text>'
);

/** One and a half seconds of a soft tone, as an 8-bit mono WAV. */
function demoTone(seconds = 2): string {
  const rate = 8000;
  const samples = rate * seconds;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, value: string) =>
    [...value].forEach((char, index) => bytes.set([char.charCodeAt(0)], offset + index));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, 'data');
  view.setUint32(40, samples, true);
  for (let index = 0; index < samples; index++) {
    const fade = Math.min(1, index / 600, (samples - index) / 600);
    const wobble = 1 + 0.4 * Math.sin((2 * Math.PI * 3 * index) / rate);
    bytes[44 + index] =
      128 + Math.round(34 * fade * wobble * Math.sin((2 * Math.PI * 330 * index) / rate));
  }
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:audio/wav;base64,${btoa(binary)}`;
}

const DEMO_DOCUMENT = `data:text/plain;charset=utf-8,${encodeURIComponent(
  'Resumen de demostración\n\n- Punto uno\n- Punto dos\n- Punto tres\n'
)}`;

const MARKDOWN_ANSWER = [
  'Claro, te lo explico paso a paso:',
  '',
  '1. **Primero**, revisa los datos de entrada.',
  '2. **Después**, aplica la regla que corresponda.',
  '3. Por último, confirma el resultado.',
  '',
  'Algunas ideas útiles:',
  '',
  '- Usa nombres claros.',
  '- Evita repetir información.',
  '- Pregunta si tienes dudas.',
  '',
  'Para un ejemplo corto: `resultado = base + ajuste`. Más información en [la documentación](https://example.com).',
].join('\n');

let counter = 0;
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(counter += 1)}`;

interface DemoState {
  chats: Chat[];
  messages: Map<string, ChatMessage[]>;
  /** Object URLs of the files "uploaded" by key, so the sent message can show them. */
  uploads: Map<string, string>;
}

const state: DemoState = { chats: [], messages: new Map(), uploads: new Map() };
const failedOnce = new Set<string>();

const agentMessage = (
  chatId: string,
  minutes: number,
  rest: Partial<ChatMessage>
): ChatMessage => ({
  id: newId('demo-a'),
  chatId,
  role: 'agent',
  type: 'text',
  text: '',
  createdAt: minutesAgo(minutes),
  status: 'sent',
  ...rest,
});
const userMessage = (chatId: string, minutes: number, rest: Partial<ChatMessage>): ChatMessage => ({
  id: newId('demo-u'),
  chatId,
  role: 'user',
  type: 'text',
  text: '',
  createdAt: minutesAgo(minutes),
  status: 'sent',
  ...rest,
});

function seed() {
  if (state.chats.length > 0) return;
  const showcase = 'demo-showcase';
  const second = 'demo-second';
  const third = 'demo-third';
  const showcaseMessages = [
    userMessage(showcase, 42, { text: 'Hola, ¿qué puedes hacer?' }),
    agentMessage(showcase, 41.8, {
      text: 'Hola. Puedo responder tus preguntas, **leer imágenes y archivos** que me envíes y entender notas de voz. Escribe «imagen», «archivo» o «audio» para ver cómo respondo con cada uno.',
    }),
    userMessage(showcase, 38, {
      type: 'image',
      text: '¿Qué ves en esta foto?',
      media: {
        key: 'demo/foto.svg',
        url: DEMO_PICTURE,
        name: 'foto.svg',
        contentType: 'image/svg+xml',
        size: 48_213,
      },
    }),
    agentMessage(showcase, 37.7, {
      text: 'Veo un paisaje: **montañas verdes**, un cielo despejado y un sol amarillo arriba a la derecha.',
    }),
    userMessage(showcase, 30, {
      type: 'audio',
      text: 'Hola, ¿me puedes explicar cómo se hace?',
      media: {
        key: 'demo/nota.wav',
        url: demoTone(3),
        name: 'Nota de voz.wav',
        contentType: 'audio/wav',
        size: 24_044,
        durationSeconds: 3,
      },
    }),
    agentMessage(showcase, 29.6, { text: MARKDOWN_ANSWER }),
    agentMessage(showcase, 29.5, {
      type: 'audio',
      media: {
        key: 'demo/respuesta.wav',
        url: demoTone(4),
        name: 'Respuesta.wav',
        contentType: 'audio/wav',
        size: 32_044,
        durationSeconds: 4,
      },
    }),
    userMessage(showcase, 12, { text: 'Gracias, ¿me dejas un resumen en un archivo?' }),
    agentMessage(showcase, 11.8, {
      type: 'file',
      text: 'Aquí tienes el resumen.',
      media: {
        key: 'demo/resumen.txt',
        url: DEMO_DOCUMENT,
        name: 'resumen.txt',
        contentType: 'text/plain',
        size: 1_204,
      },
    }),
  ];
  const secondMessages = [
    userMessage(second, 200, { text: 'Necesito ideas para un nombre' }),
    agentMessage(second, 199.5, { text: 'Puedo proponerte varios. ¿Para qué es?' }),
  ];
  state.messages.set(showcase, showcaseMessages);
  state.messages.set(second, secondMessages);
  state.messages.set(third, []);
  state.chats = [
    chatOf(showcase, 'Qué puede hacer el agente', showcaseMessages),
    chatOf(second, 'Ideas para un nombre', secondMessages),
    {
      chatId: third,
      title: NEW_CHAT_TITLE,
      updatedAt: minutesAgo(2),
      preview: '',
    },
  ];
}

function chatOf(chatId: string, title: string, messages: ChatMessage[]): Chat {
  const last = messages[messages.length - 1];
  return {
    chatId,
    title,
    updatedAt: last?.createdAt ?? new Date().toISOString(),
    preview: last ? previewOf(last) : '',
  };
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** The demo should feel like a network, but never make a test or a click wait long. */
const LATENCY = 350;

const sortChats = () => state.chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

function touch(chatId: string, message: ChatMessage) {
  const chat = state.chats.find(item => item.chatId === chatId);
  if (!chat) return;
  chat.updatedAt = message.createdAt;
  chat.preview = previewOf(message);
}

function store(message: ChatMessage) {
  const list = state.messages.get(message.chatId) ?? [];
  const index = list.findIndex(item => item.id === message.id);
  if (index >= 0) list[index] = message;
  else list.push(message);
  state.messages.set(message.chatId, list);
}

const emit = (type: string, payload: Record<string, unknown>) =>
  publishDemoEvent(DEMO_USER_CHANNEL, type, payload);

/** What the agent answers to a message; null makes it fail, to show the error state. */
function answerTo(message: ChatMessage): Partial<ChatMessage>[] | null {
  const body = message.text.toLowerCase();
  if (message.type === 'image') {
    return [{ text: 'Recibí tu imagen. En la demo no la analizo, pero así vería mi respuesta.' }];
  }
  if (message.type === 'file') {
    return [
      {
        text: `Recibí «${message.media?.name ?? 'el archivo'}». En un proyecto real lo leería y te respondería con su contenido.`,
      },
    ];
  }
  if (message.type === 'audio') {
    return [
      { text: 'Te escuché. Esto es lo que entendí de tu nota de voz y mi respuesta:' },
      {
        type: 'audio',
        media: {
          key: newId('demo/reply'),
          url: demoTone(3),
          name: 'Respuesta.wav',
          contentType: 'audio/wav',
          size: 24_044,
          durationSeconds: 3,
        },
      },
    ];
  }
  // It fails the first time a text is sent; sending it again (Reintentar) works.
  if (/\b(error|falla|fallo)\b/.test(body) && !failedOnce.has(body)) {
    failedOnce.add(body);
    return null;
  }
  if (/imagen|foto/.test(body)) {
    return [
      {
        type: 'image',
        text: 'Aquí tienes una imagen de ejemplo.',
        media: {
          key: newId('demo/img'),
          url: DEMO_PICTURE,
          name: 'ejemplo.svg',
          contentType: 'image/svg+xml',
          size: 48_213,
        },
      },
    ];
  }
  if (/archivo|documento|pdf/.test(body)) {
    return [
      {
        type: 'file',
        text: 'Te dejo un archivo de ejemplo.',
        media: {
          key: newId('demo/file'),
          url: DEMO_DOCUMENT,
          name: 'ejemplo.txt',
          contentType: 'text/plain',
          size: 1_204,
        },
      },
    ];
  }
  if (/audio|voz/.test(body)) {
    return [
      {
        type: 'audio',
        text: 'Te respondo con un audio.',
        media: {
          key: newId('demo/audio'),
          url: demoTone(4),
          name: 'Respuesta.wav',
          contentType: 'audio/wav',
          size: 32_044,
          durationSeconds: 4,
        },
      },
    ];
  }
  return [{ text: MARKDOWN_ANSWER }];
}

/** The agent's side of the demo: typing, then its answers, or a failure. */
function runAgent(message: ChatMessage, delay: number) {
  const chatId = message.chatId;
  window.setTimeout(() => {
    emit('agent_typing', { chatId });
    window.setTimeout(() => {
      // A voice note gets its transcript back, as the backend does after transcribing it.
      if (message.type === 'audio' && !message.text) {
        const transcribed = { ...message, text: 'Hola, ¿me puedes ayudar con una consulta?' };
        store(transcribed);
        emit('message', { message: transcribed });
      }
      const answers = answerTo(message);
      if (!answers) {
        emit('message_failed', {
          chatId,
          messageId: message.id,
          reason: 'El agente no pudo responder esta vez.',
        });
        return;
      }
      answers.forEach((answer, index) => {
        window.setTimeout(() => {
          const reply = agentMessage(chatId, 0, { ...answer, createdAt: new Date().toISOString() });
          store(reply);
          touch(chatId, reply);
          emit('message', { message: reply });
        }, index * 600);
      });
    }, delay);
  }, 200);
}

export const mockChat = {
  capabilities(): ChatCapabilities {
    return { ...DEFAULT_CAPABILITIES, voiceReplies: true, voiceNotes: true };
  },

  async chats(): Promise<Chat[]> {
    seed();
    await wait(LATENCY);
    return sortChats().map(chat => ({ ...chat }));
  },

  async messages(chatId: string, before?: string): Promise<MessagesPage> {
    seed();
    await wait(LATENCY);
    const list = state.messages.get(chatId) ?? [];
    return {
      messages: list.filter(message => !before || message.createdAt < before).map(m => ({ ...m })),
      nextBefore: null,
    };
  },

  async upload(
    chatId: string,
    pending: PendingAttachment,
    onProgress?: (fraction: number) => void
  ): Promise<UploadedAttachment> {
    void chatId;
    for (const step of [0.25, 0.6, 1]) {
      await wait(120);
      onProgress?.(step);
    }
    const key = newId('demo/upload');
    if (pending.previewUrl) state.uploads.set(key, pending.previewUrl);
    else state.uploads.set(key, URL.createObjectURL(pending.file));
    return {
      key,
      type: pending.type,
      name: pending.name,
      contentType: pending.contentType,
      size: pending.size,
      durationSeconds: pending.durationSeconds,
    };
  },

  async send(input: {
    chatId: string;
    text: string;
    attachments: UploadedAttachment[];
  }): Promise<ChatMessage[]> {
    seed();
    await wait(LATENCY);
    if (!state.chats.some(chat => chat.chatId === input.chatId)) {
      state.chats.push({
        chatId: input.chatId,
        title: titleFrom(input.text),
        updatedAt: new Date().toISOString(),
        preview: '',
      });
      state.messages.set(input.chatId, []);
    }
    const now = Date.now();
    const stored = splitSend(input.text, input.attachments).map(
      ({ text, attachment }, index): ChatMessage => ({
        id: newId('demo-u'),
        chatId: input.chatId,
        role: 'user',
        type: attachment?.type ?? 'text',
        // A voice note carries no text until the agent has "transcribed" it.
        text,
        ...(attachment
          ? {
              media: {
                key: attachment.key,
                url: state.uploads.get(attachment.key) ?? null,
                name: attachment.name,
                contentType: attachment.contentType,
                size: attachment.size,
                ...(attachment.durationSeconds !== undefined
                  ? { durationSeconds: attachment.durationSeconds }
                  : {}),
              },
            }
          : {}),
        createdAt: new Date(now + index).toISOString(),
        status: 'sent',
      })
    );
    for (const message of stored) {
      store(message);
      touch(input.chatId, message);
    }
    const chat = state.chats.find(item => item.chatId === input.chatId);
    if (chat && chat.title === NEW_CHAT_TITLE && input.text) chat.title = titleFrom(input.text);
    // The agent answers once for the whole send, to the message that says the most.
    const target = stored.find(message => message.text) ?? stored[stored.length - 1];
    if (target) runAgent(target, 1400);
    return stored.map(message => ({ ...message }));
  },

  async remove(chatId: string): Promise<void> {
    await wait(LATENCY);
    state.chats = state.chats.filter(chat => chat.chatId !== chatId);
    state.messages.delete(chatId);
  },

  /** Back to the first state: used by the tests. */
  reset() {
    state.chats = [];
    state.messages = new Map();
    state.uploads = new Map();
    failedOnce.clear();
  },
};
