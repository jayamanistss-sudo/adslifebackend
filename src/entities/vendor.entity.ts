import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum VendorStatus {
  PENDING_REVIEW = 'pending_review',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  SUSPENDED = 'suspended',
  // Set automatically when the fraud scorer's auto-reject threshold fires on
  // approval — previously that score just sat in fraud_flags unused and the
  // vendor went live regardless. All feed queries already gate on
  // status='approved', so this alone hides the vendor with no other changes.
  FRAUD_REVIEW = 'fraud_review',
}

@Entity('vendors')
export class Vendor {
  @PrimaryGeneratedColumn()
  id: number;

  // NULL for an unclaimed listing (created by an admin from public info,
  // see is_claimed). Every owner-facing path looks vendors up BY user_id, so
  // a NULL owner can never be matched by a logged-in user; code that goes
  // the other way (vendor -> owner) must null-check before notifying.
  @Column({ type: 'int', unique: true, nullable: true })
  user_id: number | null;

  @Column({ type: 'varchar', length: 200 })
  business_name: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  category: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  city: string | null;

  @Column({ type: 'text', nullable: true })
  address: string | null;

  @Column({ type: 'decimal', precision: 10, scale: 8, nullable: true })
  lat: number | null;

  @Column({ type: 'decimal', precision: 11, scale: 8, nullable: true })
  lng: number | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  phone: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  website: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  gst_number: string | null;

  // Keyed mon..sun; each day is {open: "HH:mm", close: "HH:mm", closed: bool}.
  @Column({ type: 'simple-json', nullable: true })
  hours: Record<string, { open: string; close: string; closed: boolean }> | null;

  // Opt-in: when true, other vendors can add this vendor's offers into their
  // own group deals as a bundle partner. Default false — a vendor's
  // offer/branding never appears in someone else's bundle without consent.
  @Column({ type: 'boolean', default: false })
  allow_bundle_partner: boolean;

  @Column({ type: 'text', nullable: true })
  logo_url: string | null;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'enum', enum: VendorStatus, default: VendorStatus.PENDING_REVIEW })
  status: VendorStatus;

  @Column({ type: 'text', nullable: true })
  review_note: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true, default: 'starter' })
  subscription_plan: string | null;

  @Column({ type: 'timestamp', nullable: true })
  plan_expires_at: Date | null;

  @Column({ type: 'int', default: 0 })
  total_followers: number;

  // false = an AdsLife-created listing the business hasn't claimed yet. The
  // UI labels it as such and offers a "Claim this business" flow.
  @Column({ type: 'boolean', default: true })
  is_claimed: boolean;

  // Include in the daily offer-discovery crawl of this vendor's website.
  @Column({ type: 'boolean', default: false })
  discovery_enabled: boolean;

  @Column({ type: 'timestamp', nullable: true })
  discovery_last_run_at: Date | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  discovery_last_status: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
