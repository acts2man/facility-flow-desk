// Daily "Accounting Exceptions" digest — Leadership-only detection summary.
//
// WHAT IT DOES
// Runs accounting_exceptions_scan_and_persist() (as service role, bypassing the
// caller-role check inside that function — this IS the trusted scheduled path),
// then reads open accounting_exception rows whose first_seen_at is since
// yesterday (Pacific) OR are still open from before, groups by severity, and
// emails a summary to ninaj1984@gmail.com ONLY. Sends nothing when there are
// zero open items. Mirrors send-payout-check-list's structure: same sandbox
// guard, same cron-token / JWT auth split, same dry_run preview mode.
//
// TWO WAYS IN
//   • SCHEDULED — pg_cron posts { mode:'scheduled', cron_token }. Registered but
//     left DISABLED (cron.schedule ... with 'inactive' — see the migration)
//     pending a manual test send and Troy's review.
//   • MANUAL — a Leadership-role JWT posts { mode:'manual', dry_run? }. dry_run
//     returns the rendered subject/html/counts WITHOUT sending or persisting.
//
// RECIPIENT — hardcoded to ninaj1984@gmail.com. Nobody else, by design (per the
// build spec). The sandbox guard still applies on top of that: while
// app_config.email_sandbox is not 'off', the send is redirected to the sandbox
// inbox list and the subject is tagged [SANDBOX], same as every other
// sandbox-guarded sender in this codebase.

import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const FROM_ADDRESS = "billing@sacseniorcarecrm.com";
const FROM_NAME = "Sacramento Senior Care — Accounting Exceptions";
const REPLY_TO = "support@inbox.sacseniorcarecrm.com";
const SANDBOX_INBOX = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];
const RECIPIENT = "ninaj1984@gmail.com";
const LEADERSHIP_ROLES = ["executive_director", "app_manager", "it_department", "compliance_manager"];

function laDate(d: Date): string {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "01";
  return `${g("year")}-${g("month")}-${g("day")}`;
}
const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  let body: any = {};
  try { body = await req.json(); } catch { /* bare call */ }

  const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
  const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const RESEND = Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND");
  const supa = createClient(SUPA_URL, SVC, { auth: { persistSession: false } });

  const mode = body?.mode === "scheduled" ? "scheduled" : "manual";
  const dryRun = body?.dry_run === true;

  // ── AUTH ───────────────────────────────────────────────────────────────────
  const CRON_TOKEN = Deno.env.get("CRON_TOKEN") ?? Deno.env.get("TIMESHEET_CRON_TOKEN") ?? "";
  const cronAuthed = typeof body?.cron_token === "string" && CRON_TOKEN && body.cron_token === CRON_TOKEN;

  if (!cronAuthed) {
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!jwt || jwt === SVC) return json({ ok: false, error: "unauthorized" }, 401);
    let user: any = null;
    try { const { data } = await supa.auth.getUser(jwt); user = data?.user ?? null; } catch { /* fallthrough */ }
    if (!user?.email) return json({ ok: false, error: "unauthorized" }, 401);
    const { data: roles } = await supa
      .from("functional_assignment")
      .select("assigned_role, additional_roles")
      .ilike("user_email", user.email);
    const has = (roles ?? []).some((r: any) =>
      LEADERSHIP_ROLES.includes(String(r.assigned_role).toLowerCase()) ||
      (Array.isArray(r.additional_roles) && r.additional_roles.some((x: string) => LEADERSHIP_ROLES.includes(String(x).toLowerCase()))));
    if (!has) return json({ ok: false, error: "forbidden: leadership access required" }, 403);
    if (mode === "scheduled") return json({ ok: false, error: "scheduled mode requires the cron token" }, 401);
  }

  // ── Run the scan and persist findings (service role bypasses the RPC's own
  //    leadership check — this scheduled/authorised path is the trusted writer).
  let scanCount = 0;
  if (!dryRun) {
    const { data, error } = await supa.rpc("accounting_exceptions_scan_and_persist");
    if (error) return json({ ok: false, error: `scan failed: ${error.message}` }, 500);
    scanCount = data ?? 0;
  } else {
    const { data, error } = await supa.rpc("accounting_exceptions_scan");
    if (error) return json({ ok: false, error: `scan failed: ${error.message}` }, 500);
    scanCount = Array.isArray(data) ? data.length : 0;
  }

  // ── Open items to report: currently open, OR newly first-seen since yesterday.
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data: openRows, error: openErr } = await supa
    .from("accounting_exception")
    .select("exception_type, severity, entity_type, entity_id, link, amount, detail, status, first_seen_at")
    .or(`status.eq.open,first_seen_at.gte.${yesterday}`)
    .neq("status", "resolved").neq("status", "not_an_error")
    .order("severity", { ascending: false });
  if (openErr) return json({ ok: false, error: `read failed: ${openErr.message}` }, 500);

  const items = (openRows ?? []).filter((r: any) => r.status === "open");
  const today = laDate(new Date());
  const subjectBase = `Accounting Exceptions — ${today} — ${items.length} item${items.length === 1 ? "" : "s"}`;

  if (items.length === 0) {
    return json({ ok: true, mode, dry_run: dryRun, scanned: scanCount, sent: false, note: "zero open exceptions — nothing sent" });
  }

  const bySeverity: Record<string, any[]> = { high: [], medium: [], low: [] };
  for (const r of items) (bySeverity[r.severity] ?? (bySeverity[r.severity] = [])).push(r);

  const { data: sbCfg } = await supa.from("app_config").select("value").eq("key", "email_sandbox").maybeSingle();
  const sandbox = (sbCfg?.value ?? "on") !== "off";
  const forceReal = body?.force_real === true;
  const effectiveSandbox = sandbox && !forceReal;
  const actualTo = effectiveSandbox ? SANDBOX_INBOX : [RECIPIENT];
  const subject = (effectiveSandbox ? "[SANDBOX] " : "") + subjectBase;

  const section = (label: string, rows: any[]) => {
    if (!rows.length) return "";
    const lis = rows.slice(0, 50).map((r: any) =>
      `<li><b>${esc(r.exception_type)}</b> — ${esc(r.detail)}${r.amount != null ? ` ($${Number(r.amount).toFixed(2)})` : ""}${r.link ? ` — <a href="https://sacseniorcarecrm.com${esc(r.link)}">open</a>` : ""}</li>`
    ).join("\n");
    const more = rows.length > 50 ? `<p><i>...and ${rows.length - 50} more ${label.toLowerCase()} items.</i></p>` : "";
    return `<h3>${esc(label)} (${rows.length})</h3><ul>${lis}</ul>${more}`;
  };

  const html = [
    `<p>${items.length} open accounting exception${items.length === 1 ? "" : "s"} as of ${esc(today)}.</p>`,
    section("High", bySeverity.high ?? []),
    section("Medium", bySeverity.medium ?? []),
    section("Low", bySeverity.low ?? []),
    `<hr><p style="color:#888">Review and resolve at /accounting-exceptions (Leadership only). Marking an item "Resolved" or "Not an error" stops it from reappearing in this digest.</p>`,
    effectiveSandbox ? `<p style="color:#888">SANDBOX — in production this would go to: ${esc(RECIPIENT)}</p>` : "",
  ].filter(Boolean).join("\n");
  const text = html.replace(/<[^>]+>/g, "");

  if (dryRun) {
    return json({
      ok: true, mode, dry_run: true, scanned: scanCount, would_send: true,
      to: actualTo, subject, counts: { high: (bySeverity.high ?? []).length, medium: (bySeverity.medium ?? []).length, low: (bySeverity.low ?? []).length, total: items.length },
      html_preview: html,
    });
  }

  if (!RESEND) return json({ ok: false, error: "resend_key_missing" }, 500);

  let resendId: string | null = null;
  try {
    const send = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${RESEND}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: `"${FROM_NAME}" <${FROM_ADDRESS}>`, to: actualTo, reply_to: REPLY_TO, subject, html, text,
      }),
    });
    const sj = await send.json();
    if (!send.ok) throw new Error(sj?.message || `resend ${send.status}`);
    resendId = sj?.id ?? null;
  } catch (e) {
    return json({ ok: false, error: `send_failed: ${String(e)}` }, 500);
  }

  return json({ ok: true, mode, dry_run: false, scanned: scanCount, sent: true, to: actualTo, subject, resend_id: resendId, total: items.length });
});
