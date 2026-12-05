import type { ChatMessage } from './enums';

/**
 * Canonical JSON for a session's messages. Used for storage and for the content hash that
 * powers duplicate detection, so the key order here must never change.
 */
export function canonicalMessagesJson(messages: readonly ChatMessage[]): string {
  return JSON.stringify(
    messages.map((m) => {
      const out: ChatMessage = {
        seq: m.seq,
        sender: m.sender,
        senderName: m.senderName,
        content: m.content,
        sentAt: m.sentAt,
      };
      if (m.rawSentAt !== undefined) out.rawSentAt = m.rawSentAt;
      return out;
    }),
  );
}

export async function sha256Hex(input: string | ArrayBuffer | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function messagesContentHash(messages: readonly ChatMessage[]): Promise<string> {
  return sha256Hex(canonicalMessagesJson(messages));
}
