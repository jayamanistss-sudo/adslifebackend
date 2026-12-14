import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { TelegramApiService, InlineKeyboard, esc } from './telegram-api.service';

/**
 * Notification types a shop owner cares about. PushService forwards these to
 * the owner's connected Telegram chat as well; customer-facing types (promos,
 * new offers from shops they follow, ...) are never forwarded.
 */
const VENDOR_ALERT_TYPES = new Set([
  'new_follower',
  'new_review',
  'banner_approved',
  'banner_rejected',
  'banner_live',
  'spotlight_approved',
  'spotlight_rejected',
  'offer_admin_removed',
  'plan_activated',
  'plan_expired',
  'support_reply',
  'vendor_approved',
  'business_claim_approved',
  'business_claim_rejected',
  'vendor_digest',
]);

/** Telegram errors that mean this chat can't be messaged any more. */
const DEAD_CHAT = /blocked by the user|user is deactivated|chat not found|bot was kicked/i;

@Injectable()
export class TelegramNotifierService {
  private readonly logger = new Logger(TelegramNotifierService.name);

  constructor(
    private readonly api: TelegramApiService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** Called by PushService.send for every notification; ignores non-vendor types. */
  async forwardNotification(
    userIds: number[], title: string, body: string, data: Record<string, string>,
  ): Promise<void> {
    if (!this.api.enabled || !userIds.length) return;
    if (!VENDOR_ALERT_TYPES.has(data.type ?? '')) return;

    const links: { chat_id: string }[] = await this.dataSource.query(
      `SELECT l.chat_id
         FROM telegram_links l
         JOIN vendors v ON v.id = l.vendor_id AND v.user_id = l.user_id
        WHERE l.user_id = ANY($1::int[]) AND l.alerts_enabled = true`,
      [userIds],
    );
    if (!links.length) return;

    const html = `🔔 <b>${esc(title)}</b>\n${esc(body)}`;
    const buttons = this.openButton(data.route);
    for (const l of links) await this.sendSafely(l.chat_id, html, buttons);
  }

  /** Sends an alert to a shop's connected chat (if any, and alerts are on). */
  async notifyVendor(vendorId: number, html: string, buttons?: InlineKeyboard): Promise<void> {
    if (!this.api.enabled) return;
    const rows: { chat_id: string }[] = await this.dataSource.query(
      `SELECT l.chat_id
         FROM telegram_links l
         JOIN vendors v ON v.id = l.vendor_id AND v.user_id = l.user_id
        WHERE l.vendor_id = $1 AND l.alerts_enabled = true`,
      [vendorId],
    );
    for (const r of rows) await this.sendSafely(r.chat_id, html, buttons);
  }

  /** Sends a message; forgets the chat if the owner blocked the bot. */
  async sendSafely(chatId: string, html: string, buttons?: InlineKeyboard): Promise<boolean> {
    try {
      await this.api.sendMessage(chatId, html, buttons?.length ? { buttons } : {});
      return true;
    } catch (e: any) {
      const desc = e.telegram?.description ?? e.message;
      if (DEAD_CHAT.test(desc)) {
        await this.dataSource.query('DELETE FROM telegram_links WHERE chat_id = $1', [chatId]);
        this.logger.log(`Telegram chat ${chatId} unreachable (${desc}) — disconnected`);
      } else {
        this.logger.warn(`Telegram send to ${chatId} failed: ${desc}`);
      }
      return false;
    }
  }

  /** "Open in AdsLife" button for a web route like /vendor/reviews. */
  openButton(route?: string): InlineKeyboard | undefined {
    const base = this.api.webBase;
    if (!route?.startsWith('/') || !base) return undefined;
    return [[{ text: 'Open in AdsLife', url: `${base}${route}` }]];
  }
}
