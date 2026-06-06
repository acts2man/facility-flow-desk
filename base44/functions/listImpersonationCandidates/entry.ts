import { createClient, createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

const APP_ID = "69c4c32065e536b51efb03db";

function getServiceClient(userClient: any) {
  const apiKey = Deno.env.get("BASE44_API_KEY");
  if (apiKey) {
    return createClient({
      appId: APP_ID,
      headers: { "api_key": apiKey },
    });
  }
  return userClient.asServiceRole;
}

async function getFunctionalRole(client: any, email: string): Promise<string | null> {
  try {
    const a = await client.entities.FunctionalAssignment.filter({ user_email: email });
    return a?.[0]?.assigned_role || null;
  } catch { return null; }
}

// Canonical role string is "executive_director" (snake_case) — never
// "executive" or "Executive Director". Keep this predicate aligned across
// AuthContext.jsx, ViewAsPicker.jsx, and the four impersonation functions.
function canImpersonate(functionalRole: string | null, platformRole: string | null): boolean {
  if (functionalRole === "executive_director" || functionalRole === "app_manager") return true;
  if (platformRole === "admin") return true;
  return false;
}

/**
 * Returns the list of users the caller may "view as", joined with each
 * user's functional role for display. Gated to the same predicate as
 * startImpersonation so non-privileged users get a 403 instead of being
 * able to enumerate the user table.
 */
Deno.serve(async (req) => {
  try {
    const userClient = createClientFromRequest(req);
    const user = await userClient.auth.me().catch(() => null);
    if (!user) return Response.json({ error: "Forbidden" }, { status: 403 });

    const service = getServiceClient(userClient);
    const functionalRole = await getFunctionalRole(service, user.email);
    if (!canImpersonate(functionalRole, user.role)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    const [users, assignments] = await Promise.all([
      service.entities.User.list().catch((e: any) => {
        console.error("[listImpersonationCandidates] User.list failed:", e?.message || e);
        return [];
      }),
      service.entities.FunctionalAssignment.list().catch((e: any) => {
        console.error("[listImpersonationCandidates] FunctionalAssignment.list failed:", e?.message || e);
        return [];
      }),
    ]);

    const roleByEmail = new Map<string, string>();
    for (const a of (assignments as any[])) {
      if (a?.user_email && a?.assigned_role) roleByEmail.set(a.user_email, a.assigned_role);
    }

    const candidates = (users as any[])
      .filter((u: any) => u && u.id !== user.id)
      .map((u: any) => ({
        id: u.id,
        email: u.email || null,
        first_name: u.first_name || null,
        last_name: u.last_name || null,
        full_name: [u.first_name, u.last_name].filter(Boolean).join(" ") || u.full_name || null,
        profile_picture_url: u.profile_picture_url || null,
        role: u.role || null,
        department: u.department || null,
        departments: Array.isArray(u.departments) ? u.departments : [],
        functional_role: u.email ? (roleByEmail.get(u.email) || null) : null,
        is_active: u.is_active === true,
      }));

    return Response.json({ users: candidates });
  } catch (e: any) {
    console.error("[listImpersonationCandidates] unhandled error:", e?.message || e, e?.stack);
    return Response.json({
      error: "Internal error",
      message: e?.message || String(e),
    }, { status: 500 });
  }
});
