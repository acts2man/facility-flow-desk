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

async function getAssignment(client: any, email: string): Promise<{ role: string | null; additional: string[] }> {
  try {
    const a = await client.entities.FunctionalAssignment.filter({ user_email: email });
    const first = a?.[0];
    return {
      role: first?.assigned_role || null,
      additional: Array.isArray(first?.additional_roles) ? first.additional_roles : [],
    };
  } catch { return { role: null, additional: [] }; }
}

// Canonical role string is "executive_director" (snake_case) — never
// "executive" or "Executive Director". Keep this predicate aligned with
// the other impersonation functions.
function canImpersonate(functionalRole: string | null, platformRole: string | null): boolean {
  if (functionalRole === "executive_director" || functionalRole === "app_manager") return true;
  if (platformRole === "admin") return true;
  return false;
}

/**
 * Loads the data the frontend AuthContext needs to switch into a "view as"
 * session: the target User record, their functional role, and their facility
 * access scope. The frontend can't fetch these directly because Base44
 * row-level security restricts entity reads for platform "user" accounts —
 * Executive Directors are platform "user" with functional role
 * `executive_director`, so `User.filter` from the client returns nothing
 * for them and the impersonation hydration silently fails. This function
 * reads via the service-role client so ED impersonators get the same view
 * App Managers do.
 */
Deno.serve(async (req) => {
  try {
    const userClient = createClientFromRequest(req);
    const user = await userClient.auth.me().catch(() => null);
    if (!user) return Response.json({ error: "Forbidden" }, { status: 403 });

    const service = getServiceClient(userClient);
    const callerFunctionalRole = await getFunctionalRole(service, user.email);
    if (!canImpersonate(callerFunctionalRole, user.role)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    let body: any = {};
    try { body = await req.json(); } catch { /* keep {} */ }
    const { target_id } = body;
    if (!target_id) {
      return Response.json({ error: "target_id required" }, { status: 400 });
    }

    const target = await service.entities.User.get(target_id).catch((e: any) => {
      console.error("[getImpersonationContext] target lookup failed:", e?.message || e);
      return null;
    });
    if (!target) {
      return Response.json({ error: "Target user not found" }, { status: 404 });
    }

    const targetAssignment = target.email
      ? await getAssignment(service, target.email)
      : { role: null, additional: [] };

    let allowedFacilityIds: string[] = [];
    if (target.email) {
      try {
        const fa = await service.entities.UserFacilityAccess.filter({ user_email: target.email });
        allowedFacilityIds = (fa || []).map((a: any) => a.facility_id).filter(Boolean);
      } catch (e: any) {
        console.error("[getImpersonationContext] facility access lookup failed:", e?.message || e);
      }
    }

    const targetName =
      [target.first_name, target.last_name].filter(Boolean).join(" ") ||
      target.full_name || target.email || target.id;

    return Response.json({
      target: {
        id: target.id,
        email: target.email || null,
        first_name: target.first_name || null,
        last_name: target.last_name || null,
        full_name: targetName,
        profile_picture_url: target.profile_picture_url || null,
        role: target.role || null,
        department: target.department || null,
        departments: Array.isArray(target.departments) ? target.departments : [],
        inbox_email: target.inbox_email || null,
        tab_access: Array.isArray(target.tab_access) ? target.tab_access : [],
      },
      functional_role: targetAssignment.role,
      additional_roles: targetAssignment.additional,
      allowed_facility_ids: allowedFacilityIds,
    });
  } catch (e: any) {
    console.error("[getImpersonationContext] unhandled error:", e?.message || e, e?.stack);
    return Response.json({
      error: "Internal error",
      message: e?.message || String(e),
    }, { status: 500 });
  }
});