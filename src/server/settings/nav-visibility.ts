import type { SettingsNavVisibility } from '@/components/settings/settings-nav';
import type { Ctx } from '@/db/repo';
import { can } from '@/server/auth/rbac';

/** Maps the caller's effective capabilities into visible `/settings/*` tabs (no 404 dead links). */
export function settingsNavVisibility(ctx: Ctx): SettingsNavVisibility {
  const canFunds = can(ctx, 'fund.manage');
  const canUsers = can(ctx, 'user.manage');
  const isAdmin = ctx.role === 'inst_admin';
  return {
    masterData: canFunds,
    users: canUsers,
    permissions: canUsers,
    controls: can(ctx, 'period.manage'),
    modules: canFunds,
    profile: isAdmin,
    audit: isAdmin,
  };
}
