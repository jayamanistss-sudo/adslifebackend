import {
  BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import axios from 'axios';
import * as crypto from 'node:crypto';
import { TelegramLink, TelegramChatState } from '../entities/telegram-link.entity';
import { TelegramLinkToken } from '../entities/telegram-link-token.entity';
import { TelegramOfferDraft } from '../entities/telegram-offer-draft.entity';
import { Offer } from '../entities/offer.entity';
import { OffersService } from '../offers/offers.service';
import { VendorService } from '../vendor/vendor.service';
import { TelegramApiService, InlineKeyboard, esc } from './telegram-api.service';
import { TelegramNotifierService } from './telegram-notifier.service';
import { TelegramOfferWriterService } from './telegram-offer-writer.service';
import { addDays, offerYmd, prettyDate, todayIst } from './telegram-dates';

const LINK_TOKEN_MINUTES = 15;
/** AI drafts per shop per day — keeps one chat from burning the free AI quota. */
const MAX_DRAFTS_PER_DAY = 30;
const MAX_OFFERS_LISTED = 8;
const CODE_RE = /^[A-Za-z0-9]{6}$/;

const MENU = {
  NEW: '➕ New offer',
  CODE: '✅ Check code',
  OFFERS: '📋 My offers',
  TODAY: '📊 Today',
  SETTINGS: '⚙️ Settings',
  HELP: '❓ Help',
} as const;
const MAIN_KEYBOARD = [[MENU.NEW, MENU.CODE], [MENU.OFFERS, MENU.TODAY], [MENU.SETTINGS, MENU.HELP]];

interface ShopContext {
  chatId: string;
  link: TelegramLink;
  vendor: { id: number; user_id: number; business_name: string; category: string | null };
}

interface TgUser { id: number; first_name?: string; last_name?: string; username?: string }
interface TgMessage {
  message_id: number;
  chat: { id: number; type: string };
  from?: TgUser;
  text?: string;
  caption?: string;
  photo?: { file_id: string; file_size?: number; width: number; height: number }[];
  document?: { file_id: string; mime_type?: string; file_size?: number };
  media_group_id?: string;
}
interface TgCallback { id: string; from: TgUser; data?: string; message?: { message_id: number; chat: { id: number } } }

const rupees = (n: number | null | undefined) => (n === null || n === undefined ? '' : `₹${Number(n).toLocaleString('en-IN')}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

@Injectable()
export class TelegramBotService {
  private readonly logger = new Logger(TelegramBotService.name);
  /** Updates are handled one at a time per chat, in arrival order. */
  private readonly chatQueues = new Map<string, Promise<void>>();
  private readonly seenUpdates = new Set<number>();
  private readonly seenMediaGroups = new Map<string, number>();

  constructor(
    private readonly api: TelegramApiService,
    private readonly notifier: TelegramNotifierService,
    private readonly writer: TelegramOfferWriterService,
    private readonly offers: OffersService,
    private readonly vendors: VendorService,
    @InjectRepository(TelegramLink) private readonly linkRepo: Repository<TelegramLink>,
    @InjectRepository(TelegramLinkToken) private readonly tokenRepo: Repository<TelegramLinkToken>,
    @InjectRepository(TelegramOfferDraft) private readonly draftRepo: Repository<TelegramOfferDraft>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  // ───────────────────────── Dashboard side (web API) ─────────────────────────

  private async ownVendor(userId: number) {
    if (!userId) throw new NotFoundException('Vendor profile not found');
    const rows = await this.dataSource.query(
      'SELECT id, user_id, business_name FROM vendors WHERE user_id = $1 LIMIT 1', [userId],
    );
    if (!rows.length) throw new NotFoundException('Vendor profile not found');
    return rows[0] as { id: number; user_id: number; business_name: string };
  }

  async status(userId: number) {
    const vendor = await this.ownVendor(userId);
    const botUsername = this.api.enabled ? await this.api.getBotUsername() : null;
    const link = await this.linkRepo.findOne({ where: { vendor_id: vendor.id } });
    const linked = !!link && link.user_id === vendor.user_id;
    return {
      available: !!botUsername,
      bot_username: botUsername,
      linked,
      tg_username: linked ? link!.tg_username : null,
      tg_name: linked ? link!.tg_name : null,
      linked_at: linked ? link!.linked_at : null,
      alerts_enabled: linked ? link!.alerts_enabled : true,
      daily_summary_enabled: linked ? link!.daily_summary_enabled : true,
    };
  }

  /** One-time t.me link that connects the owner's Telegram to this shop. */
  async createLinkToken(userId: number) {
    const vendor = await this.ownVendor(userId);
    const botUsername = this.api.enabled ? await this.api.getBotUsername() : null;
    if (!botUsername) throw new BadRequestException('The Telegram assistant is not available yet');

    await this.dataSource.query(
      'DELETE FROM telegram_link_tokens WHERE vendor_id = $1 AND (used_at IS NOT NULL OR expires_at < now())',
      [vendor.id],
    );
    const token = crypto.randomBytes(24).toString('base64url'); // 32 chars, valid as a /start payload
    await this.tokenRepo.insert({
      token_hash: this.hash(token),
      vendor_id: vendor.id,
      user_id: userId,
      expires_at: new Date(Date.now() + LINK_TOKEN_MINUTES * 60 * 1000),
    });
    return { url: `https://t.me/${botUsername}?start=${token}`, expires_in: LINK_TOKEN_MINUTES * 60 };
  }

  async updateSettings(userId: number, dto: { alerts_enabled?: boolean; daily_summary_enabled?: boolean }) {
    const vendor = await this.ownVendor(userId);
    const patch: Partial<TelegramLink> = {};
    if (typeof dto.alerts_enabled === 'boolean') patch.alerts_enabled = dto.alerts_enabled;
    if (typeof dto.daily_summary_enabled === 'boolean') patch.daily_summary_enabled = dto.daily_summary_enabled;
    if (Object.keys(patch).length) await this.linkRepo.update({ vendor_id: vendor.id }, patch);
    return this.status(userId);
  }

  async unlink(userId: number) {
    const vendor = await this.ownVendor(userId);
    const link = await this.linkRepo.findOne({ where: { vendor_id: vendor.id } });
    if (!link) return { linked: false };
    await this.linkRepo.delete({ id: link.id });
    await this.api.sendMessage(
      link.chat_id,
      `🔌 This chat is disconnected from <b>${esc(vendor.business_name)}</b>. You can connect again anytime from your AdsLife vendor dashboard.`,
      { removeKeyboard: true },
    ).catch(() => undefined);
    return { linked: false };
  }

  private hash(token: string) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  // ───────────────────────────── Webhook entry ─────────────────────────────

  /** Queues an update; Telegram gets its 200 immediately (see controller). */
  enqueue(update: any): void {
    const id = Number(update?.update_id);
    if (Number.isFinite(id)) {
      if (this.seenUpdates.has(id)) return; // Telegram re-delivery
      this.seenUpdates.add(id);
      if (this.seenUpdates.size > 2000) this.seenUpdates.delete(this.seenUpdates.values().next().value as number);
    }
    const chatId = String(update?.message?.chat?.id ?? update?.callback_query?.message?.chat?.id ?? 'none');
    const prev = this.chatQueues.get(chatId) ?? Promise.resolve();
    const next = prev
      .then(() => this.handleUpdate(update))
      .catch((e) => this.logger.error(`Update ${id} failed: ${e?.stack ?? e}`))
      .finally(() => { if (this.chatQueues.get(chatId) === next) this.chatQueues.delete(chatId); });
    this.chatQueues.set(chatId, next);
  }

  async handleUpdate(update: any): Promise<void> {
    if (update.message) return this.onMessage(update.message);
    if (update.callback_query) return this.onCallback(update.callback_query);
  }

  private async context(chatId: string): Promise<ShopContext | null> {
    const link = await this.linkRepo.findOne({ where: { chat_id: chatId } });
    if (!link) return null;
    const rows = await this.dataSource.query(
      `SELECT v.id, v.user_id, v.business_name, v.category, u.is_active AS user_active
         FROM vendors v LEFT JOIN users u ON u.id = v.user_id
        WHERE v.id = $1`,
      [link.vendor_id],
    );
    const v = rows[0];
    // Shop deleted, handed to another owner, or the owner's account disabled.
    if (!v || v.user_id !== link.user_id || v.user_active === false) {
      await this.linkRepo.delete({ id: link.id });
      return null;
    }
    return { chatId, link, vendor: { id: v.id, user_id: v.user_id, business_name: v.business_name, category: v.category } };
  }

  private setState(ctx: ShopContext, state: TelegramChatState | null) {
    ctx.link.state = state;
    return this.linkRepo.update({ id: ctx.link.id }, { state: state as any });
  }

  // ───────────────────────────── Messages ─────────────────────────────

  private async onMessage(msg: TgMessage): Promise<void> {
    if (msg.chat?.type !== 'private') return; // groups/channels: owners only, in private
    const chatId = String(msg.chat.id);
    const text = (msg.text ?? msg.caption ?? '').trim();

    if (text.startsWith('/start')) {
      const payload = text.split(/\s+/)[1];
      if (payload) return this.linkChat(msg, payload);
    }

    const ctx = await this.context(chatId);
    if (!ctx) return this.notLinked(chatId);
    await this.linkRepo.update({ id: ctx.link.id }, { last_seen_at: new Date() });

    try {
      await this.route(ctx, msg, text);
    } catch (e: any) {
      this.logger.error(`Telegram chat ${chatId}: ${e?.stack ?? e}`);
      await this.api.sendMessage(chatId, 'Sorry, something went wrong on our side. Please try again.').catch(() => undefined);
    }
  }

  private async route(ctx: ShopContext, msg: TgMessage, text: string) {
    const cmd = text.toLowerCase().split(/[\s@]/)[0];

    if (cmd === '/start' || cmd === '/help' || text === MENU.HELP) return this.help(ctx, cmd === '/start');
    if (cmd === '/cancel') {
      await this.cancelOpenDrafts(ctx);
      await this.setState(ctx, null);
      return this.reply(ctx, 'Okay, cancelled. Send a photo anytime to post a new offer.');
    }
    if (cmd === '/newoffer' || text === MENU.NEW) {
      await this.cancelOpenDrafts(ctx);
      await this.setState(ctx, { mode: 'await_offer' });
      return this.reply(ctx,
        '📸 Send a <b>photo</b> of the product with a line about the offer, for example:\n' +
        '<i>20% off all cotton shirts, ₹999 → ₹799, till Sunday</i>\n\n' +
        'Tamil or English, both are fine. No photo? Just type the offer.');
    }
    if (cmd === '/code' || text === MENU.CODE) {
      await this.setState(ctx, { mode: 'await_code' });
      return this.reply(ctx, '✅ Type the customer\'s 6-character code (e.g. <b>AB12CD</b>).');
    }
    if (cmd === '/offers' || text === MENU.OFFERS) return this.listOffers(ctx);
    if (cmd === '/today' || text === MENU.TODAY) return this.today(ctx);
    if (cmd === '/settings' || text === MENU.SETTINGS) return this.settings(ctx);
    if (cmd.startsWith('/')) return this.help(ctx);

    // Photo (or an image sent as a file).
    const photoId = msg.photo?.length
      ? msg.photo[msg.photo.length - 1].file_id
      : msg.document?.mime_type?.startsWith('image/') ? msg.document.file_id : null;
    if (photoId) {
      // An album arrives as one message per photo; use the first one only.
      if (msg.media_group_id) {
        if (this.seenMediaGroups.has(msg.media_group_id)) return;
        this.seenMediaGroups.set(msg.media_group_id, Date.now());
        if (this.seenMediaGroups.size > 500) this.seenMediaGroups.delete(this.seenMediaGroups.keys().next().value as string);
      }
      return this.onPhoto(ctx, photoId, text);
    }

    if (!text) {
      return this.reply(ctx, 'I can read text and photos for now. Send a photo with the offer details, or type the offer.');
    }

    const state = ctx.link.state;
    if (state?.mode === 'await_code') return this.checkCode(ctx, text);
    if (state?.mode === 'edit_draft') return this.correctDraft(ctx, state.draft_id, text, state.asked ?? null);
    if (state?.mode === 'await_offer_text') return this.newDraft(ctx, text, state.image_url, null);
    // A lone 6-character word is almost always a customer's code.
    if (state?.mode !== 'await_offer' && CODE_RE.test(text)) return this.checkCode(ctx, text);
    return this.newDraft(ctx, text, null, null);
  }

  private reply(ctx: ShopContext, html: string, buttons?: InlineKeyboard) {
    return this.api.sendMessage(ctx.chatId, html, buttons ? { buttons } : {});
  }

  private async notLinked(chatId: string) {
    const url = this.webUrl('/vendor/dashboard');
    await this.api.sendMessage(
      chatId,
      '👋 This is the <b>AdsLife assistant for shop owners</b>.\n\n' +
      'To connect your shop, open your <b>Vendor dashboard</b> on AdsLife and tap <b>Connect Telegram</b>.',
      url ? { buttons: [[{ text: 'Open vendor dashboard', url }]] } : {},
    );
  }

  private async help(ctx: ShopContext, welcome = false) {
    const intro = welcome
      ? `👋 You're connected to <b>${esc(ctx.vendor.business_name)}</b>.\n\n`
      : '';
    await this.api.sendMessage(
      ctx.chatId,
      `${intro}Here's what I can do:\n\n` +
      '📸 <b>Post an offer</b> — send a photo with a line like <i>"20% off all shirts till Sunday"</i>. I write the offer, you tap Publish.\n' +
      '✅ <b>Check a customer\'s code</b> — just type the 6-character code.\n' +
      '📋 <b>My offers</b> — pause, resume or extend offers.\n' +
      '🔔 <b>Alerts</b> — new followers, reviews, approvals, offers about to end.\n' +
      '📊 <b>Daily summary</b> every evening at 8:30 PM.\n\n' +
      'Type /cancel anytime to stop what you\'re doing.',
      { replyKeyboard: MAIN_KEYBOARD },
    );
  }

  // ───────────────────────────── Linking ─────────────────────────────

  private async linkChat(msg: TgMessage, token: string) {
    const chatId = String(msg.chat.id);
    const rows = await this.dataSource.query(
      `UPDATE telegram_link_tokens SET used_at = now()
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
      RETURNING vendor_id, user_id`,
      [this.hash(token)],
    );
    const tok = rows[0]?.[0] ?? rows[0]; // pg returns [rows, count] for UPDATE ... RETURNING
    if (!tok?.vendor_id) {
      await this.api.sendMessage(chatId,
        '⌛ This link has expired or was already used.\nOpen your AdsLife vendor dashboard and tap <b>Connect Telegram</b> again.');
      return;
    }
    const vendor = (await this.dataSource.query(
      'SELECT id, user_id, business_name FROM vendors WHERE id = $1', [tok.vendor_id],
    ))[0];
    if (!vendor || vendor.user_id !== tok.user_id) {
      await this.api.sendMessage(chatId, 'This link is no longer valid. Please create a new one from your vendor dashboard.');
      return;
    }

    const from = msg.from ?? { id: msg.chat.id };
    const name = [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 150) || null;
    const previous: { chat_id: string }[] = await this.dataSource.query(
      'SELECT chat_id FROM telegram_links WHERE vendor_id = $1 AND chat_id <> $2', [vendor.id, chatId],
    );
    await this.dataSource.transaction(async (em) => {
      await em.query('DELETE FROM telegram_links WHERE vendor_id = $1 OR chat_id = $2', [vendor.id, chatId]);
      await em.getRepository(TelegramLink).insert({
        vendor_id: vendor.id,
        user_id: vendor.user_id,
        chat_id: chatId,
        tg_user_id: String(from.id),
        tg_username: from.username ?? null,
        tg_name: name,
      });
    });
    for (const p of previous) {
      await this.notifier.sendSafely(p.chat_id,
        `🔌 <b>${esc(vendor.business_name)}</b> is now connected to a different Telegram account, so this chat is disconnected.`);
    }

    const ctx = await this.context(chatId);
    if (ctx) await this.help(ctx, true);
  }

  // ───────────────────────────── Codes ─────────────────────────────

  private async checkCode(ctx: ShopContext, text: string) {
    await this.setState(ctx, null);
    const code = text.replace(/\s+/g, '');
    if (!CODE_RE.test(code)) {
      return this.reply(ctx, 'A customer code has 6 letters/numbers, like <b>AB12CD</b>. Tap ✅ Check code to try again.');
    }
    const res = await this.vendors.verifyRedemption(ctx.vendor.id, ctx.vendor.user_id, code);
    if (res.success) {
      return this.reply(ctx,
        `✅ <b>Valid code</b> — marked as used.\n👤 ${esc(res.data.customer)}\n🏷 ${esc(res.data.offer_title)}\n\nGive the customer their offer.`);
    }
    return this.reply(ctx, `❌ ${esc(res.error)}`);
  }

  // ───────────────────────────── Offer drafts ─────────────────────────────

  private async onPhoto(ctx: ShopContext, fileId: string, caption: string) {
    await this.api.typing(ctx.chatId, 'upload_photo');
    let buffer: Buffer;
    let imageUrl: string;
    try {
      buffer = await this.api.downloadFile(fileId);
      imageUrl = await this.writer.storePhoto(buffer);
    } catch (e: any) {
      this.logger.warn(`Photo save failed: ${e.message}`);
      return this.reply(ctx, 'Sorry, I couldn\'t save that photo. Please send it again.');
    }
    const b64 = buffer.length <= 4 * 1024 * 1024 ? buffer.toString('base64') : null;

    // A photo while a draft is open replaces that draft's image.
    const state = ctx.link.state;
    if (state?.mode === 'edit_draft') {
      const draft = await this.openDraft(ctx, state.draft_id);
      if (draft) {
        draft.image_url = imageUrl;
        await this.draftRepo.update({ id: draft.id }, { image_url: imageUrl });
        if (caption) return this.correctDraft(ctx, draft.id, caption, null);
        return this.continueDraft(ctx, draft);
      }
    }
    if (caption) return this.newDraft(ctx, caption, imageUrl, b64);

    await this.setState(ctx, { mode: 'await_offer_text', image_url: imageUrl });
    return this.reply(ctx,
      '📸 Got the photo! Now tell me the offer, for example:\n<i>20% off, ₹999 → ₹799, till Sunday</i>');
  }

  private async newDraft(ctx: ShopContext, text: string, imageUrl: string | null, imageB64: string | null) {
    const today = await this.draftRepo
      .createQueryBuilder('d')
      .where('d.vendor_id = :v AND d.created_at > now() - interval \'1 day\'', { v: ctx.vendor.id })
      .getCount();
    if (today >= MAX_DRAFTS_PER_DAY) {
      await this.setState(ctx, null);
      return this.reply(ctx, 'You\'ve made a lot of offer drafts today. Please try again tomorrow, or create the offer on the AdsLife website.');
    }

    await this.cancelOpenDrafts(ctx);
    await this.api.typing(ctx.chatId);
    if (!imageB64 && imageUrl) imageB64 = await this.fetchB64(imageUrl);
    const result = await this.writer.write({
      shopName: ctx.vendor.business_name,
      shopCategory: ctx.vendor.category,
      text,
      imageB64,
    });
    if (!result.isOffer || !result.data.title) {
      await this.setState(ctx, imageUrl ? { mode: 'await_offer_text', image_url: imageUrl } : null);
      return this.reply(ctx,
        'I didn\'t find an offer in that. Tell me what the deal is, for example:\n<i>Buy 2 sarees get 10% off, ₹2,500 each, till Pongal</i>\n\n' +
        'Or tap ❓ Help to see what I can do.');
    }
    const draft = await this.draftRepo.save(this.draftRepo.create({
      vendor_id: ctx.vendor.id,
      chat_id: ctx.chatId,
      source_text: text.slice(0, 4000),
      image_url: imageUrl,
      data: result.data,
      status: 'pending',
    }));
    return this.continueDraft(ctx, draft);
  }

  private async correctDraft(ctx: ShopContext, draftId: number, reply: string, asked: string | null) {
    const draft = await this.openDraft(ctx, draftId);
    if (!draft) {
      await this.setState(ctx, null);
      return this.newDraft(ctx, reply, null, null);
    }
    await this.api.typing(ctx.chatId);
    const result = await this.writer.write({
      shopName: ctx.vendor.business_name,
      shopCategory: ctx.vendor.category,
      text: draft.source_text,
      previous: draft.data,
      asked,
      reply,
    });
    draft.data = result.data;
    draft.source_text = `${draft.source_text}\n${reply}`.slice(0, 4000);
    await this.draftRepo.update({ id: draft.id }, { data: draft.data as any, source_text: draft.source_text });
    return this.continueDraft(ctx, draft);
  }

  /** Asks for whatever is still missing, else shows the preview. */
  private async continueDraft(ctx: ShopContext, draft: TelegramOfferDraft) {
    const missing = this.writer.missing(draft.data, draft.image_url);
    const cancel = [{ text: '❌ Cancel', callback_data: `cancel:${draft.id}` }];

    if (missing.includes('prices')) {
      const d = draft.data;
      const asked = d.discount_percent !== null && d.original_price === null && d.offer_price === null
        ? `What is the usual price before the ${d.discount_percent}% discount?`
        : 'What are the usual price and the offer price?';
      const example = d.discount_percent !== null && d.original_price === null && d.offer_price === null
        ? 'Send a number, e.g. <b>999</b>'
        : 'e.g. <b>999 → 799</b>';
      await this.setState(ctx, { mode: 'edit_draft', draft_id: draft.id, asked });
      return this.reply(ctx, `💰 <b>${esc(d.title)}</b>\n${esc(asked)} ${example}`, [cancel]);
    }
    if (missing.includes('image')) {
      await this.setState(ctx, { mode: 'edit_draft', draft_id: draft.id, asked: 'Send a photo of the product.' });
      return this.reply(ctx,
        `📸 <b>${esc(draft.data.title)}</b>\nOffers need a picture. Send a photo of the product — or I can create one for you.`,
        [[{ text: '🎨 Create image with AI', callback_data: `img:${draft.id}` }], cancel]);
    }

    await this.setState(ctx, { mode: 'edit_draft', draft_id: draft.id, asked: null });
    return this.showPreview(ctx, draft);
  }

  private async showPreview(ctx: ShopContext, draft: TelegramOfferDraft) {
    const d = draft.data;
    const cats = await this.writer.categories();
    const catName = cats.find((c) => c.slug === d.category)?.name ?? d.category;
    const lines = [
      '📝 <b>Offer preview</b>',
      '',
      `<b>${esc(d.title)}</b>`,
      d.description ? esc(d.description) : null,
      '',
      d.discount_percent
        ? `💰 <s>${rupees(d.original_price)}</s> → <b>${rupees(d.offer_price)}</b> (${d.discount_percent}% off)`
        : `💰 <b>${rupees(d.offer_price)}</b>`,
      `🏷 ${esc(catName)}`,
      `📅 Ends ${prettyDate(d.valid_until)}${d.valid_until_defaulted ? ' <i>(1 week — tell me if it should be different)</i>' : ''}`,
      d.coupon_code ? `🎟 Coupon: <code>${esc(d.coupon_code)}</code>` : null,
      d.written_by === 'simple' ? '\n⚠️ <i>AI is busy right now, so this is a simple draft — please check it.</i>' : null,
      '',
      'Tap <b>Publish</b> to make it live — or just type a change (e.g. <i>"make it 30%"</i>, <i>"ends Friday"</i>).',
    ].filter((l) => l !== null).join('\n');
    const buttons: InlineKeyboard = [
      [{ text: '✅ Publish', callback_data: `pub:${draft.id}` }],
      [{ text: '✏️ Change', callback_data: `edit:${draft.id}` }, { text: '❌ Cancel', callback_data: `cancel:${draft.id}` }],
    ];
    try {
      await this.api.sendPhoto(ctx.chatId, draft.image_url!, lines, { buttons });
    } catch {
      await this.reply(ctx, lines, buttons);
    }
  }

  private async publish(ctx: ShopContext, draftId: number, messageId?: number) {
    // Claim the draft atomically so a double tap can't create two offers.
    const claimed = await this.dataSource.query(
      `UPDATE telegram_offer_drafts SET status = 'publishing'
        WHERE id = $1 AND vendor_id = $2 AND status = 'pending' RETURNING id`,
      [draftId, ctx.vendor.id],
    );
    const ok = Array.isArray(claimed[0]) ? claimed[0].length : claimed.length;
    if (!ok) return this.reply(ctx, 'That offer was already published or cancelled.');
    const draft = (await this.draftRepo.findOne({ where: { id: draftId } }))!;
    const backToPending = () => this.draftRepo.update({ id: draftId }, { status: 'pending' });

    if (this.writer.missing(draft.data, draft.image_url).length) {
      await backToPending();
      return this.continueDraft(ctx, draft);
    }
    const today = todayIst();
    if (draft.data.valid_until < today) {
      await backToPending();
      await this.setState(ctx, { mode: 'edit_draft', draft_id: draft.id, asked: 'When should the offer end?' });
      return this.reply(ctx, '📅 The end date has already passed. When should the offer end? (e.g. <i>next Sunday</i>)');
    }

    const d = draft.data;
    try {
      const res: any = await this.offers.create(ctx.vendor.user_id, {
        title: d.title,
        description: d.description ?? d.title,
        category: d.category,
        image_url: draft.image_url!,
        discount_percent: d.discount_percent!,
        original_price: d.original_price!,
        offer_price: d.offer_price!,
        coupon_code: d.coupon_code ?? undefined,
        valid_from: today,
        valid_until: d.valid_until,
      });
      await this.draftRepo.update({ id: draftId }, { status: 'published', offer_id: res.id });
      await this.setState(ctx, null);
      if (messageId) await this.api.editButtons(ctx.chatId, messageId, []);
      if (res.held_for_review) {
        return this.reply(ctx, '🕵️ Thanks! Our team will take a quick look at this offer before it goes live.');
      }
      const url = this.webUrl(`/offer/${res.id}`);
      return this.reply(ctx,
        `🎉 <b>Your offer is live!</b>\n${esc(d.title)}\n\nCustomers who follow your shop have been notified.`,
        url ? [[{ text: 'View offer', url }, { text: '📤 Share', url: `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(d.title)}` }]] : undefined);
    } catch (e: any) {
      await backToPending();
      if (e instanceof ForbiddenException || e instanceof BadRequestException) {
        const url = this.webUrl('/vendor/select-plan');
        return this.reply(ctx,
          `⚠️ ${esc(e.message)}\n\nTap 📋 My offers to pause one, then tap <b>Publish</b> again.`,
          url && e instanceof ForbiddenException ? [[{ text: 'See plans', url }]] : undefined);
      }
      this.logger.error(`Publish draft ${draftId} failed: ${e?.stack ?? e}`);
      return this.reply(ctx, 'Sorry, I couldn\'t publish that. Please tap <b>Publish</b> again in a moment.');
    }
  }

  private async openDraft(ctx: ShopContext, draftId: number) {
    return this.draftRepo.findOne({ where: { id: draftId, vendor_id: ctx.vendor.id, status: 'pending' } });
  }

  private cancelOpenDrafts(ctx: ShopContext) {
    return this.draftRepo.update({ vendor_id: ctx.vendor.id, status: 'pending' }, { status: 'cancelled' });
  }

  private async fetchB64(url: string): Promise<string | null> {
    try {
      const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 15000, maxContentLength: 4 * 1024 * 1024 });
      return Buffer.from(res.data).toString('base64');
    } catch {
      return null;
    }
  }

  // ───────────────────────────── My offers ─────────────────────────────

  private async listOffers(ctx: ShopContext) {
    await this.setState(ctx, null);
    const [recent, total] = await this.dataSource.getRepository(Offer).findAndCount({
      where: { vendor_id: ctx.vendor.id },
      order: { created_at: 'DESC' },
      take: 40,
    });
    // Live first, then paused, then ended — newest first within each.
    const rank = (o: Offer) => (this.offerEnded(o) ? 2 : o.is_active ? 0 : 1);
    const offers = recent
      .map((o, i) => ({ o, i }))
      .sort((a, b) => rank(a.o) - rank(b.o) || a.i - b.i)
      .slice(0, MAX_OFFERS_LISTED)
      .map((x) => x.o);
    if (!offers.length) {
      return this.reply(ctx, 'You have no offers yet. Send a photo with the offer details to create one 📸');
    }
    for (const o of offers) {
      await this.api.sendMessage(ctx.chatId, this.offerCard(o), { buttons: this.offerButtons(o) });
    }
    if (total > offers.length) {
      const url = this.webUrl('/vendor/offers');
      await this.reply(ctx, `Showing ${offers.length} of ${total} offers.`, url ? [[{ text: 'See all on AdsLife', url }]] : undefined);
    }
  }

  private offerEnded(o: Offer) {
    const until = offerYmd(o.valid_until);
    return !!until && until < todayIst();
  }

  private offerCard(o: Offer, note?: string) {
    const until = offerYmd(o.valid_until);
    const status = !o.is_active ? '⏸ Paused' : this.offerEnded(o) ? '⌛ Ended' : '🟢 Live';
    const price = o.original_price && o.offer_price
      ? `${rupees(Number(o.original_price))} → ${rupees(Number(o.offer_price))}${o.discount_percent ? ` · ${Number(o.discount_percent)}% off` : ''}`
      : o.discount_percent ? `${Number(o.discount_percent)}% off` : null;
    return [
      `${status} · <b>${esc(o.title)}</b>`,
      price,
      `👁 ${plural(o.views ?? 0, 'view')} · 🎟 ${o.current_redemptions ?? 0} redeemed`,
      until ? `📅 ${this.offerEnded(o) ? 'Ended' : 'Ends'} ${prettyDate(until)}` : null,
      note ? `\n${note}` : null,
    ].filter(Boolean).join('\n');
  }

  private offerButtons(o: Offer): InlineKeyboard {
    if (!o.is_active) {
      return this.offerEnded(o)
        ? [[{ text: '▶️ Run 7 more days', callback_data: `revive:${o.id}` }]]
        : [[{ text: '▶️ Resume', callback_data: `resume:${o.id}` }]];
    }
    if (this.offerEnded(o)) return [[{ text: '▶️ Run 7 more days', callback_data: `revive:${o.id}` }]];
    return [[
      { text: '⏸ Pause', callback_data: `pause:${o.id}` },
      { text: '📅 +7 days', callback_data: `ext:${o.id}` },
    ]];
  }

  private async offerAction(ctx: ShopContext, action: string, offerId: number, messageId?: number): Promise<string | undefined> {
    const repo = this.dataSource.getRepository(Offer);
    const offer = await repo.findOne({ where: { id: offerId, vendor_id: ctx.vendor.id } });
    if (!offer) return 'Offer not found';
    const today = todayIst();
    const current = offerYmd(offer.valid_until);
    const base = current && current > today ? current : today;
    const dto: Record<string, any> =
      action === 'pause' ? { is_active: false }
      : action === 'resume' ? { is_active: true }
      : action === 'ext' ? { valid_until: addDays(base, 7) }
      : { is_active: true, valid_until: addDays(today, 7) }; // revive

    try {
      await this.offers.update(ctx.vendor.user_id, offerId, dto as any, 'vendor');
    } catch (e: any) {
      return e?.message ?? 'Could not update the offer';
    }
    const fresh = (await repo.findOne({ where: { id: offerId } }))!;
    const note = action === 'pause' ? 'Paused — customers can\'t see it now.'
      : action === 'resume' ? 'Resumed — it\'s visible again.'
      : `Now runs until ${prettyDate(offerYmd(fresh.valid_until))}.`;
    if (messageId) await this.api.editText(ctx.chatId, messageId, this.offerCard(fresh, `✔️ ${note}`), this.offerButtons(fresh));
    return undefined;
  }

  // ───────────────────────────── Today / summary ─────────────────────────────

  async stats(vendorId: number) {
    const rows = await this.dataSource.query(
      `WITH t AS (SELECT (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AS since)
       SELECT
         (SELECT count(*) FROM user_interactions ui JOIN offers o ON o.id = ui.offer_id
           WHERE o.vendor_id = $1 AND ui.action = 'view' AND ui.created_at >= t.since)::int AS views,
         (SELECT count(*) FROM user_interactions ui JOIN offers o ON o.id = ui.offer_id
           WHERE o.vendor_id = $1 AND ui.action = 'save' AND ui.created_at >= t.since)::int AS saves,
         (SELECT count(*) FROM vendor_followers f
           WHERE f.vendor_id = $1 AND f.created_at >= t.since)::int AS followers,
         (SELECT count(*) FROM redemption_codes rc JOIN offers o ON o.id = rc.offer_id
           WHERE o.vendor_id = $1 AND rc.status = 'verified' AND rc.verified_at >= t.since)::int AS redeemed,
         (SELECT count(*) FROM offers o
           WHERE o.vendor_id = $1 AND o.is_active = true AND (o.valid_until IS NULL OR o.valid_until >= now()))::int AS live_offers,
         (SELECT COALESCE(total_followers, 0) FROM vendors WHERE id = $1)::int AS total_followers
       FROM t`,
      [vendorId],
    );
    return rows[0] as { views: number; saves: number; followers: number; redeemed: number; live_offers: number; total_followers: number };
  }

  summaryText(shop: string, s: Awaited<ReturnType<TelegramBotService['stats']>>, title: string) {
    return [
      `📊 <b>${title}</b> — ${esc(shop)}`,
      '',
      `👁 ${plural(s.views, 'view')} · 🔖 ${plural(s.saves, 'save')}`,
      `👥 ${plural(s.followers, 'new follower')} (total ${s.total_followers})`,
      `🎟 ${plural(s.redeemed, 'code')} redeemed`,
      `🟢 ${plural(s.live_offers, 'live offer')}`,
      s.live_offers === 0 ? '\nYou have no live offers — send a photo to post one 📸' : null,
    ].filter((l) => l !== null).join('\n');
  }

  private async today(ctx: ShopContext) {
    await this.setState(ctx, null);
    const s = await this.stats(ctx.vendor.id);
    return this.reply(ctx, this.summaryText(ctx.vendor.business_name, s, 'Today so far'));
  }

  // ───────────────────────────── Settings ─────────────────────────────

  private settingsView(ctx: ShopContext): { html: string; buttons: InlineKeyboard } {
    const l = ctx.link;
    return {
      html: `⚙️ <b>Settings</b> — ${esc(ctx.vendor.business_name)}\n\n` +
        `🔔 Alerts (followers, reviews, approvals, offers ending): <b>${l.alerts_enabled ? 'ON' : 'OFF'}</b>\n` +
        `📊 Daily summary at 8:30 PM: <b>${l.daily_summary_enabled ? 'ON' : 'OFF'}</b>`,
      buttons: [
        [{ text: l.alerts_enabled ? '🔕 Turn alerts off' : '🔔 Turn alerts on', callback_data: 'set:alerts' }],
        [{ text: l.daily_summary_enabled ? 'Turn daily summary off' : 'Turn daily summary on', callback_data: 'set:summary' }],
        [{ text: '🔌 Disconnect this chat', callback_data: 'set:disc' }],
      ],
    };
  }

  private async settings(ctx: ShopContext) {
    await this.setState(ctx, null);
    const v = this.settingsView(ctx);
    return this.reply(ctx, v.html, v.buttons);
  }

  // ───────────────────────────── Buttons ─────────────────────────────

  private async onCallback(cb: TgCallback): Promise<void> {
    const chatId = cb.message ? String(cb.message.chat.id) : null;
    if (!chatId) return void this.api.answerCallback(cb.id);
    const ctx = await this.context(chatId);
    if (!ctx) {
      await this.api.answerCallback(cb.id, 'This chat is not connected to a shop.');
      return this.notLinked(chatId);
    }
    const [action, arg] = String(cb.data ?? '').split(':');
    const id = Number(arg);
    const messageId = cb.message?.message_id;

    try {
      switch (action) {
        case 'pub':
          await this.api.answerCallback(cb.id, 'Publishing…');
          await this.publish(ctx, id, messageId);
          return;
        case 'edit': {
          const draft = await this.openDraft(ctx, id);
          await this.api.answerCallback(cb.id);
          if (!draft) return void (await this.reply(ctx, 'That draft is closed. Send a photo to start a new offer.'));
          await this.setState(ctx, { mode: 'edit_draft', draft_id: id, asked: null });
          return void (await this.reply(ctx,
            '✏️ What should I change? For example:\n<i>make it 30% off</i> · <i>price 1200 → 900</i> · <i>ends on Friday</i> · <i>title: Pongal special</i>\n\nOr send a new photo.'));
        }
        case 'cancel': {
          await this.draftRepo.update({ id, vendor_id: ctx.vendor.id, status: 'pending' }, { status: 'cancelled' });
          if (ctx.link.state?.mode === 'edit_draft' && ctx.link.state.draft_id === id) await this.setState(ctx, null);
          await this.api.answerCallback(cb.id, 'Cancelled');
          if (messageId) await this.api.editButtons(chatId, messageId, []);
          return void (await this.reply(ctx, 'Cancelled. Send a photo anytime to post a new offer.'));
        }
        case 'img':
          await this.createImage(ctx, cb.id, id);
          return;
        case 'pause': case 'resume': case 'ext': case 'revive': {
          const err = await this.offerAction(ctx, action, id, messageId);
          await this.api.answerCallback(cb.id, err ? err.slice(0, 190) : 'Done');
          return;
        }
        case 'end':
          await this.api.answerCallback(cb.id, 'Okay, it will end as planned.');
          if (messageId) await this.api.editButtons(chatId, messageId, []);
          return;
        case 'set':
          await this.settingsAction(ctx, cb.id, arg, messageId);
          return;
        default:
          await this.api.answerCallback(cb.id);
      }
    } catch (e: any) {
      this.logger.error(`Telegram callback ${cb.data}: ${e?.stack ?? e}`);
      await this.api.answerCallback(cb.id, 'Something went wrong, please try again.');
    }
  }

  private async createImage(ctx: ShopContext, callbackId: string, draftId: number) {
    const draft = await this.openDraft(ctx, draftId);
    if (!draft) {
      await this.api.answerCallback(callbackId, 'That draft is closed.');
      return;
    }
    await this.api.answerCallback(callbackId, 'Creating an image… this takes up to a minute.');
    await this.api.typing(ctx.chatId, 'upload_photo');
    try {
      const url = await this.writer.generateImage(draft.data.title, draft.data.image_prompt ?? null);
      draft.image_url = url;
      await this.draftRepo.update({ id: draft.id }, { image_url: url });
      return this.continueDraft(ctx, draft);
    } catch (e: any) {
      this.logger.warn(`AI image failed: ${e.message}`);
      return this.reply(ctx, 'Sorry, I couldn\'t create an image right now. Please send a photo of the product instead 📸');
    }
  }

  private async settingsAction(ctx: ShopContext, callbackId: string, what: string, messageId?: number) {
    if (what === 'alerts' || what === 'summary') {
      const patch = what === 'alerts'
        ? { alerts_enabled: !ctx.link.alerts_enabled }
        : { daily_summary_enabled: !ctx.link.daily_summary_enabled };
      await this.linkRepo.update({ id: ctx.link.id }, patch);
      Object.assign(ctx.link, patch);
      await this.api.answerCallback(callbackId, 'Saved');
      if (messageId) {
        const v = this.settingsView(ctx);
        await this.api.editText(ctx.chatId, messageId, v.html, v.buttons);
      }
      return;
    }
    if (what === 'disc') {
      await this.api.answerCallback(callbackId);
      if (messageId) {
        await this.api.editText(ctx.chatId, messageId,
          `Disconnect this chat from <b>${esc(ctx.vendor.business_name)}</b>? You'll stop getting alerts here.`,
          [[{ text: 'Yes, disconnect', callback_data: 'set:disc_yes' }, { text: 'Keep connected', callback_data: 'set:back' }]]);
      }
      return;
    }
    if (what === 'disc_yes') {
      await this.linkRepo.delete({ id: ctx.link.id });
      await this.api.answerCallback(callbackId, 'Disconnected');
      if (messageId) await this.api.editButtons(ctx.chatId, messageId, []);
      await this.api.sendMessage(ctx.chatId,
        `🔌 Disconnected from <b>${esc(ctx.vendor.business_name)}</b>. You can connect again anytime from your AdsLife vendor dashboard.`,
        { removeKeyboard: true });
      return;
    }
    if (what === 'back') {
      await this.api.answerCallback(callbackId);
      if (messageId) {
        const v = this.settingsView(ctx);
        await this.api.editText(ctx.chatId, messageId, v.html, v.buttons);
      }
      return;
    }
    await this.api.answerCallback(callbackId);
  }

  // ───────────────────────────── Helpers ─────────────────────────────

  /** Absolute https link into the web app (Telegram refuses http/localhost buttons). */
  webUrl(route: string): string | null {
    const base = this.api.webBase;
    return base ? `${base}${route}` : null;
  }
}
