/**
 * Field extraction for ICX Genie responses. Ported from the ICX busy-message script (v2.0), which
 * has been running against the live Genie backend: the same fallbacks, in the same order, so the
 * QA system reads chats exactly the way that script does. Pure functions, no I/O.
 */
import type { SenderType } from '@icx/shared';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const normId = (v: unknown): string => (v == null ? '' : String(v).trim());

const AGENT_SENDERS = ['agent', 'admin', 'operator', 'staff', 'support', 'customer_service'];
const CUSTOMER_SENDERS = ['user', 'customer', 'player', 'visitor'];
const NON_HUMAN_SENDERS = ['bot', 'system', 'workflow', 'automation'];

/** The array inside a list/history response: top level, data.X, or data.data.X. */
export function extractArray(data: unknown, keys: string[]): unknown[] {
  if (Array.isArray(data)) return data;
  if (!isObj(data)) return [];
  for (const k of keys) if (Array.isArray(data[k])) return data[k] as unknown[];
  if (isObj(data.data)) for (const k of keys) if (Array.isArray(data.data[k])) return data.data[k] as unknown[];
  return [];
}

export function extractTime(m: unknown): number | null {
  if (!isObj(m)) return null;
  const raw = m.created_at ?? m.createdAt ?? m.sent_at ?? m.sentAt ?? m.timestamp;
  if (raw == null || raw === '') return null;
  const t = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(String(raw));
  return Number.isFinite(t) ? t : null;
}

export function extractText(m: unknown): string {
  if (!isObj(m)) return '';
  for (const c of [m.content, m.text, m.message, m.body, m.message_text, m.content_text]) {
    if (typeof c === 'string' && c.trim()) return c;
    if (isObj(c)) {
      const n = c.text ?? c.content ?? c.message ?? c.body;
      if (typeof n === 'string' && n.trim()) return n;
    }
  }
  return '';
}

/** Plain text for QA: HTML tags and entities removed, whitespace kept readable. */
export function plainText(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/[​-‍﻿]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const AUDIO_URL = /\.(ogg|oga|opus|mp3|m4a|aac|wav|amr|webm)(\?|$)/i;
const VIDEO_URL = /\.(mp4|mov|m4v|3gp|mkv)(\?|$)/i;
const MEDIA_KEYS = ['attachments', 'attachment', 'files', 'file', 'media', 'medias', 'url', 'file_url', 'fileUrl', 'media_url', 'mediaUrl', 'src', 'link', 'path', 'payload', 'data', 'metadata', 'extra', 'content'];

/**
 * The picture / voice / video / file a message carries, with its link, e.g. { label: '[voice]', url }.
 * Only the message's own media fields are searched (never avatars or profile pictures).
 */
export function mediaOf(m: unknown): { label: string; url: string } | null {
  if (!isObj(m)) return null;
  const urls: string[] = [];
  for (const k of MEDIA_KEYS) {
    let v = m[k];
    if (typeof v === 'string' && /^\s*[[{]/.test(v)) v = safeJson(v);
    urls.push(...findUrls(stripAvatars(v), 0));
    if (urls.length) break;
  }
  const url = urls[0];
  if (!url) return null;
  const type = String(m.type ?? m.message_type ?? m.content_type ?? m.media_type ?? '').toLowerCase();
  const label =
    /image|photo|picture|sticker/.test(type) || IMAGE_URL.test(url) ? '[image]'
    : /audio|voice/.test(type) || AUDIO_URL.test(url) ? '[voice]'
    : /video/.test(type) || VIDEO_URL.test(url) ? '[video]'
    : '[file]';
  return { label, url };
}
function stripAvatars(v: unknown, depth = 0): unknown {
  if (depth > 4 || v == null) return v;
  if (Array.isArray(v)) return v.map((x) => stripAvatars(x, depth + 1));
  if (!isObj(v)) return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => !/avatar|profile|photo_url|picture_url|icon|logo|thumbnail_of_sender|sender|user|customer|agent|admin|bot/i.test(k))
      .map(([k, x]) => [k, stripAvatars(x, depth + 1)]),
  );
}

/** What to show when a message has no text (photo, sticker, file …). */
export function attachmentLabel(m: unknown): string {
  if (!isObj(m)) return '[attachment]';
  const type = String(m.type ?? m.message_type ?? m.content_type ?? m.media_type ?? '').toLowerCase();
  if (/image|photo|picture/.test(type)) return '[image]';
  if (/video/.test(type)) return '[video]';
  if (/audio|voice/.test(type)) return '[voice]';
  if (/sticker/.test(type)) return '[sticker]';
  if (/file|document/.test(type)) return '[file]';
  return type && type !== 'text' ? `[${type.slice(0, 30)}]` : '[attachment]';
}

export function extractSender(m: unknown): string {
  if (!isObj(m)) return '';
  const raw = m.sender ?? m.senderType ?? m.sender_type ?? m.role ?? m.author_type ?? m.user_type ?? '';
  if (isObj(raw)) return String(raw.type ?? raw.role ?? raw.name ?? '').trim().toLowerCase();
  return String(raw || '').trim().toLowerCase();
}

function hasAgentIdentity(m: Obj): boolean {
  const direct = [m.agent_id, m.agentId, m.admin_id, m.adminId, m.operator_id, m.operatorId, m.staff_id, m.staffId, m.support_id, m.supportId];
  if (direct.some((v) => normId(v))) return true;
  return [m.agent, m.admin, m.operator, m.staff, m.support].some((o) => isObj(o) && normId(o.id ?? o._id ?? o.user_id ?? o.userId));
}

function hasCustomerIdentity(m: Obj): boolean {
  if (normId(m.customer_id ?? m.customerId)) return true;
  const c = m.customer;
  return isObj(c) && !!normId(c.id ?? c._id ?? c.user_id ?? c.userId ?? c.customer_id ?? c.customerId);
}

/** IDs that can be the actual sender. customer_id is excluded on purpose: ICX attaches it to agent messages too. */
export function actorIds(m: unknown): string[] {
  if (!isObj(m)) return [];
  const v: unknown[] = [
    m.sender_id, m.senderId, m.user_id, m.userId, m.from_user_id, m.fromUserId, m.author_id, m.authorId, m.created_by, m.createdBy,
    m.agent_id, m.agentId, m.admin_id, m.adminId, m.operator_id, m.operatorId, m.staff_id, m.staffId, m.support_id, m.supportId,
  ];
  for (const o of [m.sender, m.user, m.author, m.from, m.agent, m.admin, m.operator, m.staff, m.support]) {
    if (isObj(o)) v.push(o.id, o._id, o.user_id, o.userId, o.sender_id, o.senderId);
  }
  return [...new Set(v.map(normId).filter(Boolean))];
}

export function messageKey(m: unknown): string {
  if (isObj(m)) {
    for (const v of [m.id, m._id, m.message_id, m.messageId, m.uuid, m.message_uuid, m.messageUuid, m.client_message_id, m.clientMessageId]) {
      const id = normId(v);
      if (id) return id;
    }
  }
  const t = extractTime(m);
  return t ? `T${t}` : '';
}

export function customerIds(session: unknown): string[] {
  if (!isObj(session)) return [];
  const v: unknown[] = [session.customer_id, session.customerId];
  const c = session.customer;
  if (isObj(c)) v.push(c.id, c._id, c.user_id, c.userId, c.customer_id, c.customerId);
  else v.push(c);
  v.push(session.from_user_id, session.fromUserId);
  return [...new Set(v.map(normId).filter(Boolean))];
}

export function primaryCustomerId(session: unknown): string {
  return customerIds(session)[0] ?? '';
}

export type Side = 'agent' | 'customer' | 'nonhuman' | 'unknown';

/** Same fail-safe order as the script: explicit roles, agent fields, customer IDs, then bot_id as a weak hint. */
export function resolveSide(session: unknown, m: unknown): { side: Side; label: string } {
  const explicit = extractSender(m);
  if (AGENT_SENDERS.includes(explicit)) return { side: 'agent', label: explicit };
  if (CUSTOMER_SENDERS.includes(explicit)) return { side: 'customer', label: explicit };
  if (NON_HUMAN_SENDERS.includes(explicit)) return { side: 'nonhuman', label: explicit };
  if (!isObj(m)) return { side: 'unknown', label: 'not-an-object' };
  if (hasAgentIdentity(m)) return { side: 'agent', label: 'agent-field' };
  const actors = actorIds(m);
  const cust = customerIds(session);
  if (actors.length && cust.length && actors.some((id) => cust.includes(id))) return { side: 'customer', label: 'customer-actor-id' };
  if (m.bot_id) {
    if (hasCustomerIdentity(m) || actors.length) return { side: 'unknown', label: 'bot-id-with-human-metadata' };
    return { side: 'nonhuman', label: 'bot' };
  }
  if (hasCustomerIdentity(m)) return { side: 'unknown', label: 'customer-metadata-unresolved' };
  return { side: 'unknown', label: explicit || (actors.length ? 'unresolved-human-id' : 'unresolved-human') };
}

/**
 * Sender type stored for QA. The script is cautious about "unknown" because it decides whether to
 * message a customer; for QA we resolve the common unknown case further: a human sender whose ID is
 * the chat's assignee (or any known agent) is an agent. Remaining unknowns are stored as "system" and
 * counted, so they are visible in the connection test.
 */
export function senderTypeFor(session: unknown, m: unknown, agentIds: Set<string>): { sender: SenderType; unresolved: boolean; rule: string } {
  // Workflow automation and system events first: they can carry bot or agent IDs too.
  if (isWorkflowMessage(m)) return { sender: 'workflow', unresolved: false, rule: 'workflow' };
  const { side, label } = resolveSide(session, m);
  if (side === 'agent') return { sender: 'agent', unresolved: false, rule: label };
  if (side === 'customer') return { sender: 'customer', unresolved: false, rule: label };
  if (isSystemEvent(m)) return { sender: 'system', unresolved: false, rule: 'system-event' };
  if (side === 'nonhuman') return { sender: label === 'system' ? 'system' : 'bot', unresolved: false, rule: label };
  if (actorIds(m).some((id) => agentIds.has(id))) return { sender: 'agent', unresolved: false, rule: 'assignee-id' };
  if (isNotification(m)) return { sender: 'system', unresolved: false, rule: 'notification' };
  return { sender: 'system', unresolved: true, rule: `unresolved:${label}` };
}

export function isNotification(m: unknown): boolean {
  if (!isObj(m)) return false;
  if (m.notification_data || m.notificationData) return true;
  const type = String(m.type ?? m.message_type ?? '').toLowerCase();
  return /notif|system|event/.test(type);
}

/** Display name of the sender, when the message carries one. */
export function senderName(m: unknown): string {
  if (!isObj(m)) return '';
  for (const o of [m.sender, m.user, m.author, m.from, m.agent]) {
    if (isObj(o)) {
      const n = o.name ?? o.full_name ?? o.display_name ?? o.username ?? o.first_name;
      if (typeof n === 'string' && n.trim()) return n.trim().slice(0, 100);
    }
  }
  for (const v of [m.sender_name, m.senderName, m.user_name, m.agent_name]) if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 100);
  return '';
}

export function extractAssignee(s: unknown): string {
  if (!isObj(s)) return '';
  for (const v of [s.assignedAgentId, s.assigned_agent_id, s.assignee_id, s.assigneeId, s.assigned_to_id, s.assignedToId]) {
    const id = normId(v);
    if (id) return id;
  }
  for (const o of [s.assignedTo, s.assigned_to, s.assignee, s.assigned_agent, s.assignedAgent]) {
    if (!o) continue;
    if (!isObj(o)) return normId(o);
    const id = normId(o.id ?? o._id ?? o.user_id ?? o.name);
    if (id) return id;
  }
  return '';
}

/** Name of the assignee when the session object carries it. */
export function assigneeName(s: unknown): string {
  if (!isObj(s)) return '';
  for (const o of [s.assignedTo, s.assigned_to, s.assignee, s.assigned_agent, s.assignedAgent]) {
    if (isObj(o)) {
      const n = o.name ?? o.full_name ?? o.display_name ?? o.username;
      if (typeof n === 'string' && n.trim()) return n.trim().slice(0, 100);
    }
  }
  return '';
}

export function sessionStatus(s: unknown): string {
  if (!isObj(s)) return '';
  return String(s.status ?? s.session_status ?? s.sessionStatus ?? '').trim().toUpperCase();
}

export function lastMessage(s: unknown): unknown {
  if (!isObj(s)) return null;
  const d = s.last_message ?? s.lastMessage ?? s.latest_message ?? s.latestMessage;
  return isObj(d) ? d : null;
}

export function activityMs(s: unknown): number {
  const t = extractTime(lastMessage(s));
  if (t) return t;
  if (!isObj(s)) return 0;
  for (const raw of [s.last_message_at, s.lastMessageAt, s.updated_at, s.updatedAt]) {
    if (raw) {
      const d = Date.parse(String(raw));
      if (Number.isFinite(d)) return d;
    }
  }
  return 0;
}

export function sessionStartMs(s: unknown): number | null {
  if (!isObj(s)) return null;
  for (const raw of [s.created_at, s.createdAt, s.started_at, s.startedAt, s.opened_at]) {
    if (raw) {
      const d = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(String(raw));
      if (Number.isFinite(d)) return d;
    }
  }
  return null;
}

export function botName(s: unknown): string {
  if (!isObj(s)) return '';
  const b = s.bot;
  const n = isObj(b) ? b.name ?? b.username ?? b.display_name : s.bot_name;
  return n ? String(n).trim().slice(0, 100) : '';
}

/** True when the customer message is a button / menu choice in a flow (ICX sets action_id). */
export function isMenuChoice(m: unknown): boolean {
  return isObj(m) && !!normId(m.action_id ?? m.actionId);
}

/** True when the message may hold submitted form answers (form type, or non-empty data / variables). */
export function mayHoldForm(m: unknown): boolean {
  if (!isObj(m)) return false;
  if (/form/i.test(String(m.type ?? m.message_type ?? ''))) return true;
  return [m.data, m.variables, m.form_data, m.formData].some((v) => (isObj(v) && Object.keys(v).length > 0) || (Array.isArray(v) && v.length > 0));
}

/** ICX team of a chat session (team_id, or a team object). */
export function teamOf(s: unknown): string {
  if (!isObj(s)) return '';
  const t = s.team_id ?? s.teamId ?? (isObj(s.team) ? s.team.id : s.team);
  return normId(t);
}

/**
 * The player's name as ICX shows it in the chat header (e.g. "7330934687", a Telegram name or the
 * username): the customer / contact / visitor object of the chat, or the customer_name field.
 */
export function customerNameOf(s: unknown): string {
  if (!isObj(s)) return '';
  const pick = (o: unknown): unknown =>
    isObj(o) ? o.username ?? o.user_name ?? o.name ?? o.display_name ?? o.displayName ?? o.full_name ?? o.nickname ?? ([o.first_name, o.last_name].filter(Boolean).join(' ') || undefined) : undefined;
  // ICX keeps the player's "DI User ID" on customer.metadata.user_id (e.g. "qateam020"); that is the ID the
  // team uses. Then the DI username (metadata.user_name), then the customer's own name.
  const notUuid = (v: unknown) => v != null && String(v).trim() !== '' && !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(v));
  const diId = (o: unknown): unknown => {
    if (!isObj(o)) return undefined;
    for (const src of [isObj(o.metadata) ? o.metadata : null, o]) {
      if (!src) continue;
      for (const k of ['di_user_id', 'diUserId', 'user_id', 'userId', 'external_user_id', 'externalUserId', 'player_id', 'playerId', 'member_id', 'login_id']) {
        const v = src[k];
        if ((typeof v === 'string' || typeof v === 'number') && notUuid(v) && !(src === o && k === 'user_id' && String(v) === String(o.id))) return v;
      }
      // "DI ID" is "<site>_<DI User ID>" (e.g. "56_qateam020"): the part after the site number.
      for (const k of ['di_id', 'diId', 'external_id', 'externalId', 'third_party_id', 'source_id']) {
        const m = typeof src[k] === 'string' ? /^\d+_(.+)$/.exec(String(src[k])) : null;
        if (m) return m[1];
      }
      if (src !== o)
        for (const v of Object.values(src)) {
          const m = typeof v === 'string' ? /^\d{1,4}_([A-Za-z0-9_.@\-]{2,60})$/.exec(v) : null;
          if (m) return m[1];
        }
    }
    return undefined;
  };
  const meta = (o: unknown): unknown => diId(o) ?? (isObj(o) && isObj(o.metadata) ? pick(o.metadata) : undefined);
  const v =
    s.customer_username ?? s.customerUsername ?? meta(s.customer) ?? s.customer_name ?? s.customerName ?? s.visitor_name ?? s.contact_name ??
    pick(s.customer) ?? meta(s.contact) ?? pick(s.contact) ?? pick(s.visitor) ?? pick(s.end_user) ?? pick(s.player) ?? '';
  const n = String(typeof v === 'string' || typeof v === 'number' ? v : '').trim();
  // Placeholders are not names.
  if (!n || /^(guest|visitor|anonymous|customer|user|unknown|n\/a|null|undefined)\b/i.test(n)) return '';
  return n.slice(0, 60);
}

/**
 * For the connection test: every short field about the player (customer object, its metadata, and fields named
 * like user / customer / player / member / external / di), with their values, so the DI User ID can be found.
 * Message text is never included.
 */
export function playerFieldsOf(o: unknown, prefix: string, out: Record<string, string> = {}): Record<string, string> {
  if (!isObj(o)) return out;
  const show = (path: string, v: unknown) => {
    if (v == null || typeof v === 'object') return;
    const t = String(v);
    if (t.length > 80) return;
    if (!(path in out)) out[path] = t;
  };
  for (const [k, v] of Object.entries(o)) {
    if (/content|text|body|message|html|caption|password|token|secret/i.test(k)) continue;
    if (k === 'customer' || k === 'contact' || k === 'visitor' || k === 'player' || k === 'end_user') {
      if (isObj(v)) {
        for (const [k2, v2] of Object.entries(v)) {
          if (/password|token|secret|avatar|photo/i.test(k2)) continue;
          if (isObj(v2)) for (const [k3, v3] of Object.entries(v2)) show(`${prefix}${k}.${k2}.${k3}`, v3);
          else show(`${prefix}${k}.${k2}`, v2);
        }
      } else show(`${prefix}${k}`, v);
    } else if (/user|customer|player|member|external|^di|_di|login|account/i.test(k)) {
      if (isObj(v)) for (const [k2, v2] of Object.entries(v)) show(`${prefix}${k}.${k2}`, v2);
      else show(`${prefix}${k}`, v);
    }
  }
  return out;
}

export function channelOf(s: unknown): string {
  if (!isObj(s)) return '';
  const raw = s.source ?? s.channel ?? s.platform ?? '';
  const v = isObj(raw) ? raw.type ?? raw.name ?? raw.source ?? '' : raw;
  return String(v || '').trim().toLowerCase().slice(0, 30);
}

/** "This conversation has been assigned to Nagis." / "... assigned to BDT MON 2 by BDT MON 2." */
/** The agent a chat was assigned to, from an assignment notice ("action: assign, target: { id }"). */
export function assignNoticeTarget(m: unknown): { id: string; name: string } | null {
  if (!isObj(m)) return null;
  let nd: unknown = m.notification_data ?? m.notificationData ?? null;
  if (typeof nd === 'string') {
    try {
      nd = JSON.parse(nd);
    } catch {
      nd = null;
    }
  }
  if (!isObj(nd)) return null;
  const kind = [nd.action, nd.type, nd.event, nd.key].map((v) => String(v ?? '')).join(' ');
  const target = nd.target ?? nd.assignee ?? nd.new_assignee;
  if (!/assign/i.test(kind) || !isObj(target)) return null;
  const id = String(target.id ?? target._id ?? target.user_id ?? '');
  return id ? { id, name: String(target.name ?? '').trim() } : null;
}

export function assignNoticeName(m: unknown, assigneeId: string): string {
  if (!isObj(m)) return '';
  let nd: unknown = m.notification_data ?? m.notificationData ?? null;
  if (typeof nd === 'string') {
    try {
      nd = JSON.parse(nd);
    } catch {
      nd = null;
    }
  }
  if (isObj(nd)) {
    const byId = findNameById(nd, assigneeId, 0);
    if (byId) return byId;
    const kind = [nd.action, nd.type, nd.event, nd.key].map((v) => String(v ?? '')).join(' ');
    const target = nd.target ?? nd.assignee ?? nd.new_assignee;
    if (/assign/i.test(kind) && isObj(target) && target.name && !(target.id || target._id || target.user_id)) return String(target.name).trim();
  }
  const text = extractText(m).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const r = /^this conversation has been assigned to\s+(.+?)(?:\s+by\s+.+?)?\s*\.?\s*$/i.exec(text);
  return r ? r[1]!.trim().slice(0, 100) : '';
}

function findNameById(o: unknown, id: string, depth: number): string {
  if (!id || !o || typeof o !== 'object' || depth > 3) return '';
  if (Array.isArray(o)) {
    for (const x of o) {
      const f = findNameById(x, id, depth + 1);
      if (f) return f;
    }
    return '';
  }
  const ob = o as Obj;
  if (normId(ob.id ?? ob._id ?? ob.user_id ?? ob.userId) === id) {
    const n = ob.name ?? ob.full_name ?? ob.display_name ?? ob.username;
    if (n) return String(n).trim();
  }
  for (const v of Object.values(ob)) {
    if (v && typeof v === 'object') {
      const f = findNameById(v, id, depth + 1);
      if (f) return f;
    }
  }
  return '';
}

/** The session id a message belongs to, when the message carries one. */
export function messageSessionId(m: unknown): string {
  if (!isObj(m)) return '';
  return normId(m.session_id ?? m.sessionId ?? m.chat_session_id ?? m.chatSessionId);
}

/** Session object from a detail response (data, data.chat_session, data.session …). */
export function sessionFromDetail(detail: unknown): Obj | null {
  if (!isObj(detail)) return null;
  const d = isObj(detail.data) ? detail.data : detail;
  if (d.id) return d;
  for (const c of [d.chat_session, d.chatSession, d.session, d.current_session, d.currentSession]) if (isObj(c)) return c;
  return d;
}

/** The access token in a sign-in response. */
export function parseAccessToken(data: unknown): string {
  const p = isObj(data) && isObj(data.data) ? data.data : data;
  if (!isObj(p)) return '';
  return String(p.token ?? p.accessToken ?? p.access_token ?? '').trim();
}

/** Display name in a /users/{id} response. */
export function userNameFromResponse(data: unknown): string {
  const p = isObj(data) && isObj(data.data) ? data.data : data;
  if (!isObj(p)) return '';
  const u = isObj(p.user) ? p.user : p;
  const n = u.name ?? u.full_name ?? u.display_name ?? u.username ?? [u.first_name, u.last_name].filter(Boolean).join(' ');
  return n ? String(n).trim().slice(0, 100) : '';
}

/** Top-level keys of an object, for the connection test (never values). */
export function keysOf(o: unknown): string[] {
  return isObj(o) ? Object.keys(o).sort().slice(0, 80) : [];
}

/**
 * For the connection test: every top-level field of an object with a short, content-free summary of
 * its value (texts are cut, IDs shortened, objects listed by their keys), so we can see how ICX marks
 * senders, workflows, brands and channels without showing message text.
 */
const CONTENT_KEYS = new Set(['content', 'text', 'message', 'body', 'message_text', 'content_text', 'html', 'caption']);
export function summarizeFields(o: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(o)) return out;
  for (const [k, v] of Object.entries(o).slice(0, 60)) {
    if (CONTENT_KEYS.has(k)) {
      const json = typeof v === 'string' && /^\s*[[{]/.test(v) ? safeJson(v) : null;
      out[k] = json !== null ? `json${shape(json, 2)}` : typeof v === 'string' ? `text(${v.length})` : isObj(v) || Array.isArray(v) ? shape(v, 2) : typeof v;
      continue;
    }
    if (v === null || v === undefined) out[k] = 'null';
    else if (typeof v === 'string') out[k] = /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(v) ? `id:${v.slice(0, 8)}` : v.length > 40 ? `${v.slice(0, 40)}…` : v;
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
    else if (Array.isArray(v)) out[k] = `[${v.length}]`;
    else if (isObj(v)) {
      const name = v.name ?? v.title ?? v.type ?? v.code;
      out[k] = `${shape(v, 2)}${typeof name === 'string' ? ` name=${name.slice(0, 30)}` : ''}`;
    } else out[k] = typeof v;
  }
  return out;
}

/** Workflow / automation messages (ICX workflow automation), recognised by sender, type or a workflow reference. */
export function isWorkflowMessage(m: unknown): boolean {
  if (!isObj(m)) return false;
  const explicit = extractSender(m);
  if (['workflow', 'automation', 'flow', 'auto', 'autoreply', 'auto_reply'].includes(explicit)) return true;
  const type = String(m.type ?? m.message_type ?? m.messageType ?? m.source_type ?? m.sourceType ?? '').toLowerCase();
  if (/workflow|automation|auto_?reply|flow_/.test(type)) return true;
  for (const k of ['workflow_id', 'workflowId', 'automation_id', 'automationId', 'flow_id', 'flowId', 'workflow_execution_id', 'workflowExecutionId']) if (normId(m[k])) return true;
  for (const k of ['workflow', 'automation', 'flow']) if (isObj(m[k])) return true;
  // ICX flow builder: a message sent by a flow block carries the block (with its flow_id) and no sender.
  // Customer replies only carry block_id / action_id (the button they pressed) with their own sender_id.
  if (isObj(m.block) && !normId(m.sender_id ?? m.senderId)) return true;
  const meta = m.metadata ?? m.meta ?? m.extra;
  if (isObj(meta)) for (const k of ['workflow_id', 'workflowId', 'automation_id', 'flow_id', 'workflow']) if (meta[k]) return true;
  return false;
}

/** System events shown as messages ("system_notification", assignment notices …). */
export function isSystemEvent(m: unknown): boolean {
  if (!isObj(m)) return false;
  const type = String(m.type ?? m.message_type ?? m.messageType ?? '').toLowerCase();
  return /system|notification|event|assign|transfer|close|resolve/.test(type) || !!(m.notification_data || m.notificationData);
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** Structure only (keys, nesting, array sizes), never values. */
function shape(v: unknown, depth: number): string {
  if (Array.isArray(v)) return `[${v.length}${v.length && depth > 0 ? ` of ${shape(v[0], depth - 1)}` : ''}]`;
  if (!isObj(v)) return typeof v;
  const keys = Object.keys(v).slice(0, 14);
  if (depth <= 0) return `{${keys.join(',')}}`;
  return `{${keys.map((k) => (isObj(v[k]) || Array.isArray(v[k]) ? `${k}:${shape(v[k], depth - 1)}` : k)).join(',')}}`;
}

/**
 * Answers of a form the customer submitted (ICX form builder), as "Label: value" lines.
 * Looks in the usual places: a form / data / payload object, or a JSON body; accepts
 * {label: value}, [{label|name|question|key, value|answer}] and {fields: [...]} shapes.
 */
export function formAnswers(m: unknown): string {
  if (!isObj(m)) return '';
  const candidates: unknown[] = [];
  for (const k of ['form_data', 'formData', 'form', 'form_values', 'formValues', 'answers', 'fields', 'data', 'variables', 'payload', 'metadata', 'meta', 'extra', 'content']) {
    const v = m[k];
    if (typeof v === 'string' && /^\s*[[{]/.test(v)) candidates.push(safeJson(v));
    else if (v && typeof v === 'object') candidates.push(v);
  }
  for (const c of candidates) {
    const lines = toLines(c, 0);
    if (lines.length) return lines.slice(0, 30).join('\n');
  }
  return '';
}

const LABEL_KEYS = ['label', 'name', 'question', 'title', 'key', 'field', 'field_name', 'fieldName'];
const VALUE_KEYS = ['value', 'answer', 'response', 'input', 'text', 'values', 'selected'];
function toLines(v: unknown, depth: number): string[] {
  if (depth > 3 || v == null) return [];
  if (Array.isArray(v)) {
    const out: string[] = [];
    for (const item of v) {
      if (isObj(item)) {
        const label = LABEL_KEYS.map((k) => item[k]).find((x) => typeof x === 'string' && x.trim());
        const value = VALUE_KEYS.map((k) => item[k]).find((x) => x !== undefined && x !== null && x !== '');
        if (label !== undefined && value !== undefined && !isObj(value) && !Array.isArray(value)) out.push(`${String(label).trim()}: ${fmtVal(value)}`);
        else if (label !== undefined) {
          // An upload question (screenshot …): the answer is a file, not text.
          const urls = findUrls(item, 0);
          out.push(`${String(label).trim()}: ${urls.length ? urls.map((u) => `${IMAGE_URL.test(u) || /image|photo|screenshot/i.test(JSON.stringify(item)) ? '[image]' : '[file]'} ${u}`).join(' ') : value !== undefined ? fmtVal(value) : '(no answer)'}`);
        } else out.push(...toLines(item, depth + 1));
      }
    }
    return out;
  }
  if (!isObj(v)) return [];
  for (const k of ['fields', 'answers', 'values', 'items', 'form_data', 'formData', 'form', 'data', 'submission']) {
    if (v[k] && typeof v[k] === 'object') {
      const inner = toLines(v[k], depth + 1);
      if (inner.length) return inner;
    }
  }
  // A flat {label: value} object: only primitive values, ignoring IDs and technical keys.
  const flat = Object.entries(v).filter(
    ([k, x]) => (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') && !/(^|_)(id|type|created_at|updated_at|timestamp|status|version)$/i.test(k),
  );
  return depth > 0 || flat.length >= 2 ? flat.slice(0, 30).map(([k, x]) => `${k}: ${fmtVal(x)}`) : [];
}
const IMAGE_URL = /\.(png|jpe?g|gif|webp|heic|bmp)(\?|$)/i;
/** http(s) links anywhere in a value (file answers of a form). */
function findUrls(v: unknown, depth: number): string[] {
  if (depth > 4 || v == null) return [];
  if (typeof v === 'string') return /^https?:\/\/\S+$/.test(v.trim()) ? [v.trim()] : [];
  if (Array.isArray(v)) return v.flatMap((x) => findUrls(x, depth + 1)).slice(0, 5);
  if (isObj(v)) return Object.values(v).flatMap((x) => findUrls(x, depth + 1)).slice(0, 5);
  return [];
}
function fmtVal(x: unknown): string {
  if (Array.isArray(x)) return x.map(fmtVal).join(', ');
  if (isObj(x)) return String(x.label ?? x.value ?? x.name ?? JSON.stringify(x)).slice(0, 200);
  return String(x).slice(0, 200);
}
