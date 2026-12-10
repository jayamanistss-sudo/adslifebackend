import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { REQUIRE_PERMISSION_KEY, RequiredPermission } from '../decorators/require-permission.decorator';
import { IS_PUBLIC_KEY } from './jwt-auth.guard';
import { PermissionsService } from '../../rbac/permissions.service';

// Registered globally (see app.module.ts), same shape as RolesGuard: a
// no-op on any route without @RequirePermission() metadata, so retrofitting
// it onto existing routes is additive and zero-risk for everything else.
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private readonly permissionsService: PermissionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const required = this.reflector.getAllAndOverride<RequiredPermission>(REQUIRE_PERMISSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;

    const { user } = context.switchToHttp().getRequest();
    if (!user) throw new ForbiddenException('Insufficient permissions');

    // Only role='admin' users go through the fine-grained check — vendor/
    // user-facing routes are never decorated with @RequirePermission, but
    // this is a safety net for any dual @Roles('vendor', 'admin') route.
    if (user.role !== 'admin') return true;
    // jwt.strategy.ts already fetched admin_role fresh from the DB for this
    // request — reuse it instead of a second query for the common case.
    if (user.admin_role === 'super') return true;

    const allowed = await this.permissionsService.hasPermission(user.user_id, required.module, required.action);
    if (!allowed) {
      throw new ForbiddenException(`Missing permission: ${required.module}:${required.action}`);
    }
    return true;
  }
}
