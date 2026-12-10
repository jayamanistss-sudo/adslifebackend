import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from 'typeorm';

@Entity('group_deal_offers')
export class GroupDealOffer {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  deal_id: number;

  @Column({ type: 'int' })
  offer_id: number;

  @Column({ type: 'int' })
  added_by_vendor_id: number;

  @CreateDateColumn()
  created_at: Date;
}
