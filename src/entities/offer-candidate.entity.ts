import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

/** An offer the discovery crawler found on a vendor's website, awaiting admin review. */
@Entity('offer_candidates')
export class OfferCandidate {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  vendor_id: number;

  @Column({ type: 'varchar', length: 300 })
  title: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'decimal', precision: 5, scale: 2, nullable: true })
  discount_percent: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
  original_price: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
  offer_price: number | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  coupon_code: string | null;

  @Column({ type: 'timestamp', nullable: true })
  valid_until: Date | null;

  @Column({ type: 'text' })
  source_url: string;

  /** The page text the offer was extracted from, for the reviewer. */
  @Column({ type: 'text', nullable: true })
  excerpt: string | null;

  /** 'gemini' or 'heuristic' (keyword fallback when the LLM is unavailable). */
  @Column({ type: 'varchar', length: 20, default: 'gemini' })
  extracted_by: string;

  /** sha256 of the normalised title+source — dedupes repeat finds across days. */
  @Column({ type: 'varchar', length: 64 })
  content_hash: string;

  /** pending | approved | rejected */
  @Column({ type: 'varchar', length: 20, default: 'pending' })
  status: string;

  @Column({ type: 'int', nullable: true })
  offer_id: number | null;

  @Column({ type: 'int', nullable: true })
  reviewed_by: number | null;

  @Column({ type: 'timestamp', nullable: true })
  reviewed_at: Date | null;

  @CreateDateColumn()
  created_at: Date;
}
