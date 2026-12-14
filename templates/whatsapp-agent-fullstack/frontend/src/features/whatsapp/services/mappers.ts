import type {
  ButtonOption,
  ChatMessage,
  ContactCard,
  Conversation,
  FlowReply,
  LocationPayload,
  MediaKind,
  MessageKind,
  MessageMedia,
  MessageStatus,
  OrderPayload,
  Referral,
  ReplyPayload,
  TemplateHeaderFormat,
  TemplateQuality,
  WhatsAppTemplate,
} from '../types';

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const orNull = (value: unknown) => text(value) || null;

/**
 * A media URL the browser may load: signed https links, blob: previews of a
 * file just picked, and the data: media the mock demo draws. Anything else
 * (javascript:, http:, file:, data:text/html ...) is dropped, because the URL
 * ends up in `src` and `href` and comes from stored, user-influenced data.
 */
const SAFE_DATA_URL = /^data:(image|audio|video)\/[a-z0-9.+-]+[;,]|^data:text\/plain[;,]/i;
export function safeMediaUrl(value: unknown): string | null {
  const url = text(value);
  if (!url) return null;
  if (/^(https|blob):/i.test(url) || SAFE_DATA_URL.test(url)) return url;
  return null;
}

/** A conversation item from the API or a realtime payload; `null` if unusable. */
export function toConversation(item: unknown): Conversation | null {
  if (!item || typeof item !== 'object') return null;
  const raw = item as Record<string, unknown>;
  const phone = text(raw.phone);
  if (!phone) return null;
  const direction = text(raw.last_direction);
  return {
    phone,
    name: text(raw.name),
    lastMessage: text(raw.last_message),
    lastMessageAt: orNull(raw.last_message_at),
    lastDirection: direction === 'inbound' || direction === 'outbound' ? direction : null,
    lastInboundAt: orNull(raw.last_inbound_at),
    mode: raw.mode === 'human' ? 'human' : 'assistant',
    takenByName: orNull(raw.taken_by_name),
    takenBy: orNull(raw.takenBy ?? raw.taken_by),
    takenAt: orNull(raw.takenAt ?? raw.taken_at),
    pendingChoice: (raw.pendingChoice ?? raw.pending_choice) === true,
    unreadCount: Math.max(0, Math.trunc(toNumber(raw.unreadCount ?? raw.unread_count) ?? 0)),
  };
}

const STATUSES: readonly MessageStatus[] = ['sent', 'delivered', 'read', 'failed'];

const KINDS: readonly MessageKind[] = [
  'text',
  'template',
  'image',
  'audio',
  'video',
  'document',
  'sticker',
  'location',
  'contacts',
  'button_reply',
  'list_reply',
  'nfm_reply',
  'button',
  'order',
  'system',
  'request_welcome',
  'unsupported',
  'interactive',
  'event',
];

export const MEDIA_KINDS: readonly MediaKind[] = ['image', 'audio', 'video', 'document', 'sticker'];

export const isMediaKind = (kind: MessageKind): kind is MediaKind =>
  (MEDIA_KINDS as readonly string[]).includes(kind);

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** DynamoDB numbers reach the web as numbers or, through AppSync, as strings. */
const toNumber = (value: unknown): number | null => {
  const number = typeof value === 'number' ? value : Number(text(value) || NaN);
  return Number.isFinite(number) ? number : null;
};

function toMedia(value: unknown): MessageMedia | undefined {
  const raw = record(value);
  if (Object.keys(raw).length === 0) return undefined;
  return {
    url: safeMediaUrl(raw.url),
    mimeType: text(raw.mimeType),
    size: toNumber(raw.size),
    filename: orNull(raw.filename),
    caption: orNull(raw.caption),
    error: orNull(raw.error),
    ...(raw.voice === true ? { voice: true } : {}),
  };
}

function toLocation(payload: Record<string, unknown>): LocationPayload | undefined {
  const latitude = toNumber(payload.latitude);
  const longitude = toNumber(payload.longitude);
  if (latitude === null || longitude === null) return undefined;
  return { latitude, longitude, name: text(payload.name), address: text(payload.address) };
}

function toContacts(payload: Record<string, unknown>): ContactCard[] {
  const list = Array.isArray(payload.contacts) ? payload.contacts : [];
  return list.map(item => {
    const raw = record(item);
    const phones = Array.isArray(raw.phones) ? raw.phones : [];
    const emails = Array.isArray(raw.emails) ? raw.emails : [];
    return {
      name: text(raw.name),
      phones: phones.map(phone => text(record(phone).phone) || text(phone)).filter(Boolean),
      emails: emails.map(email => text(email)).filter(Boolean),
      org: text(raw.org),
    };
  });
}

const flowValue = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

function toFlow(payload: Record<string, unknown>): FlowReply {
  const response = payload.response;
  const fields =
    typeof response === 'string'
      ? response
        ? [{ key: 'respuesta', value: response }]
        : []
      : Object.entries(record(response))
          // The token identifies the Flow session; it is not something the contact wrote.
          .filter(([key]) => key !== 'flow_token')
          .map(([key, value]) => ({ key, value: flowValue(value) }));
  return { body: text(payload.body), fields };
}

function toOrder(payload: Record<string, unknown>): OrderPayload {
  const items = Array.isArray(payload.items) ? payload.items : [];
  return {
    catalogId: text(payload.catalog_id),
    text: text(payload.text),
    items: items.map(item => {
      const raw = record(item);
      return {
        id: text(raw.product_retailer_id),
        quantity: toNumber(raw.quantity) ?? 1,
        price: toNumber(raw.item_price),
        currency: text(raw.currency),
      };
    }),
  };
}

function toReferral(value: unknown): Referral | undefined {
  const raw = record(value);
  if (Object.keys(raw).length === 0) return undefined;
  return {
    sourceType: text(raw.source_type),
    headline: text(raw.headline),
    sourceUrl: text(raw.source_url),
  };
}

function toReply(kind: MessageKind, payload: Record<string, unknown>): ReplyPayload | undefined {
  if (kind === 'button') return { id: text(payload.payload), title: text(payload.text) };
  if (kind !== 'button_reply' && kind !== 'list_reply') return undefined;
  const description = text(payload.description);
  return {
    id: text(payload.id),
    title: text(payload.title),
    ...(description ? { description } : {}),
  };
}

/**
 * A message with buttons or a list is stored as `body [Title] [Title]`: the
 * body and the titles, apart.
 */
export function interactiveParts(message: string): { body: string; buttons: string[] } {
  const match = /(?:\s*\[[^\]\n]+\])+\s*$/.exec(message);
  if (!match) return { body: message, buttons: [] };
  const buttons = [...match[0].matchAll(/\[([^\]\n]+)\]/g)].map(found => (found[1] ?? '').trim());
  return { body: message.slice(0, match.index).trimEnd(), buttons };
}

/** The ids and titles of a message's buttons or list rows; `[]` when it carries none. */
function toButtonOptions(raw: Record<string, unknown>): ButtonOption[] {
  const list = raw.buttonOptions ?? raw.button_options;
  if (!Array.isArray(list)) return [];
  return list.flatMap(item => {
    const option = record(item);
    const id = text(option.id);
    const title = text(option.title);
    return id && title ? [{ id, title }] : [];
  });
}

/** A stored message from the API or a realtime payload; `null` if unusable. */
export function toChatMessage(item: unknown): ChatMessage | null {
  if (!item || typeof item !== 'object') return null;
  const raw = item as Record<string, unknown>;
  const timestamp = text(raw.date);
  if (!timestamp) return null;
  const direction = text(raw.direction) === 'inbound' ? 'in' : 'out';
  const type = text(raw.type) as MessageKind;
  const kind: MessageKind = KINDS.includes(type) ? type : 'unsupported';
  const status = text(raw.status) as MessageStatus;
  const payload = record(raw.payload);
  const media = isMediaKind(kind) ? toMedia(raw.media) : undefined;
  const location = kind === 'location' ? toLocation(payload) : undefined;
  const reply = toReply(kind, payload);
  const referral = toReferral(raw.referral);
  const reaction = text(record(raw.reaction).emoji);
  const interactive = kind === 'interactive' ? interactiveParts(text(raw.message)) : undefined;
  const buttonOptions = kind === 'interactive' ? toButtonOptions(raw) : [];
  return {
    id: text(raw.message_id) || `${timestamp}-${direction}`,
    direction,
    kind,
    text: interactive ? interactive.body : text(raw.message),
    ...(interactive ? { buttons: interactive.buttons } : {}),
    ...(buttonOptions.length ? { buttonOptions } : {}),
    timestamp,
    ...(raw.sent_by === 'human' ? { sentBy: text(raw.sent_by_name) || 'Operador' } : {}),
    ...(STATUSES.includes(status) ? { status } : {}),
    ...(text(raw.error) ? { error: text(raw.error) } : {}),
    ...(media ? { media } : {}),
    ...(location ? { location } : {}),
    ...(kind === 'contacts' ? { contacts: toContacts(payload) } : {}),
    ...(reply ? { reply } : {}),
    ...(kind === 'nfm_reply' ? { flow: toFlow(payload) } : {}),
    ...(kind === 'order' ? { order: toOrder(payload) } : {}),
    ...(kind === 'template' && text(raw.template) ? { templateName: text(raw.template) } : {}),
    ...(kind === 'template' && text(raw.language) ? { templateLanguage: text(raw.language) } : {}),
    ...(kind === 'event' ? { event: { kind: text(payload.kind), by: text(payload.by) } } : {}),
    ...(kind === 'audio' && text(raw.transcript) ? { transcript: text(raw.transcript) } : {}),
    ...(reaction ? { reaction } : {}),
    ...(text(raw.reply_to) ? { replyTo: text(raw.reply_to) } : {}),
    ...(referral ? { referral } : {}),
    ...(raw.forwarded === true ? { forwarded: true } : {}),
    ...(raw.deleted === true ? { deleted: true } : {}),
  };
}

/** The Google Maps link of a shared location. */
export const mapsUrl = ({ latitude, longitude }: LocationPayload) =>
  `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;

/** A file size for people: `820 B`, `14 KB`, `2,4 MB`. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toLocaleString('es', { maximumFractionDigits: 1 })} MB`;
}

/** Oldest first, one entry per id: what a thread shows. */
export function mergeMessages(
  current: readonly ChatMessage[],
  incoming: readonly ChatMessage[]
): ChatMessage[] {
  const byId = new Map(current.map(message => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
}

/** The inbox with `conversation` replaced or added, most recent first. */
export function upsertConversation(
  list: readonly Conversation[],
  conversation: Conversation
): Conversation[] {
  const others = list.filter(item => item.phone !== conversation.phone);
  return [conversation, ...others].sort((a, b) =>
    (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? '')
  );
}

const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** WhatsApp only accepts free-form text within 24 hours of the contact's last message. */
export function isWindowOpen(conversation: Conversation | null, now = Date.now()): boolean {
  if (!conversation?.lastInboundAt) return false;
  return now - new Date(conversation.lastInboundAt).getTime() < SERVICE_WINDOW_MS;
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * Whole hours left in the 24 hour window, rounded up (30 minutes left reads
 * "1 h"); 0 when the window is closed or the contact never wrote.
 */
export function windowHoursLeft(conversation: Conversation | null, now = Date.now()): number {
  if (!conversation?.lastInboundAt) return 0;
  const left = SERVICE_WINDOW_MS - (now - new Date(conversation.lastInboundAt).getTime());
  return left > 0 ? Math.ceil(left / HOUR_MS) : 0;
}

/** Up to two letters for an avatar: first and last word of the name, else the phone's last digits. */
export function initials(name: string, phone: string): string {
  const words = name
    .split(/\s+/)
    .map(word => word.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);
  const [first, ...rest] = words;
  if (!first) return phone.slice(-2);
  return (first.charAt(0) + (rest.at(-1)?.charAt(0) ?? '')).toUpperCase();
}

/** How many avatar tints colors.css defines (`--avatar-1` ... `--avatar-5`). */
export const AVATAR_TONES = 5;

/** The same tint for the same contact on every render and every device. */
export function avatarTone(phone: string): number {
  let hash = 0;
  for (const char of phone) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % AVATAR_TONES;
}

/** The inbox's quick filters. */
export type InboxFilter = 'all' | 'unread' | 'human' | 'closed';

/** Every unread message of the inbox: the tab title's counter. */
export const totalUnread = (list: readonly Conversation[]) =>
  list.reduce((sum, conversation) => sum + conversation.unreadCount, 0);

const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/**
 * The conversations matching a search (name, accents and case ignored, or
 * phone digits, spaces and "+" ignored) and a quick filter. Client-side, over
 * what the inbox has already loaded.
 */
export function filterConversations(
  list: readonly Conversation[],
  query: string,
  filter: InboxFilter,
  now = Date.now()
): Conversation[] {
  const words = fold(query.trim());
  const digits = query.replace(/\D/g, '');
  return list.filter(conversation => {
    if (filter === 'unread' && conversation.unreadCount === 0) return false;
    if (filter === 'human' && conversation.mode !== 'human') return false;
    if (filter === 'closed' && isWindowOpen(conversation, now)) return false;
    if (!words) return true;
    return (
      fold(conversation.name).includes(words) ||
      (digits.length > 0 && conversation.phone.includes(digits))
    );
  });
}

/**
 * A template message in the backend's old storage format - `name (language)`
 * plus `: parameters` when it had any - from before it started storing the
 * rendered body instead. Kept to still show old messages; `null` otherwise.
 */
export function templateParts(
  text: string
): { name: string; language: string; detail: string } | null {
  const [, name, language, detail] =
    /^(\S+) \(([^)]+)\)(?::\s*([\s\S]*))?$/.exec(text.trim()) ?? [];
  if (!name || !language) return null;
  return { name, language, detail: (detail ?? '').trim() };
}

const TEMPLATE_QUALITIES: readonly TemplateQuality[] = ['GREEN', 'YELLOW', 'RED', 'UNKNOWN'];

/** A WhatsApp variable in a template text: two braces, a number or a name, two braces. */
const VARIABLE = /\{\{\s*([\w.]+)\s*\}\}/g;

/** The distinct variables of a text, in order of first appearance. */
export function templateVariableNames(textValue: string): string[] {
  return [...new Set([...textValue.matchAll(VARIABLE)].map(match => match[1]!))];
}

/** A text split into plain runs and variables, for a preview that highlights them. */
export type TemplateSegment = { kind: 'text'; value: string } | { kind: 'variable'; name: string };

export function templateSegments(textValue: string): TemplateSegment[] {
  const segments: TemplateSegment[] = [];
  let last = 0;
  for (const match of textValue.matchAll(VARIABLE)) {
    const start = match.index ?? 0;
    if (start > last) segments.push({ kind: 'text', value: textValue.slice(last, start) });
    segments.push({ kind: 'variable', name: match[1]! });
    last = start + match[0].length;
  }
  if (last < textValue.length) segments.push({ kind: 'text', value: textValue.slice(last) });
  return segments;
}

/**
 * A template from `GET /whatsapp/templates`; `null` if unusable.
 *
 * A missing `status` reads as approved: before the endpoint listed every
 * template it only returned the approved ones, without the field.
 */
export function toTemplate(item: unknown): WhatsAppTemplate | null {
  if (!item || typeof item !== 'object') return null;
  const raw = item as Record<string, unknown>;
  const name = text(raw.name);
  if (!name) return null;
  const body = typeof raw.body === 'string' ? raw.body : '';
  const quality = text(raw.qualityScore).toUpperCase() as TemplateQuality;
  const names = Array.isArray(raw.variableNames)
    ? raw.variableNames.map(value => String(value).trim()).filter(Boolean)
    : templateVariableNames(body);
  const count = typeof raw.variables === 'number' ? raw.variables : names.length;
  const buttons = Array.isArray(raw.buttons)
    ? raw.buttons.flatMap(button => {
        if (!button || typeof button !== 'object') return [];
        const entry = button as Record<string, unknown>;
        const type = text(entry.type).toUpperCase();
        if (!text(entry.text) && type !== 'COPY_CODE') return [];
        return [
          {
            type,
            text: text(entry.text),
            ...(text(entry.url) ? { url: text(entry.url) } : {}),
            ...(text(entry.phoneNumber) ? { phoneNumber: text(entry.phoneNumber) } : {}),
            ...(text(entry.example) ? { example: text(entry.example) } : {}),
          },
        ];
      })
    : [];
  const headerFormat = text(raw.headerFormat).toUpperCase();
  const examples = Object.fromEntries(
    Object.entries(record(raw.examples)).flatMap(([key, value]) =>
      typeof value === 'string' ? [[key, value]] : []
    )
  );
  return {
    name,
    language: text(raw.language),
    category: text(raw.category).toUpperCase(),
    status: text(raw.status).toUpperCase() || 'APPROVED',
    qualityScore: TEMPLATE_QUALITIES.includes(quality) ? quality : 'UNKNOWN',
    metaTemplateId: orNull(raw.metaTemplateId),
    header: orNull(raw.header),
    body,
    footer: orNull(raw.footer),
    buttons,
    variables: count,
    variableNames: names,
    parameterFormat:
      text(raw.parameterFormat).toUpperCase() === 'NAMED' ||
      (!raw.parameterFormat && names.some(variable => !/^\d+$/.test(variable)))
        ? 'NAMED'
        : 'POSITIONAL',
    headerFormat: HEADER_FORMATS.includes(headerFormat as TemplateHeaderFormat)
      ? (headerFormat as TemplateHeaderFormat)
      : raw.header
        ? 'TEXT'
        : null,
    headerVariableNames: Array.isArray(raw.headerVariableNames)
      ? raw.headerVariableNames.map(value => String(value).trim()).filter(Boolean)
      : templateVariableNames(text(raw.header)),
    headerHandle: orNull(raw.headerHandle),
    examples,
  };
}

const HEADER_FORMATS: readonly TemplateHeaderFormat[] = ['TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT'];

/** Only approved templates can be sent; Meta rejects the rest. */
export const isSendable = (template: WhatsAppTemplate) => template.status === 'APPROVED';

/** What sending a template asks for besides the body variables. */
export interface TemplateNeeds {
  /** The text header's variable, when it has one. */
  headerVariable: string | null;
  /** The kind of file a media header needs. */
  headerMedia: 'IMAGE' | 'VIDEO' | 'DOCUMENT' | null;
  /** URL buttons whose address ends with a variable: their index and base URL. */
  urlButtons: { index: number; text: string; base: string }[];
}

export function templateNeeds(template: WhatsAppTemplate): TemplateNeeds {
  const format = template.headerFormat;
  return {
    headerVariable: format === 'TEXT' ? (template.headerVariableNames[0] ?? null) : null,
    headerMedia: format === 'IMAGE' || format === 'VIDEO' || format === 'DOCUMENT' ? format : null,
    urlButtons: template.buttons.flatMap((button, index) => {
      if (button.type !== 'URL' || !button.url) return [];
      const [match] = [...button.url.matchAll(VARIABLE)];
      return match ? [{ index, text: button.text, base: button.url.slice(0, match.index) }] : [];
    }),
  };
}

/** A template text with each variable replaced by its value, when it has one. */
export function fillTemplate(textValue: string, values: Record<string, string>): string {
  return textValue.replace(VARIABLE, (whole, name: string) => values[name]?.trim() || whole);
}
