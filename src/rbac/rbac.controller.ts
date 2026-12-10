import {
  Controller, Get, Post, Put, Delete, Body, Param, UseGuards, ParseIntPipe, ConflictException, NotFoundException, BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import * as bcrypt from 'bcrypt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermission } from '../common/decorators/require-permission.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { User, UserRole } from '../entities/user.entity';
import { RbacRole } from '../entities/rbac-role.entity';
import { RbacPermission } from '../entities/rbac-permission.entity';
import { PermissionsService } from './permissions.service';
import { MonitoringService } from '../monitoring/monitoring.service';

@ApiTags('rbac')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
@Controller('admin')
export class RbacController {
  constructor(
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    @InjectRepository(RbacRole) private readonly roleRepo: Repository<RbacRole>,
    @InjectRepository(RbacPermission) private readonly permissionRepo: Repository<RbacPermission>,
    private readonly permissionsService: PermissionsService,
    private readonly monitoring: MonitoringService,
    private readonly dataSource: DataSource,
  ) {}

  // ---- Effective permissions (frontend boot) ----

  @Get('my-permissions')
  async myPermissions(@CurrentUser() user: any) {
    const data = await this.permissionsService.getEffectivePermissions(user.user_id);
    return { success: true, data };
  }

  // ---- Permission catalog ----

  @Get('permissions/catalog')
  async catalog() {
    const data = await this.permissionsService.getCatalog();
    return { success: true, data };
  }

  // ---- Roles ----

  @Get('roles')
  async listRoles() {
    const roles = await this.roleRepo.find({ order: { name: 'ASC' } });
    const counts = await this.dataSource.createQueryBuilder()
      .select(['er.role_id AS role_id', 'COUNT(*) AS employee_count'])
      .from('rbac_employee_roles', 'er')
      .groupBy('er.role_id')
      .getRawMany();
    const countByRole = new Map(counts.map((c) => [Number(c.role_id), Number(c.employee_count)]));
    const data = roles.map((r) => ({ ...r, employee_count: countByRole.get(r.id) ?? 0 }));
    return { success: true, data };
  }

  @Post('roles')
  @RequirePermission('roles_permissions', 'add')
  async createRole(@CurrentUser() admin: any, @Body() body: { name: string; description?: string }) {
    if (!body.name?.trim()) throw new BadRequestException('Role name is required');
    const existing = await this.roleRepo.findOne({ where: { name: body.name.trim() } });
    if (existing) throw new ConflictException('A role with this name already exists');
    const role = await this.roleRepo.save({
      name: body.name.trim(), description: body.description?.trim() || null, created_by: admin.user_id,
    });
    setImmediate(() => this.monitoring.logActivity({
      userId: admin.user_id, role: 'admin', action: 'rbac_role_create',
      entityType: 'rbac_role', entityId: role.id, description: `Created role "${role.name}"`,
    }).catch(() => {}));
    return { success: true, data: role, message: 'Role created' };
  }

  @Put('roles/:id')
  @RequirePermission('roles_permissions', 'edit')
  async updateRole(
    @CurrentUser() admin: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { name?: string; description?: string },
  ) {
    const role = await this.roleRepo.findOne({ where: { id } });
    if (!role) throw new NotFoundException('Role not found');
    if (body.name?.trim()) role.name = body.name.trim();
    if (body.description !== undefined) role.description = body.description?.trim() || null;
    await this.roleRepo.save(role);
    setImmediate(() => this.monitoring.logActivity({
      userId: admin.user_id, role: 'admin', action: 'rbac_role_update',
      entityType: 'rbac_role', entityId: role.id, description: `Updated role "${role.name}"`,
    }).catch(() => {}));
    return { success: true, data: role, message: 'Role updated' };
  }

  @Delete('roles/:id')
  @RequirePermission('roles_permissions', 'delete')
  async deleteRole(@CurrentUser() admin: any, @Param('id', ParseIntPipe) id: number) {
    const role = await this.roleRepo.findOne({ where: { id } });
    if (!role) throw new NotFoundException('Role not found');
    await this.roleRepo.delete(id);
    setImmediate(() => this.monitoring.logActivity({
      userId: admin.user_id, role: 'admin', action: 'rbac_role_delete',
      entityType: 'rbac_role', entityId: id, description: `Deleted role "${role.name}"`,
    }).catch(() => {}));
    return { success: true, message: 'Role deleted' };
  }

  // ---- Role <-> Permission matrix ----

  @Get('roles/:id/permissions')
  async rolePermissions(@Param('id', ParseIntPipe) id: number) {
    const rows = await this.dataSource.createQueryBuilder()
      .select('rp.permission_id', 'permission_id')
      .from('rbac_role_permissions', 'rp')
      .where('rp.role_id = :id', { id })
      .getRawMany();
    return { success: true, data: rows.map((r) => Number(r.permission_id)) };
  }

  @Put('roles/:id/permissions')
  @RequirePermission('roles_permissions', 'assign')
  async setRolePermission(
    @CurrentUser() admin: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { permission_id: number; granted: boolean },
  ) {
    const role = await this.roleRepo.findOne({ where: { id } });
    if (!role) throw new NotFoundException('Role not found');
    const permission = await this.permissionRepo.findOne({ where: { id: body.permission_id } });
    if (!permission) throw new NotFoundException('Permission not found');

    if (body.granted) {
      await this.dataSource.query(
        `INSERT INTO rbac_role_permissions (role_id, permission_id) VALUES ($1, $2)
         ON CONFLICT (role_id, permission_id) DO NOTHING`,
        [id, body.permission_id],
      );
    } else {
      await this.dataSource.query(
        `DELETE FROM rbac_role_permissions WHERE role_id = $1 AND permission_id = $2`,
        [id, body.permission_id],
      );
    }

    setImmediate(() => this.monitoring.logActivity({
      userId: admin.user_id, role: 'admin', action: 'rbac_permission_update',
      entityType: 'rbac_role', entityId: id,
      description: `${body.granted ? 'Granted' : 'Revoked'} ${permission.module_key}:${permission.action} on role "${role.name}"`,
    }).catch(() => {}));
    return { success: true, message: 'Permission updated' };
  }

  // ---- Employees ----

  @Get('employees')
  async listEmployees() {
    const employees = await this.userRepo.find({
      where: { role: UserRole.ADMIN },
      select: ['id', 'name', 'email', 'admin_role', 'is_active', 'created_at'],
      order: { name: 'ASC' },
    });
    const roleRows = await this.dataSource.createQueryBuilder()
      .select(['er.user_id AS user_id', 'r.id AS role_id', 'r.name AS role_name'])
      .from('rbac_employee_roles', 'er')
      .innerJoin('rbac_roles', 'r', 'r.id = er.role_id')
      .getRawMany();
    const rolesByUser = new Map<number, { id: number; name: string }[]>();
    for (const row of roleRows) {
      const uid = Number(row.user_id);
      if (!rolesByUser.has(uid)) rolesByUser.set(uid, []);
      rolesByUser.get(uid)!.push({ id: Number(row.role_id), name: row.role_name });
    }
    const data = employees.map((e) => ({ ...e, roles: rolesByUser.get(e.id) ?? [] }));
    return { success: true, data };
  }

  @Post('employees')
  @RequirePermission('employees', 'add')
  async createEmployee(
    @CurrentUser() admin: any,
    @Body() body: { name: string; email: string; password: string; role_ids?: number[] },
  ) {
    if (!body.name?.trim() || !body.email?.trim() || !body.password) {
      throw new BadRequestException('Name, email, and password are required');
    }
    const email = body.email.trim().toLowerCase();
    const existing = await this.userRepo.findOne({ where: { email } });
    if (existing) throw new ConflictException('A user with this email already exists');

    const password_hash = await bcrypt.hash(body.password, 10);
    const employee = await this.userRepo.save({
      name: body.name.trim(), email, password_hash, role: UserRole.ADMIN, is_active: true,
    });

    const roleIds = [...new Set(body.role_ids ?? [])];
    for (const roleId of roleIds) {
      await this.dataSource.query(
        `INSERT INTO rbac_employee_roles (user_id, role_id, assigned_by) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, role_id) DO NOTHING`,
        [employee.id, roleId, admin.user_id],
      );
    }

    setImmediate(() => this.monitoring.logActivity({
      userId: admin.user_id, role: 'admin', action: 'rbac_employee_create',
      entityType: 'user', entityId: employee.id, description: `Created employee "${employee.name}" (${employee.email})`,
    }).catch(() => {}));
    return { success: true, data: { id: employee.id, name: employee.name, email: employee.email }, message: 'Employee created' };
  }

  @Put('employees/:id/roles')
  @RequirePermission('employees', 'assign')
  async setEmployeeRoles(
    @CurrentUser() admin: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { role_ids: number[] },
  ) {
    const employee = await this.userRepo.findOne({ where: { id, role: UserRole.ADMIN } });
    if (!employee) throw new NotFoundException('Employee not found');

    await this.dataSource.query(`DELETE FROM rbac_employee_roles WHERE user_id = $1`, [id]);
    const roleIds = [...new Set(body.role_ids ?? [])];
    for (const roleId of roleIds) {
      await this.dataSource.query(
        `INSERT INTO rbac_employee_roles (user_id, role_id, assigned_by) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, role_id) DO NOTHING`,
        [id, roleId, admin.user_id],
      );
    }

    setImmediate(() => this.monitoring.logActivity({
      userId: admin.user_id, role: 'admin', action: 'rbac_employee_roles_update',
      entityType: 'user', entityId: id, description: `Updated roles for "${employee.name}"`,
      metadata: { role_ids: roleIds },
    }).catch(() => {}));
    return { success: true, message: 'Employee roles updated' };
  }
}
