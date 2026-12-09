export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'auth.refresh_reuse_detected',
  'auth.mfa_enrolled',
  'auth.mfa_disabled',
  'user.created',
  'user.updated',
  'user.disabled',
  'user.roles_changed',
  'session.revoked',
  'company.updated',
  'settings.updated',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
