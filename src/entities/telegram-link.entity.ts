import { Entity, PrimaryGeneratedColumn, Column } from 'typeorm';

/** What the bot is waiting for next in this chat. */
export type TelegramChatState =
  | { mode: 'await_code' }
  | { mode: 'await_offer' }
  /** Got a photo without words; waiting for the offer details. */
  | { mode: 'await_offer_text'; image_url: string }
  /** A draft is open: the next message answers `asked` or changes the draft. */
  | { mode: 'edit_draft'; draft_id: number; asked?: string | null };

/** A shop owner's Telegram private chat, connected to their shop. */
@Entity('telegram_links')
export class TelegramLink {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int', unique: true })
  vendor_id: number;

  /** The AdsLife user who connected it (the shop owner at that time). */
  @Column({ type: 'int' })
  user_id: number;

  // bigint comes back from pg as a string; Telegram chat ids can exceed 2^31.
  @Column({ type: 'bigint', unique: true })
  chat_id: string;

  @Column({ type: 'bigint' })
  tg_user_id: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  tg_username: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  tg_name: string | null;

  @Column({ type: 'boolean', default: true })
  alerts_enabled: boolean;

  @Column({ type: 'boolean', default: true })
  daily_summary_enabled: boolean;

  @Column({ type: 'jsonb', nullable: true })
  state: TelegramChatState | null;

  @Column({ type: 'timestamp', default: () => 'now()' })
  linked_at: Date;

  @Column({ type: 'timestamp', nullable: true })
  last_seen_at: Date | null;
}
