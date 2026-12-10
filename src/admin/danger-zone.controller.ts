import { Controller, Get, Post, Body, UseGuards, ForbiddenException, BadRequestException } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { MonitoringService } from '../monitoring/monitoring.service';

const CONFIRM_PHRASE = 'TRUNCATE';

// Tables the app's own catalog/config lives in — surfaced to the frontend as
// a warning badge, not excluded from selection. A super admin can still
// choose to truncate these; the badge just makes the consequence visible
// before they do (empty category list, no plans to pick, etc.).
const CONFIG_TABLES = new Set([
  'categories', 'subscription_plans', 'banner_plans', 'site_settings',
  'notification_settings', 'notification_templates', 'rbac_permissions',
]);

// No @RequirePermission() here on purpose — this bypasses the granular RBAC
// system entirely. @Roles('super') is the only gate: even an employee
// granted every permission in the matrix must never reach this endpoint.
@ApiTags('danger-zone')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('super')
@Controller('admin/danger-zone')
export class DangerZoneController {
  constructor(
    private readonly dataSource: DataSource,
    private readonly monitoring: MonitoringService,
  ) {}

  @Get('tables')
  async listTables() {
    const rows = await this.dataSource.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    const data = await Promise.all(
      rows.map(async (r: { table_name: string }) => {
        const [{ count }] = await this.dataSource.query(
          `SELECT COUNT(*)::int AS count FROM "${r.table_name}"`,
        );
        return { table_name: r.table_name, row_count: count, is_config: CONFIG_TABLES.has(r.table_name) };
      }),
    );
    return { success: true, data };
  }

  @Post('truncate')
  async truncate(
    @CurrentUser() admin: any,
    @Body() body: { tables: string[]; confirm: string },
  ) {
    if (body.confirm !== CONFIRM_PHRASE) {
      throw new BadRequestException(`Type "${CONFIRM_PHRASE}" exactly to confirm`);
    }
    if (!Array.isArray(body.tables) || body.tables.length === 0) {
      throw new BadRequestException('Select at least one table');
    }

    // Validate every requested name against the real, live table list —
    // never interpolate client-supplied strings into SQL without this.
    const existing: { table_name: string }[] = await this.dataSource.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const validNames = new Set(existing.map((r) => r.table_name));
    const requested = [...new Set(body.tables)];
    const invalid = requested.filter((t) => !validNames.has(t));
    if (invalid.length > 0) {
      throw new ForbiddenException(`Unknown table(s): ${invalid.join(', ')}`);
    }

    const results: { table: string; deleted: number }[] = [];

    await this.dataSource.transaction(async (manager) => {
      for (const table of requested) {
        if (table === 'users') {
          // Never let a super admin truncate away their own login — always
          // preserve the calling account's row, delete every other user.
          const before = await manager.query(`SELECT COUNT(*)::int AS c FROM "users" WHERE id <> $1`, [admin.user_id]);
          await manager.query(`DELETE FROM "users" WHERE id <> $1`, [admin.user_id]);
          results.push({ table, deleted: before[0].c });
        } else {
          const before = await manager.query(`SELECT COUNT(*)::int AS c FROM "${table}"`);
          await manager.query(`TRUNCATE TABLE "${table}" CASCADE`);
          results.push({ table, deleted: before[0].c });
        }
      }
    });

    setImmediate(() => this.monitoring.logActivity({
      userId: admin.user_id, role: 'admin', action: 'danger_zone_truncate',
      entityType: 'database', entityId: 0,
      description: `Super admin truncated ${requested.length} table(s): ${requested.join(', ')}`,
      metadata: { tables: requested, results },
    }).catch(() => {}));

    return { success: true, data: results, message: `Truncated ${requested.length} table(s)` };
  }
}
