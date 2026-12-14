import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { isPrimaryInstance } from '../common/utils/cron-guard';
import { TelegramApiService, esc } from './telegram-api.service';
import { TelegramNotifierService } from './telegram-notifier.service';
import { TelegramBotService } from './telegram-bot.service';
import { addDays, prettyDate, todayIst } from './telegram-dates';

const COMMANDS = [
  { command: 'newoffer', description: 'Post a new offer' },
  { command: 'code', description: "Check a customer's code" },
  { command: 'offers', description: 'My offers — pause, resume, extend' },
  { command: 'today', description: "Today's numbers" },
  { command: 'settings', description: 'Alerts and daily summary' },
  { command: 'help', description: 'What I can do' },
  { command: 'cancel', description: 'Stop what I\'m doing' },
];

/** Registers the webhook on boot and runs the owner-facing scheduled messages. */
@Injectable()
export class TelegramCronService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TelegramCronService.name);

  constructor(
    private readonly api: TelegramApiService,
    private readonly notifier: TelegramNotifierService,
    private readonly bot: TelegramBotService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onApplicationBootstrap() {
    if (!this.api.enabled || !isPrimaryInstance()) return;
    // Not awaited: Telegram being slow must never delay the API starting.
    this.registerWebhook().catch((e) => this.logger.warn(`Telegram setup failed: ${e.message}`));
  }

  private async registerWebhook() {
    const url = this.api.webhookUrl;
    if (!url) {
      this.logger.warn('Telegram bot token set but no https APP_URL / TELEGRAM_WEBHOOK_URL — webhook not registered');
      return;
    }
    await this.api.call('setWebhook', {
      url,
      secret_token: this.api.webhookSecret,
      allowed_updates: ['message', 'callback_query'],
      max_connections: 20,
    });
    await this.api.call('setMyCommands', { commands: COMMANDS });
    // What people see before tapping Start, and on the bot's profile.
    await this.api.call('setMyDescription', {
      description:
        'AdsLife assistant for shop owners.\n\n' +
        '📸 Post offers by sending a photo\n✅ Check customer codes\n📋 Pause or extend offers\n' +
        '🔔 Get alerts for followers, reviews and approvals\n\n' +
        'To connect your shop, open your AdsLife vendor dashboard and tap "Connect Telegram".',
    });
    await this.api.call('setMyShortDescription', {
      short_description: 'Post offers, check customer codes and get shop alerts — for AdsLife shop owners.',
    });
    this.logger.log(`Telegram webhook registered for @${await this.api.getBotUsername()} → ${url}`);
  }

  /** Evening summary for owners who had any activity today. */
  @Cron('30 20 * * *', { name: 'telegram_daily_summary', timeZone: 'Asia/Kolkata' })
  async dailySummary() {
    if (!this.api.enabled || !isPrimaryInstance()) return;
    const links: { chat_id: string; vendor_id: number; business_name: string }[] = await this.dataSource.query(
      `SELECT l.chat_id, l.vendor_id, v.business_name
         FROM telegram_links l
         JOIN vendors v ON v.id = l.vendor_id AND v.user_id = l.user_id
        WHERE l.daily_summary_enabled = true`,
    );
    let sent = 0;
    for (const l of links) {
      const s = await this.bot.stats(l.vendor_id);
      if (s.views + s.saves + s.followers + s.redeemed === 0) continue; // nothing happened — don't nag
      if (await this.notifier.sendSafely(l.chat_id, this.bot.summaryText(l.business_name, s, "Today's summary"))) sent++;
    }
    this.logger.log(`Telegram daily summary → ${sent}/${links.length}`);
  }

  /** Morning heads-up for offers that end tomorrow, with a one-tap extend. */
  @Cron('0 10 * * *', { name: 'telegram_offer_ending', timeZone: 'Asia/Kolkata' })
  async offersEndingTomorrow() {
    if (!this.api.enabled || !isPrimaryInstance()) return;
    const tomorrow = addDays(todayIst(), 1);
    // valid_until is stored as the chosen date at 23:59:59 server-local time,
    // so its ::date is the date the owner picked.
    const rows: { chat_id: string; id: number; title: string }[] = await this.dataSource.query(
      `SELECT l.chat_id, o.id, o.title
         FROM offers o
         JOIN telegram_links l ON l.vendor_id = o.vendor_id AND l.alerts_enabled = true
         JOIN vendors v ON v.id = l.vendor_id AND v.user_id = l.user_id
        WHERE o.is_active = true AND o.valid_until::date = $1::date`,
      [tomorrow],
    );
    for (const r of rows) {
      await this.notifier.sendSafely(r.chat_id,
        `⏳ <b>${esc(r.title)}</b> ends tomorrow (${prettyDate(tomorrow)}). Keep it running?`,
        [[{ text: '📅 +7 days', callback_data: `ext:${r.id}` }, { text: 'Let it end', callback_data: `end:${r.id}` }]]);
    }
    if (rows.length) this.logger.log(`Telegram offer-ending reminders → ${rows.length}`);
  }
}
