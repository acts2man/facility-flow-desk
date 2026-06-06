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

    let body: any = {};
    try { body = await req.json(); } catch { /* keep {} */ }
    const { log_id } = body;
    if (!log_id) return Response.json({ error: "log_id required" }, { status: 400 });

    // Synthetic IDs are issued when the ImpersonationLog entity isn't
    // provisioned yet. There's nothing to update, so just acknowledge.
    if (typeof log_id === "string" && log_id.startsWith("synthetic-")) {
      return Response.json({ ok: true, synthetic: true });
    }

    const log = await service.entities.ImpersonationLog.get(log_id).catch((e: any) => {
      console.error("[stopImpersonation] log lookup failed:", e?.message || e);
      return null;
    });
    if (!log) return Response.json({ error: "Log not found" }, { status: 404 });

    if (log.impersonator_id !== user.id) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    if (!log.ended_at) {
      try {
        await service.entities.ImpersonationLog.update(log_id, {
          ended_at: new Date().toISOString(),
        });
      } catch (e: any) {
        console.error("[stopImpersonation] update failed:", e?.message || e);
        return Response.json({
          error: "Failed to close impersonation log",
          message: e?.message || String(e),
        }, { status: 500 });
      }
    }

    return Response.json({ ok: true });
  } catch (e: any) {
    console.error("[stopImpersonation] unhandled error:", e?.message || e, e?.stack);
    return Response.json({
      error: "Internal error",
      message: e?.message || String(e),
    }, { status: 500 });
  }
});
