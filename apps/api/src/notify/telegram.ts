/**
 * Telegram Bot API: only the calls the mistake notifications need. The bot token is set in Notifications
 * (stored encrypted). Sending works even when the bot also has a webhook elsewhere; listing groups
 * (getUpdates) only works when it has none.
 */
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export class TelegramError extends Error {
  constructor(
    message: string,
    public status: number,
    /** Telegram asks to wait this many seconds (429). */
    public retryAfter?: number,
  ) {
    super(message);
  }
}

export class Telegram {
  constructor(
    private token: string,
    private fetchFn: FetchFn = (u, i) => fetch(u, i),
  ) {}

  private async call<T>(method: string, body: Record<string, unknown> = {}): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new TelegramError(`cannot reach Telegram: ${(e as Error).message}`, 0);
    }
    let j: { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } } = {};
    try {
      j = await res.json();
    } catch {
      /* below */
    }
    if (!j.ok) throw new TelegramError(`Telegram ${method}: ${j.description ?? `HTTP ${res.status}`}`, res.status, j.parameters?.retry_after);
    return j.result as T;
  }

  getMe() {
    return this.call<{ id: number; username: string; first_name: string; can_read_all_group_messages?: boolean }>('getMe');
  }

  getWebhookInfo() {
    return this.call<{ url: string }>('getWebhookInfo');
  }

  /** Recent updates (no webhook only): the groups and topics the bot has seen messages from. */
  getUpdates() {
    return this.call<
      {
        message?: TgMessage;
        channel_post?: TgMessage;
        my_chat_member?: { chat: TgChat };
      }[]
    >('getUpdates', { limit: 100, allowed_updates: ['message', 'my_chat_member', 'channel_post'] });
  }

  async editButtons(chatId: string, messageId: string, keyboard: Keyboard | null) {
    try {
      await this.call('editMessageReplyMarkup', { chat_id: chatId, message_id: Number(messageId), reply_markup: { inline_keyboard: keyboard ?? [] } });
    } catch (e) {
      if (!/message is not modified/i.test((e as Error).message)) throw e;
    }
  }

  answerCallback(id: string, text?: string) {
    return this.call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text, show_alert: false } : {}) }).catch(() => undefined);
  }

  setWebhook(url: string, secret: string) {
    return this.call('setWebhook', { url, secret_token: secret, allowed_updates: ['message', 'callback_query', 'my_chat_member'], drop_pending_updates: true });
  }

  /** Deletes a bot message (e.g. its question asking for a reason, which also clears Telegram's reply bar). */
  async deleteMessage(chatId: string, messageId: string): Promise<void> {
    await this.call('deleteMessage', { chat_id: chatId, message_id: Number(messageId) }).catch(() => undefined);
  }

  deleteWebhook() {
    return this.call('deleteWebhook', { drop_pending_updates: false });
  }

  getChat(chatId: string) {
    return this.call<TgChat & { is_forum?: boolean }>('getChat', { chat_id: chatId });
  }

  sendMessage(chatId: string, threadId: string | null, html: string, opts: { replyTo?: string | null; keyboard?: Keyboard | null; forceReply?: boolean } = {}) {
    return this.call<{ message_id: number }>('sendMessage', {
      chat_id: chatId,
      ...(threadId ? { message_thread_id: Number(threadId) } : {}),
      text: html,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(opts.replyTo ? { reply_parameters: { message_id: Number(opts.replyTo), allow_sending_without_reply: true } } : {}),
      ...(opts.keyboard ? { reply_markup: { inline_keyboard: opts.keyboard } } : opts.forceReply ? { reply_markup: { force_reply: true, selective: true } } : {}),
    });
  }

  /** Edits the text (and buttons: none unless given); "message is not modified" is not an error. */
  async editMessage(chatId: string, messageId: string, html: string, keyboard: Keyboard | null = null): Promise<'edited' | 'same' | 'gone'> {
    try {
      await this.call('editMessageText', {
        chat_id: chatId,
        message_id: Number(messageId),
        text: html,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: keyboard ?? [] },
      });
      return 'edited';
    } catch (e) {
      const m = (e as Error).message;
      if (/message is not modified/i.test(m)) return 'same';
      if (/message to edit not found|message can't be edited/i.test(m)) return 'gone';
      throw e;
    }
  }
}

export type Keyboard = { text: string; callback_data: string }[][];

export interface TgChat {
  id: number;
  type: string;
  title?: string;
  is_forum?: boolean;
}
export interface TgMessage {
  chat: TgChat;
  message_thread_id?: number;
  is_topic_message?: boolean;
  forum_topic_created?: { name: string };
  reply_to_message?: { forum_topic_created?: { name: string } };
}

export const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
