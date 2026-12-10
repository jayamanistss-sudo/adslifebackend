import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
} from 'typeorm';

@Entity('rbac_permissions')
export class RbacPermission {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 60 })
  module_key: string;

  @Column({ type: 'varchar', length: 100 })
  module_label: string;

  @Column({ type: 'varchar', length: 20 })
  action: string;
}
