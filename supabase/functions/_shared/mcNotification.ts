// send-mc-notification: who may call it, who it may email, and what it may attach. Pure logic plus ONE handler whose
// every outside dependency (Auth, the database, the sandbox switch, fetch) is passed in, so each accept and each refuse is
// tested without a network and without sending a real email (supabase/functions/_shared/__tests__/mcNotification.test.ts).
//
// Why this exists: the function was deployed with verify_jwt ON and checked nothing else. The public anon key is itself a
// valid JWT, so anyone holding it could make the CRM email ANY address from billing@sacseniorcarecrm.com with an attachment
// the function fetched from ANY URL. With app_config.email_sandbox = off that is a real email.
//
// Accepted callers, in this order (the first three reuse decideCrmSendAuth unchanged):
//   (a) the service key (Bearer or `apikey` header);
//   (b) the scheduler token in the body as `cron_token`, compared with the CRON_TOKEN secret;
//   (c) a signed-in login that is active and not banned AND that can reach /activation/:residentId today (below).
// Refused: no credential, the anon key, an unknown token, an inactive or banned login, and any signed-in login whose role
// cannot open the activation wizard (a placement_agent, for one).
//
// The ROLE rule mirrors canAccess(functionalRole, platformRole, "/activation/:residentId", additionalRoles, tabAccess) in
// src/lib/permissions.js, input for input. The drift test in this folder's __tests__ runs the real canAccess over every
// role x platform role x additional-role x tab-token combination and fails if the two differ.
//
// RECIPIENTS (owner decision 2026-11-29): exactly one `to` and at most one `bcc`, each an EXACT string match. No domain rule,
// no case folding, no trimming.
// ATTACHMENT (same decision): https, this project's own Supabase host, the discharge-paperwork bucket only, no redirects.

import { bearerToken, decideCrmSendAuth, type UserCheck } from "./crmSendAuth.ts";

export const FALLBACK_TO = "notification@mastercareplan.com";
export const ALLOWED_BCC = "Billing@sacseniorcarecrm.com";
export const ATTACHMENT_BUCKET = "discharge-paperwork";
const BOOKKEEPING = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];
const FROM = "Sacramento Senior Care <billing@sacseniorcarecrm.com>";

// ── Role rule (mirror of canAccess for the activation route) ──────────────────────────────────────────────────────────

/** Primary roles canAccess lets through on functional role alone ("blanket" seats). */
export const BLANKET_ROLES = ["app_manager", "executive_director", "office_manager", "compliance_manager"] as const;
/** The roles whose ROLE_NAV_ACCESS allow-list names /activation/:residentId (placement_agent since 2026-12-28). */
export const ACTIVATION_ROLES = ["resident_services_coordinator", "placement_agent"] as const;
/** The only tab_access token that unlocks the route (checked against all 48 tokens; see the drift test). */
export const ACTIVATION_TAB_TOKEN = "Placement";

export interface RoleInputs {
  /** functional_assignment.assigned_role (null when the login has no assignment row). */
  assignedRole: string | null;
  /** functional_assignment.additional_roles (jsonb array of strings). */
  additionalRoles: unknown;
  /** user_profile.role ("admin" | "user"). */
  platformRole: string | null;
  /** user_profile.is_admin. */
  isAdminFlag: boolean;
  /** user_profile.tab_access (jsonb array of strings). */
  tabAccess: unknown;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * True when src/lib/permissions.js canAccess would let this login into /activation/:residentId.
 * The primary role is resolved the way AuthContext does: the assignment's assigned_role, else app_manager for a platform
 * admin (role "admin" or is_admin) with no assignment, else none.
 */
export function canReachActivationWizard(i: RoleInputs): boolean {
  const isPlatformAdmin = i.platformRole === "admin" || i.isAdminFlag === true;
  const primary = i.assignedRole ? i.assignedRole : isPlatformAdmin ? "app_manager" : null;

  if (primary && (BLANKET_ROLES as readonly string[]).includes(primary)) return true;
  if (!primary) return i.platformRole === "admin";
  if (strings(i.tabAccess).includes(ACTIVATION_TAB_TOKEN)) return true;
  return [primary, ...strings(i.additionalRoles)].some((r) => (ACTIVATION_ROLES as readonly string[]).includes(r));
}

// ── Recipients ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type OneAddress = { ok: true; address: string | null } | { ok: false };

/** A single address: a string, or an array of exactly one string. `null`/`undefined` mean "none given". Anything else is refused. */
export function oneAddress(v: unknown): OneAddress {
  if (v === undefined || v === null) return { ok: true, address: null };
  if (typeof v === "string") return { ok: true, address: v };
  if (Array.isArray(v) && v.length === 1 && typeof v[0] === "string") return { ok: true, address: v[0] };
  return { ok: false };
}

export type RecipientCheck = { ok: true; to: string; bcc: string | null } | { ok: false; error: string };

/**
 * `to` must exactly equal FALLBACK_TO or a move_in_notification_email stored in payer_alias (asked through `aliasHasEmail`,
 * which must itself compare exactly). `bcc`, when given, must exactly equal ALLOWED_BCC. One of each at most.
 */
export async function checkRecipients(
  rawTo: unknown,
  rawBcc: unknown,
  aliasHasEmail: (address: string) => Promise<boolean>,
): Promise<RecipientCheck> {
  const to = oneAddress(rawTo);
  if (!to.ok) return { ok: false, error: "exactly one recipient (to) is allowed" };
  if (to.address === null || to.address === "") return { ok: false, error: "missing recipient (to)" };
  const bcc = oneAddress(rawBcc);
  if (!bcc.ok) return { ok: false, error: "at most one bcc is allowed" };

  if (to.address !== FALLBACK_TO && !(await aliasHasEmail(to.address))) {
    return { ok: false, error: "recipient (to) is not an approved MasterCare notification address" };
  }
  if (bcc.address !== null && bcc.address !== ALLOWED_BCC) {
    return { ok: false, error: "bcc is not an approved address" };
  }
  return { ok: true, to: to.address, bcc: bcc.address };
}

// ── Attachment ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The URL to download, or null when it is not allowed. Allowed: https, this project's own Supabase host (no port, no
 * credentials), and a /storage/v1/object/(public|sign)/discharge-paperwork/<path> link whose path has no dot segments, no
 * encoded separators and no control characters. `new URL` already folds "." / ".." / "%2e" segments, so a link that tries to
 * climb out of the bucket lands in a different bucket segment and is refused by the pattern.
 */
export function allowedAttachmentUrl(raw: unknown, supabaseUrl: string): string | null {
  if (typeof raw !== "string" || raw === "" || raw.length > 4096) return null;
  let u: URL, own: URL;
  try {
    u = new URL(raw);
    own = new URL(supabaseUrl);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  if (u.username || u.password || u.port) return null;
  if (u.hostname.toLowerCase() !== own.hostname.toLowerCase()) return null;
  const m = /^\/storage\/v1\/object\/(?:public|sign)\/discharge-paperwork\/(.+)$/.exec(u.pathname);
  if (!m) return null;
  for (const seg of m[1].split("/")) {
    let d: string;
    try {
      d = decodeURIComponent(seg);
    } catch {
      return null;
    }
    // deno-lint-ignore no-control-regex
    if (d === "" || d === "." || d === ".." || /[\/\\\u0000-\u001f]/.test(d)) return null;
  }
  return u.toString();
}

// ── The handler ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface IdentifiedUser extends UserCheck {
  id: string;
}

export interface McDeps {
  env: { supabaseUrl: string; anonKey: string; serviceKey: string; cronToken: string; resendKey: string | undefined };
  /** Auth lookup for a user JWT. Null when Auth does not accept it. May throw. */
  lookupUser: (jwt: string) => Promise<IdentifiedUser | null>;
  /** user_profile + functional_assignment for that login. "ambiguous" = more than one assignment row (refused). Null = no profile. */
  loadRoleInputs: (userId: string) => Promise<RoleInputs | "ambiguous" | null>;
  /** True when a payer_alias row has move_in_notification_email EXACTLY equal to `address`. */
  aliasHasEmail: (address: string) => Promise<boolean>;
  /** app_config.email_sandbox !== "off" (an unreadable value counts as ON). */
  sandboxOn: () => Promise<boolean>;
  fetch: typeof fetch;
  /** Yes/no facts only. Never a token, an address or a file name. */
  log: (event: string, fields: Record<string, unknown>) => void;
}

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

export async function handleMcNotification(req: Request, deps: McDeps): Promise<Response> {
  try {
    const body = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    const { env } = deps;

    // 1. Who is calling. Nothing below runs, and nothing is fetched or sent, unless this passes.
    const caller: { user: IdentifiedUser | null } = { user: null };
    const decision = await decideCrmSendAuth({
      bearer: bearerToken(req.headers.get("Authorization")),
      apikey: (req.headers.get("apikey") ?? "").trim(),
      bodyToken: body.cron_token,
      anonKey: env.anonKey,
      serviceKey: env.serviceKey,
      cronToken: env.cronToken,
      lookupUser: async (jwt) => {
        caller.user = await deps.lookupUser(jwt);
        return caller.user ? { active: caller.user.active, bannedUntil: caller.user.bannedUntil } : null;
      },
    });
    delete body.cron_token;
    if (!decision.ok) {
      deps.log("MC_NOTIFY_REFUSED", { stage: "auth", reason: decision.reason });
      return json({ success: false, error: "unauthorized" }, 401);
    }

    // 2. A signed-in login must also be someone who can open the activation wizard. Service and scheduler callers skip this.
    if (decision.via === "signed_in_user") {
      const roles = caller.user ? await deps.loadRoleInputs(caller.user.id) : null;
      if (roles === "ambiguous") {
        deps.log("MC_NOTIFY_REFUSED", { stage: "role", reason: "ambiguous_assignment" });
        return json({ success: false, error: "not allowed" }, 403);
      }
      if (!roles || !canReachActivationWizard(roles)) {
        deps.log("MC_NOTIFY_REFUSED", { stage: "role", reason: roles ? "role_not_allowed" : "no_profile" });
        return json({ success: false, error: "not allowed" }, 403);
      }
    }
    deps.log("MC_NOTIFY_AUTH", { via: decision.via });

    // 3. Plain input checks (unchanged behavior: a missing field is a 200 with success:false, as before).
    if (!env.resendKey) return json({ success: false, error: "Resend key missing" });
    const subject = body.subject;
    const text = body.text ?? "";
    const attachmentUrl = body.attachment_url;
    const attachmentFilename = body.attachment_filename ?? "attachment.pdf";
    if (body.to === undefined || body.to === null || body.to === "") return json({ success: false, error: "missing recipient (to)" });
    if (!subject) return json({ success: false, error: "missing subject" });
    if (typeof subject !== "string" || typeof text !== "string" || typeof attachmentFilename !== "string") {
      return json({ success: false, error: "subject, text and attachment_filename must be strings" }, 422);
    }

    // 4. Who it may email. Checked BEFORE anything is downloaded or sent.
    let rec: RecipientCheck;
    try {
      rec = await checkRecipients(body.to, body.bcc, deps.aliasHasEmail);
    } catch (_e) {
      deps.log("MC_NOTIFY_REFUSED", { stage: "recipients", reason: "alias_lookup_failed" });
      return json({ success: false, error: "recipient check unavailable" }, 503);
    }
    if (!rec.ok) {
      deps.log("MC_NOTIFY_REFUSED", { stage: "recipients", reason: "not_allowed" });
      return json({ success: false, error: rec.error }, 422);
    }

    // 5. What it may attach: our own storage, the discharge-paperwork bucket, no redirects.
    let attachments: Array<{ filename: string; content: string }> | undefined;
    if (attachmentUrl) {
      const url = allowedAttachmentUrl(attachmentUrl, env.supabaseUrl);
      if (!url) {
        deps.log("MC_NOTIFY_REFUSED", { stage: "attachment", reason: "url_not_allowed" });
        return json({ success: false, error: "attachment_url is not allowed" }, 422);
      }
      try {
        const dl = await deps.fetch(url, { redirect: "manual" });
        if (dl.status >= 300 && dl.status < 400) {
          deps.log("MC_NOTIFY_REFUSED", { stage: "attachment", reason: "redirect" });
          return json({ success: false, error: "attachment download failed" });
        }
        if (!dl.ok) return json({ success: false, error: "attachment download failed" });
        attachments = [{ filename: attachmentFilename, content: toBase64(new Uint8Array(await dl.arrayBuffer())) }];
      } catch (e) {
        return json({ success: false, error: "attachment fetch error: " + String(e) });
      }
    }

    // 6. Send (sandbox behavior unchanged: while email_sandbox is not "off" everything goes to the two bookkeeping inboxes).
    const sandbox = await deps.sandboxOn();
    const realTo = [rec.to];
    const sendTo = sandbox ? BOOKKEEPING : realTo;
    const sendBcc = sandbox ? undefined : rec.bcc ? [rec.bcc] : undefined;
    const finalSubject = (sandbox ? "[SANDBOX] " : "") + subject;
    const finalText = text + (sandbox ? `\n\n--- SANDBOX --- In production this would have gone to: ${realTo.join(", ")}` : "");

    const send = await deps.fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.resendKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: FROM, to: sendTo, bcc: sendBcc, subject: finalSubject, text: finalText, attachments }),
    });
    const sj = await send.json();
    if (!send.ok) return json({ success: false, error: "resend error: " + JSON.stringify(sj) });

    return json({ success: true, sandbox, to: sendTo });
  } catch (err) {
    return json({ success: false, error: String(err) });
  }
}
