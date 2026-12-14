import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

export interface TelegramOfferDraftData {
  title: string;
  description: string | null;
  category: string;
  discount_percent: number | null;
  original_price: number | null;
  offer_price: number | null;
  /** YYYY-MM-DD (India date) */
  valid_until: string;
  /** true when the owner didn't give an end date and we picked one */
  valid_until_defaulted: boolean;
  coupon_code: string | null;
  /** 'ai' or 'simple' (AI was unavailable) */
  written_by: 'ai' | 'simple';
  /** Product description for "Create image with AI". */
  image_prompt?: string | null;
}

/** An offer the bot drafted from the owner's message, awaiting Publish. */
@Entity('telegram_offer_drafts')
export class TelegramOfferDraft {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  vendor_id: number;

  @Column({ type: 'bigint' })
  chat_id: string;

  /** Everything the owner said for this offer, corrections appended. */
  @Column({ type: 'text' })
  source_text: string;

  @Column({ type: 'text', nullable: true })
  image_url: string | null;

  @Column({ type: 'jsonb' })
  data: TelegramOfferDraftData;

  /** pending | publishing | published | cancelled | failed */
  @Column({ type: 'varchar', length: 20, default: 'pending' })
  status: string;

  @Column({ type: 'int', nullable: true })
  offer_id: number | null;

  @CreateDateColumn()
  created_at: Date;
}
