import { SetMetadata } from '@nestjs/common';

export const REQUIRE_PERMISSION_KEY = 'require_permission';

export interface RequiredPermission {
  module: string;
  action: string;
}

// Stacks underneath @Roles('admin') rather than replacing it — role gates
// the account type, this gates the specific action. A Super Admin
// (admin_role === 'super') always bypasses this check (see PermissionsService).
export const RequirePermission = (module: string, action: string) =>
  SetMetadata(REQUIRE_PERMISSION_KEY, { module, action } as RequiredPermission);
