import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('offers')
export class Offer {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  vendor_id: number;

  @Column({ type: 'varchar', length: 300 })
  title: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true, default: 'general' })
  category: string | null;

  // Real FK alongside the free-text slug above — deleting/renaming a
  // category used to silently orphan every offer referencing it (no way to
  // even find them). Both columns are kept in sync by create/update/rename/
  // delete rather than dropping the string column outright, to avoid
  // touching every existing query that still joins on the slug.
  @Column({ type: 'int', nullable: true })
  category_id: number | null;

  @Column({ type: 'text', nullable: true })
  image_url: string | null;

  @Column({ type: 'simple-json', nullable: true })
  images: string[] | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  coupon_code: string | null;

  @Column({ type: 'int', default: 0 })
  coins_required: number;

  @Column({ type: 'text', nullable: true })
  redeem_url: string | null;

  @Column({ type: 'decimal', precision: 5, scale: 2, nullable: true, default: 0 })
  discount_percent: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
  original_price: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
  offer_price: number | null;

  @Column({ type: 'int', nullable: true, default: 0 })
  max_redemptions: number | null;

  @Column({ type: 'int', nullable: true, default: 0 })
  current_redemptions: number | null;

  @Column({ type: 'int', nullable: true, default: 0 })
  views: number | null;

  @Column({ type: 'int', nullable: true, default: 0 })
  clicks: number | null;

  @Column({ type: 'int', nullable: true, default: 0 })
  saves: number | null;

  @Column({ type: 'int', nullable: true, default: 0 })
  shares: number | null;

  @Column({ type: 'boolean', default: true })
  is_active: boolean;

  @Column({ type: 'boolean', default: false })
  is_featured: boolean;

  // is_featured was a flat boolean with no scheduling window or ordering —
  // no dedicated curation tool existed, just a star icon buried in the
  // all-offers grid. Null start/end = featured indefinitely once flagged.
  @Column({ type: 'timestamp', nullable: true })
  featured_start_at: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  featured_until: Date | null;

  @Column({ type: 'int', nullable: true, default: 0 })
  featured_order: number | null;

  @Column({ type: 'timestamp', nullable: true })
  valid_from: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  valid_until: Date | null;

  // 'vendor' = posted by the business; 'web' = found on the business's own
  // website by offer discovery and approved by an admin. Web offers are
  // labelled "Found online" and can't generate redemption codes.
  @Column({ type: 'varchar', length: 20, default: 'vendor' })
  source: string;

  @Column({ type: 'text', nullable: true })
  source_url: string | null;

  @Column({ type: 'timestamp', nullable: true })
  source_checked_at: Date | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
