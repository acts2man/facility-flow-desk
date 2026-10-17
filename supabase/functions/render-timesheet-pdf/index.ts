import { createClient } from "npm:@supabase/supabase-js@2";
import { jsPDF } from "npm:jspdf@2.5.1";
import autoTableMod from "npm:jspdf-autotable@3.8.2";
import { docNounOf } from "../_shared/caregiverEmails.ts";
import { authorizeRender, canOpenTimesheetsPage, identifyCaller } from "../_shared/timesheetPdfAccess.ts";

const _at: any = (autoTableMod as any)?.default ?? autoTableMod;
function table(doc: any, opts: any) {
  if (typeof _at === "function") return _at(doc, opts);
  if (typeof doc.autoTable === "function") return doc.autoTable(opts);
  throw new Error("jspdf-autotable unavailable");
}
const lastY = (doc: any, fallback: number) => doc?.lastAutoTable?.finalY ?? fallback;

// Caregiver-facing disclaimer. Kept as one constant so wording changes are a one-line edit.
const PAY_DISCLAIMER = "*** Payout listed is an estimate only, before any deductions ***";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const laDate = (i: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date(i));
const laStamp = (i: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(i));
const laT = (i: string | null) => i ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(i)) : "";
const dayCell = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "numeric", day: "numeric" }).format(new Date(`${d}T12:00:00Z`));
const hhmm = (t: string | null) => { if (!t) return ""; const [h, m] = String(t).split(":"); const hr = Number(h); return `${hr % 12 === 0 ? 12 : hr % 12}:${m}${hr >= 12 ? "p" : "a"}`; };
const hex2rgb = (h: string): [number, number, number] => { const s = (h || "#134C3F").replace("#", ""); return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]; };

const CERT = [
  "I personally worked at the facility and on the date shown above.",
  "The shift and break times shown are accurate; where they differed, I have edited them.",
  "I received at least five hours of uninterrupted sleep, or I have completed the disclosure above.",
  "I did not share my link with anyone, and no one submitted this timesheet on my behalf.",
  "The information is true and complete, and I have not falsified any entry.",
  "I understand this timesheet is the basis for my pay and may be shown to labor or licensing authorities.",
];
const SLEEP = "If you were unable to get five (5) hours of uninterrupted sleep during this shift, you must submit a written report of the reason why, an incident report, and proof and a log of who this was reported to.";

function header(doc: any, llc: string, sub: string, brand: [number, number, number]) {
  doc.setFillColor(brand[0], brand[1], brand[2]);
  doc.rect(0, 0, 216, 26, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("times", "bold"); doc.setFontSize(17);
  doc.text(llc, 14, 13);
  doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
  doc.text(sub.toUpperCase(), 14, 20);
  doc.setTextColor(22, 48, 44);
}

function certBlock(doc: any, y: number, sig: string, signedAt: string, brand: [number, number, number], sleepOk: boolean, sleepReason?: string | null) {
  doc.setFont("helvetica", "bold"); doc.setFontSize(8.5);
  doc.text("REQUIRED DISCLOSURE", 14, y);
  doc.setFont("helvetica", "normal"); doc.setFontSize(8);
  const sl = doc.splitTextToSize(SLEEP, 182);
  doc.text(sl, 14, y + 4.5);
  y += 4.5 + sl.length * 3.6 + 3;

  doc.setFont("helvetica", "bold"); doc.setFontSize(8.5);
  doc.text(sleepOk ? "Answered: Yes - five or more hours of uninterrupted sleep." : "Answered: NO - disclosure provided.", 14, y);
  y += 4;
  if (!sleepOk && sleepReason) {
    doc.setFont("helvetica", "normal"); doc.setFontSize(8);
    const r = doc.splitTextToSize(`Reason given: ${sleepReason}`, 182);
    doc.text(r, 14, y); y += r.length * 3.6 + 2;
  }
  y += 3;

  doc.setFont("helvetica", "bold"); doc.setFontSize(8.5);
  doc.text("BY SIGNING, I CERTIFY THAT:", 14, y); y += 4.5;
  doc.setFont("helvetica", "normal"); doc.setFontSize(8);
  CERT.forEach((c, i) => {
    const lines = doc.splitTextToSize(`${i + 1}. ${c}`, 180);
    doc.text(lines, 16, y); y += lines.length * 3.6 + 1.2;
  });
  y += 4;

  doc.setDrawColor(200, 196, 184); doc.line(14, y + 8, 100, y + 8);
  doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(110, 103, 89);
  doc.text("SIGNED ELECTRONICALLY", 14, y);
  doc.setTextColor(brand[0], brand[1], brand[2]); doc.setFont("times", "italic"); doc.setFontSize(15);
  doc.text(sig || "-", 14, y + 6.5);
  doc.setTextColor(110, 103, 89); doc.setFont("helvetica", "normal"); doc.setFontSize(7.5);
  doc.text(signedAt, 14, y + 12.5);
  doc.setTextColor(22, 48, 44);
  return y + 18;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(url, serviceKey);

  // Who is calling, before anything else is read. See _shared/timesheetPdfAccess.ts.
  const caller = await identifyCaller({
    authHeader: req.headers.get("Authorization"),
    serviceKey,
    getUser: async (token) => {
      const { data, error } = await supabase.auth.getUser(token);
      return error || !data?.user ? null : { id: data.user.id };
    },
  });
  if (!caller.ok) return json({ ok: false, error: caller.error }, caller.status);

  let body: any = {};
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const type = body?.type;
  const wantBase64 = body?.return_base64 === true;

  // The caller's own client: anon key + their token, so their own profile and
  // the timecard are read through the tables' policies, never the service role.
  const asCaller = caller.kind === "user"
    ? createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
        global: { headers: { Authorization: `Bearer ${caller.token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;
  const gate = await authorizeRender({
    caller,
    type,
    timecardId: body?.timecard_id,
    canOpenTimesheets: async () => {
      const userId = (caller as { userId: string }).userId;
      const { data: profile, error: pe } = await asCaller!.from("user_profile")
        .select("email, role, is_admin, is_active, tab_access").eq("id", userId).maybeSingle();
      if (pe || !profile?.email) return false;
      const { data: rows, error: fe } = await asCaller!.from("functional_assignment")
        .select("assigned_role").eq("user_email", profile.email);
      if (fe) return false;
      return canOpenTimesheetsPage(profile, rows);
    },
    readTimecard: async (id) => {
      const { data, error } = await asCaller!.from("timecard").select("*").eq("id", id).maybeSingle();
      return error ? null : data;
    },
  });
  if (!gate.ok) return json({ ok: false, error: gate.error }, gate.status);

  try {
    if (type === "daily") {
      // A signed-in user gets the row they could read themselves; only the
      // service role reads it here.
      const tc: any = caller.kind === "user"
        ? gate.timecard
        : (await supabase.from("timecard").select("*").eq("id", body.timecard_id).maybeSingle()).data;
      if (!tc) return json({ ok: false, error: "timecard_not_found" }, 404);
      const [{ data: st }, { data: fac }] = await Promise.all([
        supabase.from("staff").select("first_name, last_name").eq("id", tc.staff_id).maybeSingle(),
        supabase.from("facility").select("display_name, address, llc_id").eq("id", tc.facility_id).maybeSingle(),
      ]);
      const { data: sd } = await supabase.from("llc_sender").select("display_name, brand_color, doc_noun").eq("llc_id", fac?.llc_id).maybeSingle();
      const brand = hex2rgb(sd?.brand_color ?? "#134C3F");
      const llc = sd?.display_name ?? "";
      // 1099 contractors must never see "timesheet" — use the LLC's own doc_noun.
      // The signed CERT block below is legal text and intentionally left unchanged.
      const docNoun = docNounOf(sd ?? {});

      const doc: any = new jsPDF({ unit: "mm", format: "letter" });
      header(doc, llc, `Daily ${docNoun}`, brand);

      doc.setFontSize(9.5); doc.setFont("helvetica", "normal");
      let y = 36;
      const put = (label: string, value: string) => {
        doc.setTextColor(110, 103, 89); doc.text(label, 14, y);
        doc.setTextColor(22, 48, 44); doc.setFont("helvetica", "bold");
        doc.text(value, 52, y); doc.setFont("helvetica", "normal"); y += 6;
      };
      put("Name", `${st?.first_name ?? ""} ${st?.last_name ?? ""}`.trim());
      put("Job title", "Caregiver");
      put("Facility", fac?.display_name ?? "");
      if (fac?.address) put("Address", fac.address);
      put("Date", laDate(tc.scheduled_start ?? `${tc.work_date}T12:00:00Z`));
      y += 2;

      table(doc, {
        startY: y,
        head: [["Start", "Brk1 out", "Brk1 in", "Brk2 out", "Brk2 in", "Brk3 out", "Brk3 in", "Shift end", "Total"]],
        body: [[laT(tc.clock_in), hhmm(tc.break1_out), hhmm(tc.break1_in), hhmm(tc.break2_out), hhmm(tc.break2_in), hhmm(tc.break3_out), hhmm(tc.break3_in), laT(tc.clock_out), "1 day"]],
        styles: { fontSize: 8, cellPadding: 2, halign: "center" },
        headStyles: { fillColor: [234, 241, 238], textColor: [19, 76, 63], fontStyle: "bold", fontSize: 7 },
        margin: { left: 14, right: 14 },
      });
      y = lastY(doc, y + 20) + 8;

      if (tc.caregiver_note) {
        doc.setFont("helvetica", "bold"); doc.setFontSize(8.5); doc.text("NOTES / DISCREPANCIES", 14, y); y += 4.5;
        doc.setFont("helvetica", "normal"); doc.setFontSize(8);
        const n = doc.splitTextToSize(tc.caregiver_note, 182); doc.text(n, 14, y); y += n.length * 3.6 + 4;
      }

      const signedLabel = tc.entry_source === "admin_manual"
        ? `Entered by ${tc.entered_by_llc_name ?? llc}${tc.admin_entry_reason ? " - " + tc.admin_entry_reason : ""}`
        : (tc.signed_at ? laStamp(tc.signed_at) : "");
      const sigName = tc.entry_source === "admin_manual" ? "(not signed by the caregiver)" : (tc.signature_name ?? "");
      y = certBlock(doc, y, sigName, signedLabel, brand, tc.sleep_disclosure_ok !== false, tc.sleep_disclosure_reason);

      doc.setFontSize(7); doc.setTextColor(140, 134, 122);
      doc.text(`Record generated ${laStamp(new Date().toISOString())}`, 14, 265);

      const buf = doc.output("arraybuffer");
      const bytes = new Uint8Array(buf);
      const path = `daily/${tc.staff_id}/${tc.work_date}-${tc.id}.pdf`;
      const up = await supabase.storage.from("timesheets").upload(path, bytes, { contentType: "application/pdf", upsert: true });
      if (up.error) return json({ ok: false, error: up.error.message }, 500);
      await supabase.from("timecard").update({ pdf_path: path }).eq("id", tc.id);
      const { data: signed } = await supabase.storage.from("timesheets").createSignedUrl(path, 60 * 60 * 24 * 7);
      return json({ ok: true, path, signed_url: signed?.signedUrl ?? null,
        base64: wantBase64 ? doc.output("datauristring").split(",")[1] : undefined });
    }

    if (type === "period") {
      const { staff_id, llc_id, period_start, period_end } = body;
      if (!staff_id || !llc_id || !period_start || !period_end) return json({ ok: false, error: "missing_params" }, 400);

      const [{ data: st }, { data: sd }] = await Promise.all([
        supabase.from("staff").select("first_name, last_name, pay_rate").eq("id", staff_id).maybeSingle(),
        supabase.from("llc_sender").select("display_name, brand_color, doc_noun").eq("llc_id", llc_id).maybeSingle(),
      ]);
      const { data: facs } = await supabase.from("facility").select("id, display_name").eq("llc_id", llc_id);
      const facIds = (facs ?? []).map((f: any) => f.id);
      const facMap = new Map((facs ?? []).map((f: any) => [f.id, f]));
      const { data: cards } = await supabase.from("timecard")
        .select("work_date, facility_id, clock_in, clock_out, break1_out, break1_in, break2_out, break2_in, break3_out, break3_in, entry_source, signature_name, signed_at, status")
        .eq("staff_id", staff_id).in("facility_id", facIds).gte("work_date", period_start).lte("work_date", period_end);
      if (!cards?.length) return json({ ok: false, error: "no_days_worked" }, 404);

      const brand = hex2rgb(sd?.brand_color ?? "#134C3F");
      // 1099 contractors must never see "timesheet" — use the LLC's own doc_noun.
      const docNoun = docNounOf(sd ?? {});
      const doc: any = new jsPDF({ unit: "mm", format: "letter" });
      header(doc, sd?.display_name ?? "", `Confirmed ${docNoun} - ${period_start} to ${period_end}`, brand);

      doc.setFontSize(11); doc.setFont("helvetica", "bold");
      doc.text(`${st?.first_name ?? ""} ${st?.last_name ?? ""}`.trim(), 14, 36);
      doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(110, 103, 89);
      doc.text([...new Set(cards.map((c: any) => facMap.get(c.facility_id)?.display_name ?? ""))].join("   "), 14, 41);
      doc.setTextColor(22, 48, 44);

      const byDate = new Map(cards.map((c: any) => [c.work_date, c]));
      const rows: any[] = [];
      const d0 = new Date(`${period_start}T12:00:00Z`), d1 = new Date(`${period_end}T12:00:00Z`);
      for (let d = new Date(d0); d <= d1; d.setUTCDate(d.getUTCDate() + 1)) {
        const k = d.toISOString().slice(0, 10);
        const c: any = byDate.get(k);
        rows.push(c
          ? [dayCell(k), facMap.get(c.facility_id)?.display_name ?? "", laT(c.clock_in), laT(c.clock_out),
             `${hhmm(c.break1_out)}-${hhmm(c.break1_in)}`, `${hhmm(c.break2_out)}-${hhmm(c.break2_in)}`,
             c.break3_out ? `${hhmm(c.break3_out)}-${hhmm(c.break3_in)}` : "",
             c.entry_source === "admin_manual" ? "Office entry" : "Signed"]
          : [dayCell(k), "", "", "", "", "", "", ""]);
      }

      table(doc, {
        startY: 46,
        head: [["Date", "Home", "Start", "End", "Break 1", "Break 2", "Break 3", "Status"]],
        body: rows,
        styles: { fontSize: 7.5, cellPadding: 1.8 },
        headStyles: { fillColor: [234, 241, 238], textColor: [19, 76, 63], fontStyle: "bold", fontSize: 7 },
        margin: { left: 14, right: 14 },
        didParseCell: (data: any) => { if (data.section === "body" && !data.row.raw[2]) data.cell.styles.textColor = [190, 186, 176]; },
      });
      let y = lastY(doc, 46 + rows.length * 5) + 6;

      const perHome = new Map<string, { home: string; days: number; rate: number }>();
      for (const c of cards) {
        const { data: sra } = await supabase.from("staff_role_assignment").select("pay_rate").eq("staff_id", staff_id).eq("facility_id", c.facility_id).eq("status", "active").maybeSingle();
        const rate = Number(sra?.pay_rate ?? st?.pay_rate ?? 0);
        if (!perHome.has(c.facility_id)) perHome.set(c.facility_id, { home: facMap.get(c.facility_id)?.display_name ?? "", days: 0, rate });
        perHome.get(c.facility_id)!.days += 1;
      }
      const payRows = [...perHome.values()].map((p) => [p.home, `${p.days}`, `$${p.rate.toFixed(2)}`, `$${(p.days * p.rate).toFixed(2)}`]);
      const total = [...perHome.values()].reduce((s, p) => s + p.days * p.rate, 0);
      payRows.push(["Total", `${cards.length}`, "", `$${total.toFixed(2)}`]);

      table(doc, {
        startY: y,
        head: [["Home", "Days", "Rate", "Amount"]],
        body: payRows,
        styles: { fontSize: 8, cellPadding: 2 },
        headStyles: { fillColor: [234, 241, 238], textColor: [19, 76, 63], fontStyle: "bold", fontSize: 7 },
        margin: { left: 14, right: 110 },
        didParseCell: (d: any) => { if (d.section === "body" && d.row.index === payRows.length - 1) d.cell.styles.fontStyle = "bold"; },
      });
      y = lastY(doc, y + payRows.length * 6) + 5;

      doc.setFillColor(251, 243, 228); doc.setDrawColor(227, 207, 163);
      doc.roundedRect(14, y, 182, 8, 1.5, 1.5, "FD");
      doc.setFontSize(8); doc.setFont("helvetica", "bold"); doc.setTextColor(122, 85, 24);
      doc.text(PAY_DISCLAIMER, 105, y + 5.3, { align: "center" });
      doc.setTextColor(22, 48, 44); y += 14;

      const sigLines = cards.filter((c: any) => c.signature_name).map((c: any) => `${dayCell(c.work_date)} - signed ${c.signature_name} - ${c.signed_at ? laStamp(c.signed_at) : ""}`);
      if (sigLines.length) {
        doc.setFont("helvetica", "bold"); doc.setFontSize(8); doc.setTextColor(22, 48, 44);
        doc.text("ELECTRONIC SIGNATURES ON FILE", 14, y); y += 4;
        doc.setFont("helvetica", "normal"); doc.setFontSize(7); doc.setTextColor(110, 103, 89);
        sigLines.slice(0, 16).forEach((l: string) => { doc.text(l, 14, y); y += 3.4; });
      }
      doc.setFontSize(7); doc.setTextColor(140, 134, 122);
      doc.text(`Record generated ${laStamp(new Date().toISOString())}`, 14, 265);

      const bytes = new Uint8Array(doc.output("arraybuffer"));
      const path = `period/${staff_id}/${llc_id}-${period_start}_${period_end}.pdf`;
      const up = await supabase.storage.from("timesheets").upload(path, bytes, { contentType: "application/pdf", upsert: true });
      if (up.error) return json({ ok: false, error: up.error.message }, 500);
      await supabase.from("timesheet_recap").update({ pdf_path: path }).eq("staff_id", staff_id).eq("llc_id", llc_id).eq("period_start", period_start).eq("period_end", period_end);
      const { data: signed } = await supabase.storage.from("timesheets").createSignedUrl(path, 60 * 60 * 24 * 7);
      return json({ ok: true, path, signed_url: signed?.signedUrl ?? null, days: cards.length, total,
        base64: wantBase64 ? doc.output("datauristring").split(",")[1] : undefined });
    }

    return json({ ok: false, error: "unknown_type" }, 400);
  } catch (e) {
    return json({ ok: false, error: String(e) }, 500);
  }
});
