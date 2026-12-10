// The fixed catalog of admin modules and the permission actions each one
// supports. This is the single source of truth for both the DB seed
// (add_rbac_schema.sql inserts exactly these rows) and PermissionsService's
// runtime checks — a route can only be gated with an (module, action) pair
// that appears here.
export type PermissionAction =
  | 'view' | 'add' | 'edit' | 'delete' | 'export' | 'import' | 'approve' | 'assign';

export interface ModuleDef {
  key: string;
  label: string;
  actions: PermissionAction[];
}

export const MODULE_REGISTRY: ModuleDef[] = [
  { key: 'dashboard', label: 'Admin Panel', actions: ['view'] },
  { key: 'analytics', label: 'Analytics', actions: ['view', 'edit', 'export'] },
  { key: 'users', label: 'Users', actions: ['view', 'edit', 'delete', 'assign', 'export'] },
  { key: 'vendors', label: 'Vendors', actions: ['view', 'edit', 'export'] },
  { key: 'vendor_requests', label: 'Vendor Requests', actions: ['view', 'approve'] },
  { key: 'offers', label: 'All Offers', actions: ['view', 'edit', 'delete', 'approve', 'export'] },
  { key: 'featured_offers', label: 'Featured Offers', actions: ['view', 'edit'] },
  { key: 'spotlight', label: 'Spotlight', actions: ['view', 'approve'] },
  { key: 'reviews', label: 'Reviews', actions: ['view', 'edit', 'delete'] },
  { key: 'group_deals', label: 'Group Deals', actions: ['view', 'delete'] },
  { key: 'categories', label: 'Categories', actions: ['view', 'add', 'edit', 'delete', 'import'] },
  { key: 'subscriptions', label: 'Subscriptions', actions: ['view', 'add', 'edit', 'delete'] },
  { key: 'payments', label: 'Payments', actions: ['view', 'edit', 'export'] },
  { key: 'site_settings', label: 'Site Settings', actions: ['view', 'edit'] },
  { key: 'notification_settings', label: 'Notification Settings', actions: ['view', 'edit'] },
  { key: 'notification_templates', label: 'Notification Templates', actions: ['view', 'add', 'edit', 'delete', 'approve'] },
  { key: 'leaderboard', label: 'Leaderboard', actions: ['view', 'edit'] },
  { key: 'fraud', label: 'Fraud Center', actions: ['view', 'edit'] },
  { key: 'feed_tuning', label: 'Feed Tuning', actions: ['view', 'edit'] },
  { key: 'security_logs', label: 'Security & Logs', actions: ['view', 'edit', 'export'] },
  { key: 'support_tickets', label: 'Support Tickets', actions: ['view', 'edit', 'delete'] },
  { key: 'banner_ads', label: 'Banner Ads', actions: ['view', 'add', 'edit', 'delete', 'approve'] },
  { key: 'employees', label: 'Employees', actions: ['view', 'add', 'edit', 'delete', 'assign'] },
  { key: 'roles_permissions', label: 'Roles & Permissions', actions: ['view', 'add', 'edit', 'delete', 'assign'] },
];
