import { Module, Global } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../entities/user.entity';
import { RbacRole } from '../entities/rbac-role.entity';
import { RbacPermission } from '../entities/rbac-permission.entity';
import { RbacRolePermission } from '../entities/rbac-role-permission.entity';
import { RbacEmployeeRole } from '../entities/rbac-employee-role.entity';
import { PermissionsService } from './permissions.service';
import { RbacController } from './rbac.controller';

// @Global() so PermissionGuard (registered as a global APP_GUARD in
// app.module.ts) can inject PermissionsService regardless of which feature
// module's controller the guard is currently evaluating — same reasoning as
// MonitoringModule being global for MonitoringService.
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([User, RbacRole, RbacPermission, RbacRolePermission, RbacEmployeeRole]),
  ],
  controllers: [RbacController],
  providers: [PermissionsService],
  exports: [PermissionsService],
})
export class RbacModule {}
