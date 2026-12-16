// Supabase Edge Function: send-mc-notification
// Twin of send-invoices' email engine — same Resend, same from-address, same sandbox switch.
// Sends a one-off notification with an attachment (used by the MC activation step).
//
// All decisions (who may call it, who it may email, what it may attach) live in ../_shared/mcNotification.ts, where they are
// tested without a network. This file only supplies the real Auth, database and fetch. Deployed by hand with verify_jwt ON
// (it is not declared in supabase/config.toml, so a merge never deploys it).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { handleMcNotification, type IdentifiedUser, type RoleInputs } from "../_shared/mcNotification.ts";

const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

Deno.serve((req) => {
  const admin = createClient(SUPA_URL, SVC, { auth: { persistSession: false } });
  return handleMcNotification(req, {
    env: {
      supabaseUrl: SUPA_URL,
      anonKey: ANON,
      serviceKey: SVC,
      cronToken: Deno.env.get("CRON_TOKEN") ?? "",
      resendKey: Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND"),
    },

    // Same lookup crm-send-messages uses: Auth must accept the token, the profile must be active; the ban date comes from the
    // login itself (no Auth admin call: only set-user-lock may use that API).
    lookupUser: async (jwt: string): Promise<IdentifiedUser | null> => {
      const userDb = createClient(SUPA_URL, ANON, {
        global: { headers: { Authorization: `Bearer ${jwt}` } },
        auth: { persistSession: false },
      });
      const { data: u } = await userDb.auth.getUser(jwt);
      if (!u?.user) return null;
      const { data: prof } = await admin.from("user_profile").select("is_active").eq("id", u.user.id).maybeSingle();
      return {
        id: u.user.id,
        active: prof?.is_active === true,
        bannedUntil: (u.user as { banned_until?: string | null }).banned_until ?? null,
      };
    },

    // The same reads the browser's AuthContext makes before it decides what a login may open: the profile, then the
    // assignment keyed by the profile's email (exact match, like FunctionalAssignment.filter({ user_email })).
    loadRoleInputs: async (userId: string): Promise<RoleInputs | "ambiguous" | null> => {
      const { data: prof, error: pErr } = await admin
        .from("user_profile").select("email, role, is_admin, tab_access").eq("id", userId).maybeSingle();
      if (pErr) throw pErr;
      if (!prof) return null;
      const { data: fas, error: fErr } = await admin
        .from("functional_assignment").select("assigned_role, additional_roles").eq("user_email", prof.email).limit(2);
      if (fErr) throw fErr;
      if ((fas ?? []).length > 1) return "ambiguous";
      const fa = (fas ?? [])[0] ?? null;
      return {
        assignedRole: fa?.assigned_role ?? null,
        additionalRoles: fa?.additional_roles ?? [],
        platformRole: prof.role ?? null,
        isAdminFlag: prof.is_admin === true,
        tabAccess: prof.tab_access ?? [],
      };
    },

    // Exact, case-sensitive equality (PostgREST eq). A database error throws and the request is refused.
    aliasHasEmail: async (address: string): Promise<boolean> => {
      const { data, error } = await admin
        .from("payer_alias").select("id").eq("move_in_notification_email", address).limit(1);
      if (error) throw error;
      return (data ?? []).length > 0;
    },

    // SAME sandbox switch as send-invoices: anything but an explicit "off" is sandbox.
    sandboxOn: async (): Promise<boolean> => {
      const { data: cfg } = await admin.from("app_config").select("value").eq("key", "email_sandbox").single();
      return (cfg?.value ?? "on") !== "off";
    },

    fetch,
    log: (event, fields) => console.log(event, JSON.stringify(fields)),
  });
});
