import { createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

// ── canAccessSSN — keep byte-for-byte in sync with src/lib/permissions.js ────
async function getFunctionalRole(base44: any, email: string): Promise<string | null> {
  try {
    const a = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_email: email });
    return a?.[0]?.assigned_role || null;
  } catch { return null; }
}
function canAccessSSN(functionalRole: string | null, platformRole: string | null): boolean {
  if (functionalRole === "executive_director" ||
      functionalRole === "office_manager" ||
      functionalRole === "accounting_manager" ||
      functionalRole === "resident_services_coordinator" ||
      functionalRole === "app_manager" ||
      functionalRole === "it_department") return true;
  if (!functionalRole && platformRole === "admin") return true;
  return false;
}

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me().catch(() => null);
  if (!user) return Response.json({ error: "Forbidden" }, { status: 403 });

  const functionalRole = await getFunctionalRole(base44, user.email);
  if (!canAccessSSN(functionalRole, user.role)) {
    return Response.json({ can_access: false, has_pin: false, locked: false });
  }

  const dbUser = await base44.asServiceRole.entities.User.get(user.id);
  const now = new Date();
  const locked = !!(dbUser.ssn_pin_locked_until && new Date(dbUser.ssn_pin_locked_until) > now);

  return Response.json({
    can_access: true,
    has_pin: !!dbUser.ssn_pin_hash,
    locked,
    locked_until: locked ? dbUser.ssn_pin_locked_until : null,
    failed_attempts: dbUser.ssn_pin_failed_attempts || 0,
  });
});