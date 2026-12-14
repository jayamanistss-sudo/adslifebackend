import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import * as crypto from 'node:crypto';

export type InlineButton = { text: string; callback_data?: string; url?: string };
export type InlineKeyboard = InlineButton[][];

export interface SendOptions {
  buttons?: InlineKeyboard;
  /** Persistent reply keyboard (the owner's main menu). */
  replyKeyboard?: string[][];
  removeKeyboard?: boolean;
  disablePreview?: boolean;
}

/** Escapes text for Telegram's HTML parse mode. */
export function esc(text: unknown): string {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** Thin client for the Telegram Bot API (https://core.telegram.org/bots/api). */
@Injectable()
export class TelegramApiService {
  private readonly logger = new Logger(TelegramApiService.name);
  private botUsername: string | null = null;

  constructor(private readonly config: ConfigService) {}

  get enabled(): boolean {
    return !!this.token;
  }

  private get token(): string {
    return this.config.get<string>('telegram.botToken') ?? '';
  }

  private get apiBase(): string {
    return (this.config.get<string>('telegram.apiBase') ?? 'https://api.telegram.org').replace(/\/$/, '');
  }

  /** Secret Telegram echoes in X-Telegram-Bot-Api-Secret-Token on every webhook call. */
  get webhookSecret(): string {
    return crypto.createHash('sha256').update(`adslife-telegram-webhook:${this.token}`).digest('hex').slice(0, 48);
  }

  /** Base https URL of the website for the bot's link buttons, or null. */
  get webBase(): string | null {
    const base = (this.config.get<string>('telegram.webUrl') || this.config.get<string>('frontendUrl') || '').replace(/\/$/, '');
    return base.startsWith('https://') ? base : null; // Telegram rejects http/localhost buttons
  }

  get webhookUrl(): string {
    const explicit = this.config.get<string>('telegram.webhookUrl');
    if (explicit) return explicit;
    const appUrl = (this.config.get<string>('appUrl') ?? '').replace(/\/$/, '');
    return appUrl.startsWith('https://') ? `${appUrl}/api/telegram/webhook` : '';
  }

  async call<T = any>(method: string, payload: Record<string, any> = {}): Promise<T> {
    if (!this.enabled) throw new Error('Telegram bot token is not configured');
    const res = await axios.post(`${this.apiBase}/bot${this.token}/${method}`, payload, {
      timeout: 20000,
      validateStatus: () => true,
    });
    if (!res.data?.ok) {
      const err: any = new Error(`Telegram ${method} failed: ${res.data?.description ?? res.status}`);
      err.telegram = res.data;
      throw err;
    }
    return res.data.result as T;
  }

  /** @username of the bot, cached after the first getMe. */
  async getBotUsername(): Promise<string | null> {
    if (this.botUsername) return this.botUsername;
    if (!this.enabled) return null;
    try {
      const me = await this.call<{ username: string }>('getMe');
      this.botUsername = me.username;
      return this.botUsername;
    } catch (e: any) {
      this.logger.warn(`getMe failed: ${e.message}`);
      return null;
    }
  }

  private markup(opts: SendOptions): Record<string, any> | undefined {
    if (opts.buttons) return { inline_keyboard: opts.buttons };
    if (opts.replyKeyboard) {
      return {
        keyboard: opts.replyKeyboard.map((row) => row.map((text) => ({ text }))),
        resize_keyboard: true,
        is_persistent: true,
      };
    }
    if (opts.removeKeyboard) return { remove_keyboard: true };
    return undefined;
  }

  sendMessage(chatId: string | number, html: string, opts: SendOptions = {}) {
    return this.call<{ message_id: number }>('sendMessage', {
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: opts.disablePreview ?? true },
      reply_markup: this.markup(opts),
    });
  }

  sendPhoto(chatId: string | number, photoUrl: string, captionHtml: string, opts: SendOptions = {}) {
    return this.call<{ message_id: number }>('sendPhoto', {
      chat_id: chatId,
      photo: photoUrl,
      caption: captionHtml.slice(0, 1024),
      parse_mode: 'HTML',
      reply_markup: this.markup(opts),
    });
  }

  /** Replaces a message's inline buttons (empty array removes them). */
  editButtons(chatId: string | number, messageId: number, buttons: InlineKeyboard) {
    return this.call('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: buttons },
    }).catch(() => undefined); // "message is not modified" etc. — harmless
  }

  editText(chatId: string | number, messageId: number, html: string, buttons: InlineKeyboard = []) {
    return this.call('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: html,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: buttons },
    }).catch(() => undefined);
  }

  answerCallback(callbackQueryId: string, text?: string) {
    return this.call('answerCallbackQuery', { callback_query_id: callbackQueryId, text }).catch(() => undefined);
  }

  typing(chatId: string | number, action: 'typing' | 'upload_photo' = 'typing') {
    return this.call('sendChatAction', { chat_id: chatId, action }).catch(() => undefined);
  }

  /** Downloads a file the user sent (bots may download files up to 20 MB). */
  async downloadFile(fileId: string): Promise<Buffer> {
    const file = await this.call<{ file_path: string }>('getFile', { file_id: fileId });
    const res = await axios.get(`${this.apiBase}/file/bot${this.token}/${file.file_path}`, {
      responseType: 'arraybuffer',
      timeout: 30000,
      maxContentLength: 20 * 1024 * 1024,
    });
    return Buffer.from(res.data);
  }
}
