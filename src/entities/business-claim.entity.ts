import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

/** A user's request to take ownership of an unclaimed shop listing. */
@Entity('business_claims')
export class BusinessClaim {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  vendor_id: number;

  @Column({ type: 'int' })
  user_id: number;

  @Column({ type: 'varchar', length: 150 })
  contact_name: string;

  @Column({ type: 'varchar', length: 20 })
  phone: string;

  /** owner | manager | staff */
  @Column({ type: 'varchar', length: 60 })
  role: string;

  @Column({ type: 'text', nullable: true })
  message: string | null;

  /** pending | approved | rejected */
  @Column({ type: 'varchar', length: 20, default: 'pending' })
  status: string;

  @Column({ type: 'text', nullable: true })
  review_note: string | null;

  @Column({ type: 'int', nullable: true })
  reviewed_by: number | null;

  @Column({ type: 'timestamp', nullable: true })
  reviewed_at: Date | null;

  @CreateDateColumn()
  created_at: Date;
}
