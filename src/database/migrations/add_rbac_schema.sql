CREATE TABLE IF NOT EXISTS rbac_roles (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL UNIQUE,
  description TEXT,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  updated_at TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rbac_permissions (
  id SERIAL PRIMARY KEY,
  module_key VARCHAR(60) NOT NULL,
  module_label VARCHAR(100) NOT NULL,
  action VARCHAR(20) NOT NULL,
  UNIQUE(module_key, action)
);

CREATE TABLE IF NOT EXISTS rbac_role_permissions (
  id SERIAL PRIMARY KEY,
  role_id INT NOT NULL REFERENCES rbac_roles(id) ON DELETE CASCADE,
  permission_id INT NOT NULL REFERENCES rbac_permissions(id) ON DELETE CASCADE,
  UNIQUE(role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS rbac_employee_roles (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id INT NOT NULL REFERENCES rbac_roles(id) ON DELETE CASCADE,
  assigned_by INT REFERENCES users(id),
  assigned_at TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE(user_id, role_id)
);

-- Seed the fixed module x action catalog. Kept in sync by hand with
-- backend-nest/src/rbac/module-registry.ts (MODULE_REGISTRY) — that file is
-- the source of truth for what the backend/frontend expect to exist here.
INSERT INTO rbac_permissions (module_key, module_label, action) VALUES
  ('dashboard', 'Admin Panel', 'view'),
  ('analytics', 'Analytics', 'view'), ('analytics', 'Analytics', 'edit'), ('analytics', 'Analytics', 'export'),
  ('users', 'Users', 'view'), ('users', 'Users', 'edit'), ('users', 'Users', 'delete'), ('users', 'Users', 'assign'), ('users', 'Users', 'export'),
  ('vendors', 'Vendors', 'view'), ('vendors', 'Vendors', 'edit'), ('vendors', 'Vendors', 'export'),
  ('vendor_requests', 'Vendor Requests', 'view'), ('vendor_requests', 'Vendor Requests', 'approve'),
  ('offers', 'All Offers', 'view'), ('offers', 'All Offers', 'edit'), ('offers', 'All Offers', 'delete'), ('offers', 'All Offers', 'approve'), ('offers', 'All Offers', 'export'),
  ('featured_offers', 'Featured Offers', 'view'), ('featured_offers', 'Featured Offers', 'edit'),
  ('spotlight', 'Spotlight', 'view'), ('spotlight', 'Spotlight', 'approve'),
  ('reviews', 'Reviews', 'view'), ('reviews', 'Reviews', 'edit'), ('reviews', 'Reviews', 'delete'),
  ('group_deals', 'Group Deals', 'view'), ('group_deals', 'Group Deals', 'delete'),
  ('categories', 'Categories', 'view'), ('categories', 'Categories', 'add'), ('categories', 'Categories', 'edit'), ('categories', 'Categories', 'delete'), ('categories', 'Categories', 'import'),
  ('subscriptions', 'Subscriptions', 'view'), ('subscriptions', 'Subscriptions', 'add'), ('subscriptions', 'Subscriptions', 'edit'), ('subscriptions', 'Subscriptions', 'delete'),
  ('payments', 'Payments', 'view'), ('payments', 'Payments', 'edit'), ('payments', 'Payments', 'export'),
  ('site_settings', 'Site Settings', 'view'), ('site_settings', 'Site Settings', 'edit'),
  ('notification_settings', 'Notification Settings', 'view'), ('notification_settings', 'Notification Settings', 'edit'),
  ('notification_templates', 'Notification Templates', 'view'), ('notification_templates', 'Notification Templates', 'add'), ('notification_templates', 'Notification Templates', 'edit'), ('notification_templates', 'Notification Templates', 'delete'), ('notification_templates', 'Notification Templates', 'approve'),
  ('leaderboard', 'Leaderboard', 'view'), ('leaderboard', 'Leaderboard', 'edit'),
  ('fraud', 'Fraud Center', 'view'), ('fraud', 'Fraud Center', 'edit'),
  ('feed_tuning', 'Feed Tuning', 'view'), ('feed_tuning', 'Feed Tuning', 'edit'),
  ('security_logs', 'Security & Logs', 'view'), ('security_logs', 'Security & Logs', 'edit'), ('security_logs', 'Security & Logs', 'export'),
  ('support_tickets', 'Support Tickets', 'view'), ('support_tickets', 'Support Tickets', 'edit'), ('support_tickets', 'Support Tickets', 'delete'),
  ('banner_ads', 'Banner Ads', 'view'), ('banner_ads', 'Banner Ads', 'add'), ('banner_ads', 'Banner Ads', 'edit'), ('banner_ads', 'Banner Ads', 'delete'), ('banner_ads', 'Banner Ads', 'approve'),
  ('employees', 'Employees', 'view'), ('employees', 'Employees', 'add'), ('employees', 'Employees', 'edit'), ('employees', 'Employees', 'delete'), ('employees', 'Employees', 'assign'),
  ('roles_permissions', 'Roles & Permissions', 'view'), ('roles_permissions', 'Roles & Permissions', 'add'), ('roles_permissions', 'Roles & Permissions', 'edit'), ('roles_permissions', 'Roles & Permissions', 'delete'), ('roles_permissions', 'Roles & Permissions', 'assign')
ON CONFLICT (module_key, action) DO NOTHING;
