/**
 * mc-navigator-update (Supabase Edge Function): from the lead's MasterCare Long-Term card, emails the MasterCare
 * Navigator asking for a case update and whether any other documents are needed (owner, 2026-12-28).
 *
 * - Same callers as the referral send (MC_LT_REFERRAL_ROLES), checked BEFORE the body is read. The database re-checks.
 * - The recipient is the Navigator email saved on the track, never a request value. Only after the Wrap packet is
 *   submitted and before it is approved.
 * - action "preview" shows exactly what would be sent and sends nothing. action "send" needs `send_id` (one per dialog
 *   opening); the same id retried never emails twice (Idempotency-Key + the record function answers already_recorded).
 * - A REAL send needs the function secret MC_REFERRAL_LIVE_SEND = "on" (the same switch as the referral). A test send
 *   goes only to the caller's own login email and counts for nothing.
 * - Recorded by mc_lt_record_navigator_update (service_role only): a real send is a follow-up attempt, which closes the
 *   open MasterCare follow-up task and restarts its clock.
 *
 * DEPLOYED ON MERGE (declared in supabase/config.toml, verify_jwt = true). Secret: RESEND_API_KEY.
 */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { authorizeWrapPacketCaller } from "../_shared/wrapPacketAccess.ts";
import { cleanName, cleanNote, MC_LT_REFERRAL_ROLES } from "../_shared/mcReferralSend.ts";
import {
  buildNavigatorUpdatePlan,
  navigatorUpdateBlocker,
  navigatorUpdateIdempotencyKey,
} from "../_shared/mcNavigatorUpdate.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const access = await authorizeWrapPacketCaller({
    authHeader: req.headers.get("Authorization"),
    userClientFor: (token) => createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } },
    ) as any,
    roles: MC_LT_REFERRAL_ROLES,
  });
  if (!access.ok) {
    console.warn(`[mc-navigator-update] refused: ${access.reason}`);
    return json({ success: false, error: "Not allowed. Your login cannot email the MasterCare Navigator." });
  }

  try {
    const payload = await req.json().catch(() => ({}));
    const action = String(payload?.action ?? "");
    if (action !== "preview" && action !== "send") return json({ success: false, error: "Unknown action." });
    const leadId = String(payload?.lead_id ?? "");
    if (!UUID.test(leadId)) return json({ success: false, error: "lead_id is required." });
    const sendId = String(payload?.send_id ?? "").toLowerCase();
    if (action === "send" && !UUID.test(sendId)) return json({ success: false, error: "This send has no id. Open the dialog again." });
    const testMode = payload?.test_mode === true;
    const noteResult = cleanNote(payload?.note);
    if ("error" in noteResult) return json({ success: false, error: noteResult.error });

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const resendKey = Deno.env.get("RESEND_API_KEY");
    if (!supabaseUrl || !serviceKey) return json({ success: false, error: "Server misconfigured: missing Supabase service-role env." });
    if (action === "send" && !resendKey) return json({ success: false, error: "Server misconfigured: missing RESEND_API_KEY." });
    const liveEnabled = Deno.env.get("MC_REFERRAL_LIVE_SEND") === "on";
    const supabase = createClient(supabaseUrl, serviceKey);

    const { data: lead, error: lErr } = await supabase
      .from("lead").select("id, first_name, last_name").eq("id", leadId).maybeSingle();
    if (lErr) throw lErr;
    if (!lead) return json({ success: false, error: "Lead not found." });
    const { data: isMcLt, error: mErr } = await supabase.rpc("is_mc_lt_lead", { p_lead_id: leadId });
    if (mErr) throw mErr;
    if (isMcLt !== true) return json({ success: false, error: "This lead is not on MasterCare Long-Term." });

    const { data: track, error: tErr } = await supabase.from("mc_lt_track")
      .select("id, wrap_submitted_at, wrap_approved_at, navigator_name, navigator_email").eq("lead_id", leadId).maybeSingle();
    if (tErr) throw tErr;
    const blocker = navigatorUpdateBlocker(track);
    if (blocker) return json({ success: false, error: blocker });

    const { data: me } = await supabase
      .from("user_profile").select("first_name, last_name, display_name").eq("id", access.userId).maybeSingle();
    const senderName = cleanName(me?.display_name) || cleanName(`${me?.first_name ?? ""} ${me?.last_name ?? ""}`) ||
      cleanName(String(access.email).split("@")[0]);

    const plan = buildNavigatorUpdatePlan({
      navigatorEmail: String(track!.navigator_email), navigatorName: track!.navigator_name,
      senderEmail: access.email, senderName, firstName: lead.first_name, lastName: lead.last_name,
      note: noteResult.note, testMode,
    });

    if (action === "preview") {
      return json({
        success: true,
        preview: {
          from: plan.from, to: plan.to, cc: plan.cc, reply_to: plan.reply_to, subject: plan.subject, body: plan.text,
          test_mode: plan.test_mode, intended_to: plan.intended_to, intended_cc: plan.intended_cc, live_enabled: liveEnabled,
        },
      });
    }

    if (!plan.test_mode && !liveEnabled) {
      return json({
        success: false,
        error: "Live sending to MasterCare is not switched on yet. Use the test send until the owner switches it on.",
      });
    }

    const args = {
      p_lead_id: leadId, p_actor: access.userId, p_send_id: sendId, p_to: plan.to[0],
      p_subject: plan.subject, p_test_mode: plan.test_mode,
    };
    const dry = await supabase.rpc("mc_lt_record_navigator_update", { ...args, p_resend_message_id: null, p_dry_run: true });
    if (dry.error) return json({ success: false, error: dry.error.message });
    if (dry.data?.already_recorded) {
      return json({ success: true, already_recorded: true, sent_to: plan.to, cc: plan.cc, test_mode: plan.test_mode });
    }

    const key = await navigatorUpdateIdempotencyKey({ leadId, sendId, testMode: plan.test_mode, to: plan.to });
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({
        from: plan.from, to: plan.to, ...(plan.cc.length ? { cc: plan.cc } : {}),
        reply_to: plan.reply_to, subject: plan.subject, text: plan.text,
      }),
    });
    let messageId: string | null = null;
    if (resp.status === 409) {
      const b = await resp.json().catch(() => ({} as Record<string, unknown>));
      if (String((b as Record<string, unknown>)?.name ?? "") !== "invalid_idempotent_request") {
        return json({ success: false, error: "The first try of this email is still being processed. Wait a minute and check the card's activity." });
      }
      // this key was already accepted by Resend: the email is out, record it, never send again
    } else if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      console.error(`[mc-navigator-update] Resend failed: ${resp.status}: ${detail}`);
      return json({ success: false, error: `The email could not be sent (HTTP ${resp.status}). Nothing was recorded.` });
    } else {
      const sent = await resp.json().catch(() => ({}));
      messageId = typeof sent?.id === "string" ? sent.id : null;
    }

    const rec = await supabase.rpc("mc_lt_record_navigator_update", { ...args, p_resend_message_id: messageId, p_dry_run: false });
    if (rec.error) {
      console.error(`[mc-navigator-update] SENT (resend id ${messageId}) but the record failed: ${rec.error.message}`);
      return json({
        success: true, sent_to: plan.to, cc: plan.cc, test_mode: plan.test_mode,
        record_error: "The email went out, but it was not logged on the card. Log the follow-up by hand.",
      });
    }
    return json({ success: true, sent_to: plan.to, cc: plan.cc, test_mode: plan.test_mode, event_id: rec.data?.event_id ?? null });
  } catch (e) {
    console.error("[mc-navigator-update] unhandled error:", e);
    return json({ success: false, error: (e as Error)?.message || String(e) });
  }
});
