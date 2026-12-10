import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from 'typeorm';

@Entity('rbac_employee_roles')
export class RbacEmployeeRole {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  user_id: number;

  @Column({ type: 'int' })
  role_id: number;

  @Column({ type: 'int', nullable: true })
  assigned_by: number | null;

  @CreateDateColumn()
  assigned_at: Date;
}
