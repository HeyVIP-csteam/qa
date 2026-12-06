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
  const { side, label } = resolveSide(session, m);
  if (side === 'agent') return { sender: 'agent', unresolved: false, rule: label };
  if (side === 'customer') return { sender: 'customer', unresolved: false, rule: label };
  if (side === 'nonhuman') return { sender: label === 'system' || label === 'workflow' || label === 'automation' ? 'system' : 'bot', unresolved: false, rule: label };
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

export function channelOf(s: unknown): string {
  if (!isObj(s)) return '';
  const raw = s.source ?? s.channel ?? s.platform ?? '';
  const v = isObj(raw) ? raw.type ?? raw.name ?? raw.source ?? '' : raw;
  return String(v || '').trim().toLowerCase().slice(0, 30);
}

/** "This conversation has been assigned to Nagis." / "... assigned to BDT MON 2 by BDT MON 2." */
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
