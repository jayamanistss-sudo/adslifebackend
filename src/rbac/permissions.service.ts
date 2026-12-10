import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { User } from '../entities/user.entity';
import { RbacPermission } from '../entities/rbac-permission.entity';

// Fetches every check fresh from the DB on each call — no in-memory or JWT
// caching — mirroring jwt.strategy.ts's existing admin_role lookup, so a
// permission change (or a role reassignment) takes effect on the employee's
// very next request instead of requiring them to log out and back in.
@Injectable()
export class PermissionsService {
  constructor(
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    @InjectRepository(RbacPermission) private readonly permissionRepo: Repository<RbacPermission>,
    private readonly dataSource: DataSource,
  ) {}

  async hasPermission(userId: number, moduleKey: string, action: string): Promise<boolean> {
    const user = await this.userRepo.findOne({ where: { id: userId }, select: ['id', 'role', 'admin_role'] });
    if (!user || user.role !== 'admin') return false;
    if (user.admin_role === 'super') return true;

    const row = await this.dataSource.createQueryBuilder()
      .select('1', 'ok')
      .from('rbac_employee_roles', 'er')
      .innerJoin('rbac_role_permissions', 'rp', 'rp.role_id = er.role_id')
      .innerJoin('rbac_permissions', 'p', 'p.id = rp.permission_id')
      .where('er.user_id = :userId', { userId })
      .andWhere('p.module_key = :moduleKey', { moduleKey })
      .andWhere('p.action = :action', { action })
      .limit(1)
      .getRawOne();
    return !!row;
  }

  async getEffectivePermissions(userId: number): Promise<{ isSuperAdmin: boolean; permissions: string[] }> {
    const user = await this.userRepo.findOne({ where: { id: userId }, select: ['id', 'role', 'admin_role'] });
    if (!user || user.role !== 'admin') return { isSuperAdmin: false, permissions: [] };
    if (user.admin_role === 'super') return { isSuperAdmin: true, permissions: [] };

    const rows = await this.dataSource.createQueryBuilder()
      .select(['p.module_key AS module_key', 'p.action AS action'])
      .from('rbac_employee_roles', 'er')
      .innerJoin('rbac_role_permissions', 'rp', 'rp.role_id = er.role_id')
      .innerJoin('rbac_permissions', 'p', 'p.id = rp.permission_id')
      .where('er.user_id = :userId', { userId })
      .getRawMany();
    const permissions = [...new Set(rows.map((r) => `${r.module_key}:${r.action}`))];
    return { isSuperAdmin: false, permissions };
  }

  async getCatalog(): Promise<RbacPermission[]> {
    return this.permissionRepo.find({ order: { id: 'ASC' } });
  }
}
