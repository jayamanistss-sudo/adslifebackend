import { Entity, PrimaryColumn, Column, CreateDateColumn } from 'typeorm';

/** One-time token behind the "Connect Telegram" link (only its hash is kept). */
@Entity('telegram_link_tokens')
export class TelegramLinkToken {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  token_hash: string;

  @Column({ type: 'int' })
  vendor_id: number;

  @Column({ type: 'int' })
  user_id: number;

  @Column({ type: 'timestamp' })
  expires_at: Date;

  @Column({ type: 'timestamp', nullable: true })
  used_at: Date | null;

  @CreateDateColumn()
  created_at: Date;
}
