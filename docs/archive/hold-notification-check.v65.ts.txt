import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

const BOOKKEEPING = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];
const FROM = "Sacramento Senior Care <billing@sacseniorcarecrm.com>";
const MASTERCARE = ["mastercare_recuperative", "mastercare_long_term"];
const DEFAULT_REASONS = ["emergency_room", "admitted_hospital", "discharged_snf"];
const REASON_LABELS: Record<string, string> = {
  emergency_room: "Sent To Emergency Room",
  admitted_hospital: "Admitted to Hospital",
  discharged_snf: "Discharged to SNF",
  returned: "Returned to the facility",
};
const cleanFacility = (n: string) => (n || "").replace(/^#\d+\s*/, "").trim();
const cleanPayer = (l: string) => (l || "").replace(/\s+Long[- ]?Term/i, "").replace(/RECOUP/i, "Recuperative").trim();
const fmtDate = (d: string | null) =>
  d ? new Date(d).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" }) : "";

Deno.serve(async (_req) => {
  try {
    const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
    const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const RESEND = Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND");
    if (!RESEND) return json({ ok: false, error: "Resend key missing" }, 500);
    const supa = createClient(SUPA_URL, SVC);

    const { data: cfg } = await supa.from("app_config").select("value").eq("key", "email_sandbox").single();
    const sandbox = (cfg?.value ?? "on") !== "off";

    const nowIso = new Date().toISOString();
    const cutoff48 = new Date(Date.now() - 48 * 3600 * 1000).toISOString();

    const { data: aliases } = await supa.from("payer_alias").select("*");
    const aliasById: Record<string, any> = Object.fromEntries((aliases || []).map((a: any) => [a.id, a]));
    const fetchOne = async (t: string, id: string | null) =>
      id ? (await supa.from(t).select("*").eq("id", id).single()).data : null;

    async function resolveAlias(hold: any) {
      if (hold.billing_profile_id) {
        const prof = await fetchOne("billing_profile", hold.billing_profile_id);
        if (prof?.payer_alias_id) return aliasById[prof.payer_alias_id] || null;
      }
      const { data: profs } = await supa.from("billing_profile").select("*")
        .eq("resident_id", hold.resident_id).eq("status", "active");
      for (const p of profs || []) {
        const a = aliasById[p.payer_alias_id];
        if (a && MASTERCARE.includes(a.canonical)) return a;
      }
      return null;
    }

    async function facilityFor(residentId: string) {
      const { data: asg } = await supa.from("assignment").select("bed_id,start_date")
        .eq("resident_id", residentId).eq("status", "active").order("start_date", { ascending: false }).limit(1);
      let facId: string | null = null;
      if (asg?.[0]?.bed_id) {
        const bed = await fetchOne("bed", asg[0].bed_id);
        const room = bed?.room_id ? await fetchOne("room", bed.room_id) : null;
        facId = room?.facility_id || null;
      }
      if (!facId) { const res = await fetchOne("resident", residentId); facId = res?.assigned_facility_id || null; }
      if (!facId) return { name: "", address: "" };
      const f = await fetchOne("facility", facId);
      return { name: cleanFacility(f?.name || ""), address: f?.address || "" };
    }

    const recipientsFor = (alias: any) => {
      const real = alias?.hold_notification_email ? [alias.hold_notification_email] : [];
      return { real, to: sandbox ? BOOKKEEPING : real };
    };
    const sandboxNote = (real: string[]) =>
      sandbox ? `<hr><p style="color:#888">SANDBOX — in production this would go to: ${real.join(", ") || "(no hold_notification_email set)"}</p>` : "";
    const footer = `<p><em>Do not reply to this email. Please send all communications to Billing@sacseniorcarecrm.com</em></p>`;

    async function send(to: string[], subject: string, html: string) {
      return await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Authorization": `Bearer ${RESEND}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: FROM, to, subject, html }),
      });
    }

    const notified: any[] = [], returnNotified: any[] = [], skipped: any[] = [];

    // ── JOB 1: 48-hour notices ──
    const { data: actives } = await supa.from("resident_hold_event").select("*")
      .eq("status", "active").eq("notification_sent", false).lte("hold_start", cutoff48);
    for (const hold of actives || []) {
      try {
        const alias = await resolveAlias(hold);
        const canon = alias?.canonical || "";
        if (!MASTERCARE.includes(canon)) { skipped.push({ hold: hold.id, why: `non_mastercare(${canon || "?"})` }); continue; }
        const reasons = (alias.notify_for_hold_reasons?.length ? alias.notify_for_hold_reasons : DEFAULT_REASONS);
        if (!reasons.includes(hold.hold_reason)) { skipped.push({ hold: hold.id, why: `excluded_reason(${hold.hold_reason})` }); continue; }
        const { real, to } = recipientsFor(alias);
        if (!sandbox && real.length === 0) { skipped.push({ hold: hold.id, why: "no_recipient" }); continue; }

        const res = await fetchOne("resident", hold.resident_id);
        const name = res ? `${res.first_name || ""} ${res.last_name || ""}`.trim() : "Unknown Resident";
        const fac = await facilityFor(hold.resident_id);
        const payerLabel = cleanPayer(alias.alias || canon);
        const reasonLabel = REASON_LABELS[hold.hold_reason] || hold.hold_reason || "Unknown";
        const subj = (sandbox ? "[SANDBOX] " : "") + `Notification — ${name} — MasterCare`;
        const html =
          `<p>Dear MasterCare,</p>` +
          `<p>This is an automated notification that the following resident has been absent from the facility for 48 hours or more.</p>` +
          `<p><strong>Resident:</strong> ${name}<br/><strong>Facility:</strong> ${fac.name || "N/A"}<br/>` +
          `<strong>Address:</strong> ${fac.address || "N/A"}<br/><strong>Date of Absence:</strong> ${fmtDate(hold.hold_start)}<br/>` +
          `<strong>Reason:</strong> ${reasonLabel}<br/><strong>Payer Program:</strong> ${payerLabel}</p>` +
          `<p>Regards,<br/>Billing System</p>` + sandboxNote(real) + footer;

        const r = await send(to, subj, html);
        if (!r.ok) { skipped.push({ hold: hold.id, why: `resend:${r.status}` }); continue; }
        await supa.from("resident_hold_event").update({ notification_sent: true, notification_sent_at: nowIso }).eq("id", hold.id);
        notified.push({ hold: hold.id, to });
      } catch (e) { skipped.push({ hold: hold.id, why: `err:${String(e)}` }); }
    }

    // ── JOB 2: return notices ──
    const { data: returns } = await supa.from("resident_hold_event").select("*")
      .eq("status", "returned").eq("return_notification_sent", false);
    for (const hold of returns || []) {
      try {
        if (hold.hold_start && hold.hold_end) {
          const hrs = (new Date(hold.hold_end).getTime() - new Date(hold.hold_start).getTime()) / 3600000;
          if (hrs < 24) {
            await supa.from("resident_hold_event").update({ return_notification_sent: true, return_notification_sent_at: nowIso }).eq("id", hold.id);
            skipped.push({ hold: hold.id, why: `under_24h(${hrs.toFixed(1)})` }); continue;
          }
        }
        const alias = await resolveAlias(hold);
        const canon = alias?.canonical || "";
        if (!MASTERCARE.includes(canon)) { skipped.push({ hold: hold.id, why: `non_mastercare(${canon || "?"})` }); continue; }
        const { real, to } = recipientsFor(alias);
        if (!sandbox && real.length === 0) { skipped.push({ hold: hold.id, why: "no_recipient" }); continue; }

        const res = await fetchOne("resident", hold.resident_id);
        const name = res ? `${res.first_name || ""} ${res.last_name || ""}`.trim() : "Unknown Resident";
        const fac = await facilityFor(hold.resident_id);
        const payerLabel = cleanPayer(alias.alias || canon);
        const returnDate = fmtDate(hold.hold_end || nowIso);
        const hrsOut = (hold.hold_start && hold.hold_end) ? (new Date(hold.hold_end).getTime() - new Date(hold.hold_start).getTime()) / 3600000 : null;
        const daysOut = hrsOut !== null ? (hrsOut / 24).toFixed(1) : "Unknown";

        let subj: string, html: string;
        if (hold.discharge_pending_doc) {
          subj = (sandbox ? "[SANDBOX] " : "") + `Resident Return Notification (Discharge Pending) — MasterCare`;
          html = `<p>Dear MasterCare,</p>` +
            `<p>This is an automated notification that the following resident has returned to the facility. Please note that discharge documentation is <strong>pending</strong> and will be provided as soon as it is available.</p>` +
            `<p><strong>Resident:</strong> ${name}<br/><strong>Facility:</strong> ${fac.name || "N/A"}<br/><strong>Return Date:</strong> ${returnDate}<br/><strong>Total Days Out:</strong> ${daysOut} days<br/><strong>Payer Program:</strong> ${payerLabel}</p>` +
            `<p>Discharge documentation is pending. We will send a follow-up notification with the attached documents once received.</p>`;
        } else {
          const isRecoup = canon === "mastercare_recuperative";
          const bottom = isRecoup
            ? `<p><strong>Please see the attached discharge paperwork and begin re-authorization or authorization restart, as of the return date listed above, as applicable under MasterCare Recuperative guidelines.</strong></p><p><strong>Please email the new Recuperative Agreement to: Billing@sacseniorcarecrm.com for signature.</strong></p>`
            : `<p><strong>Please see the attached discharge paperwork.</strong></p>`;
          subj = (sandbox ? "[SANDBOX] " : "") + `Resident Return Notification — MasterCare`;
          html = `<p>Dear MasterCare,</p>` +
            `<p>This is an automated notification that the following resident has returned to the facility.</p>` +
            `<p><strong>Resident:</strong> ${name}<br/><strong>Facility:</strong> ${fac.name || "N/A"}<br/><strong>Address:</strong> ${fac.address || "N/A"}<br/><strong>Return Date:</strong> ${returnDate}<br/><strong>Total Days Out:</strong> ${daysOut} days<br/><strong>Payer Program:</strong> ${payerLabel}</p>` +
            bottom;
        }
        html += sandboxNote(real) + footer;

        const r = await send(to, subj, html);
        if (!r.ok) { skipped.push({ hold: hold.id, why: `resend:${r.status}` }); continue; }
        await supa.from("resident_hold_event").update({ return_notification_sent: true, return_notification_sent_at: nowIso }).eq("id", hold.id);
        returnNotified.push({ hold: hold.id, to });
      } catch (e) { skipped.push({ hold: hold.id, why: `err:${String(e)}` }); }
    }

    return json({ ok: true, sandbox, notified: notified.length, return_notified: returnNotified.length, skipped: skipped.length, details: { notified, returnNotified, skipped } });
  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});