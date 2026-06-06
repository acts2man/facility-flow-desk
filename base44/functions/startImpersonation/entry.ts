import { createClient, createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

const APP_ID = "69c4c32065e536b51efb03db";

/**
 * Build a service-role-style client backed by the BASE44_API_KEY env var.
 * Falls back to `userClient.asServiceRole` if the env var is not configured,
 * which keeps the function working in environments that haven't migrated
 * yet (and matches the SSN family of functions that already use that path).
 */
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

function clientMeta(req: Request) {
  return {
    ip_address: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
                req.headers.get("x-real-ip") || null,
    user_agent: req.headers.get("user-agent") || null,
  };
}

/**
 * Drop null/undefined/empty-string values so Base44 entity validation
 * doesn't trip on optional `type: "string"` fields that don't accept null.
 */
function stripNulls<T extends Record<string, any>>(obj: T): Partial<T> {
  const out: any = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    if (typeof v === "string" && v.length === 0) continue;
    out[k] = v;
  }
  return out;
}

Deno.serve(async (req) => {
  try {
    const userClient = createClientFromRequest(req);
    const user = await userClient.auth.me().catch(() => null);
    if (!user) return Response.json({ error: "Forbidden" }, { status: 403 });

    const service = getServiceClient(userClient);
    const functionalRole = await getFunctionalRole(service, user.email);
    if (!canImpersonate(functionalRole, user.role)) {
      return Response.json({
        error: "Forbidden",
        message: "You do not have permission to impersonate users.",
      }, { status: 403 });
    }

    let body: any = {};
    try { body = await req.json(); } catch { /* keep {} */ }
    const { target_id } = body;
    if (!target_id) {
      return Response.json({ error: "target_id required" }, { status: 400 });
    }
    if (target_id === user.id) {
      return Response.json({ error: "Cannot impersonate yourself" }, { status: 400 });
    }

    const target = await service.entities.User.get(target_id).catch((e: any) => {
      console.error("[startImpersonation] target lookup failed:", e?.message || e);
      return null;
    });
    if (!target) {
      return Response.json({ error: "Target user not found" }, { status: 404 });
    }

    const meta = clientMeta(req);
    const impersonatorName =
      [user.first_name, user.last_name].filter(Boolean).join(" ") ||
      user.full_name || user.email || user.id;
    const targetName =
      [target.first_name, target.last_name].filter(Boolean).join(" ") ||
      target.full_name || target.email || target.id;

    const payload = stripNulls({
      impersonator_id: user.id,
      impersonator_name: impersonatorName,
      target_id,
      target_name: targetName,
      started_at: new Date().toISOString(),
      pages_viewed: [],
      ip_address: meta.ip_address,
      user_agent: meta.user_agent,
    });

    let log: any;
    try {
      log = await service.entities.ImpersonationLog.create(payload);
    } catch (e: any) {
      // The most common failure mode here is the entity not being
      // provisioned in Base44 yet. The JSONC schema lives in the repo, but
      // entities only become real after a Base44 dashboard publish (see
      // docs/IMPERSONATION_LOG_SETUP.md). Detect that case and degrade to
      // a synthetic log id so the View As feature remains usable — just
      // without persistent audit history until the operator publishes.
      const msg = String(e?.message || e || "");
      const isMissingEntity =
        /entity\s*schema/i.test(msg) ||
        /not\s*found.*impersonation/i.test(msg) ||
        /impersonation.*not\s*found/i.test(msg) ||
        e?.response?.status === 404;
      if (isMissingEntity) {
        console.warn("[startImpersonation] ImpersonationLog entity not provisioned — running without audit log:", msg);
        log = { id: `synthetic-${crypto.randomUUID()}`, _synthetic: true };
      } else {
        console.error("[startImpersonation] ImpersonationLog.create failed:", msg, "payload:", payload);
        return Response.json({
          error: "Failed to create impersonation log",
          message: msg,
        }, { status: 500 });
      }
    }

    return Response.json({
      log_id: log.id,
      synthetic: !!log._synthetic,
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
      },
    });
  } catch (e: any) {
    console.error("[startImpersonation] unhandled error:", e?.message || e, e?.stack);
    return Response.json({
      error: "Internal error",
      message: e?.message || String(e),
    }, { status: 500 });
  }
});
