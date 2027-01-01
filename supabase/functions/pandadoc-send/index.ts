/**
 * pandadoc-send (Supabase Edge Function) - sends a generated admission form to PandaDoc for e-signature.
 *
 *   base44.functions.invoke("pandadocSend", { action, source, document_id, recipients?, message?, resend? })
 *     action:  "preview" -> which signing spots the form has (per role), nothing sent
 *              "send"    -> puts PandaDoc signing fields on the Word file, uploads it, sends it
 *     source:  "resident" (resident_document row) | "lead" (lead_document row)
 *     recipients: { resident?, responsible_party?, administrator? } each { name, email }. A role with nobody typed gets no
 *                 fields: its spots stay blank lines.
 *   Every answer is HTTP 200 { success, error?, ... } so the message reaches the toast.
 *
 * WHO MAY CALL: the caller check shared with submit-wrap-packet (primary role app_manager, executive_director,
 * office_manager, accounting_manager or resident_services_coordinator), done before the body is read.
 * SECRET: PANDADOC_API_KEY (Supabase function secret; never in the repo). Missing -> a plain "not set up" answer.
 * The signed copy comes back through pandadoc-webhook. Status rows: public.esign_request (service role only).
 */
import { createClient } from "jsr:@supabase/supabase-js@2";
import PizZip from "https://esm.sh/pizzip@3.1.7";
import { authorizeWrapPacketCaller, NOT_ALLOWED_BODY } from "../_shared/wrapPacketAccess.ts";
import { ownStorageHost, parseOwnStorageObject } from "../_shared/wrapPacketGuards.ts";
import { addSigningTags, PANDADOC_ROLE } from "../_shared/pandadocFieldTags.ts";
import { requesterFromSender, REQUESTER_FALLBACK, addChoiceTags, addGapTags, blankStaffChoices, baaSigned, buildSignwellBody, buildSignwellPacketBody, packetFileName, providerForOwner, SIGNWELL_TEST_LAST_NAME, hideTagText, isLive, mapSignwellStatus, signwellFormat, SIGNWELL_API } from "../_shared/signwellSend.ts";
import { buildCreateData, cleanRecipients, mapStatus, nextStatus } from "../_shared/pandadocSend.ts";
import { SIGN_ORDER } from "../_shared/pandadocSend.ts";
import type { SignerRole } from "../_shared/admissionSignerSpots.ts";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: Record<string, unknown>) => new Response(JSON.stringify(b), { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const API = "https://api.pandadoc.com/public/v1";
const BUCKET = "resident-documents";

async function pd(key: string, path: string, init: RequestInit = {}) {
  const r = await fetch(`${API}${path}`, { ...init, headers: { Authorization: `API-Key ${key}`, ...(init.headers || {}) } });
  const text = await r.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 300) }; }
  return { ok: r.ok, status: r.status, body };
}
const pdError = (r: { status: number; body: any }) =>
  r.status === 401 ? "PandaDoc did not accept the API key. Check the PANDADOC_API_KEY secret."
  : r.status === 403 ? `PandaDoc refused: ${r.body?.detail || r.body?.info_message || "check the plan's usage limit, and that sandbox keys only send to your own email domain"}.`
  : `PandaDoc error ${r.status}: ${String(r.body?.detail || r.body?.info_message || r.body?.raw || "").slice(0, 200)}`;

async function sw(key: string, path: string, init: RequestInit = {}) {
  const r = await fetch(`${SIGNWELL_API}${path}`, { ...init, headers: { "X-Api-Key": key, Accept: "application/json", ...(init.headers || {}) } });
  const text = await r.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 300) }; }
  return { ok: r.ok, status: r.status, body };
}

/** Fields SignWell actually stored on a document, by type (read back, so a tag it did not recognise shows up as zero). */
const SW_FIELD_TYPES = ["initials", "signature", "checkbox", "date", "select", "text", "dropdown", "autofill_company", "autofill_email", "autofill_first_name", "autofill_last_name", "autofill_name", "autofill_phone", "autofill_title", "autofill_date_signed"];
async function swFieldTypes(key: string, id: string, showRaw = false): Promise<{ counts: Record<string, number>; raw: string }> {
  // SignWell may still be placing the tags for a moment after a draft is created, so look up to three times.
  let counts: Record<string, number> = {}, raw = "";
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((res) => setTimeout(res, 2500));
    const r = await sw(key, `/documents/${id}`);
    counts = {};
    const walk = (v: any) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") {
        if (typeof v.type === "string" && SW_FIELD_TYPES.includes(v.type)) counts[v.type] = (counts[v.type] || 0) + 1;
        else Object.values(v).forEach(walk);
      }
    };
    walk(r.body?.fields);
    // The detailed part is only for the made-up SignWellTest person (test mode): it can hold names once real people use this.
    raw = `http ${r.status}; doc status ${String(r.body?.status ?? "")}; error_message ${showRaw ? String(r.body?.error_message ?? "").slice(0, 200) : "(hidden)"}; keys ${Object.keys(r.body || {}).slice(0, 40).join(",")}` + (showRaw ? `; fields ${JSON.stringify(r.body?.fields ?? null).slice(0, 400)}` : "");
    if (Object.keys(counts).length) break;
  }
  return { counts, raw };
}
/**
 * Create the SignWell document and read its fields back. SignWell shows no fields on a DRAFT (not even signatures), so
 * drafts cannot be checked; the document is created for sending instead.
 * TEST documents (the made-up SignWellTest person only): create, read the stored fields, and if tick boxes were asked for
 * but none were stored, remove it and try the other tag spelling; if neither works, keep the last one and say so.
 * Every other document is created once with the default spelling and the field counts are only logged.
 */
async function swCreateChecked(key: string, build: (checkTag: string) => any) {
  const test = build("checkbox").test_mode === true;
  const tries = test ? ["checkbox", "check"] : ["checkbox"];
  let made: any = null, body: any = null;
  for (let i = 0; i < tries.length; i++) {
    body = { ...build(tries[i]), draft: false };
    made = await sw(key, "/documents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!made.ok || !made.body?.id) return { made, body };
    const wanted = (body.checkbox_groups || []).length;
    const got = await swFieldTypes(key, String(made.body.id), test).catch((e) => ({ counts: {} as Record<string, number>, raw: `read failed: ${String(e).slice(0, 120)}` }));
    console.log(`[pandadoc-send] signwell fields with "${tries[i]}" tags: ${JSON.stringify(got.counts)} (tick-box groups asked: ${wanted}) raw: ${got.raw}`);
    if (!test || !wanted || (got.counts.checkbox || 0) > 0) return { made, body };
    if (i === tries.length - 1) {
      console.log(`[pandadoc-send] kept test document ${made.body.id} with no tick boxes`);
      return { made: { ok: false, status: 422, body: { crm: "no_checkbox_fields" } }, body };
    }
    await sw(key, `/documents/${made.body.id}`, { method: "DELETE" });
  }
  return { made, body };
}
// TEMPORARY: until one SignWellTest document comes back with every field (tick boxes, notice text), only the made-up test person
// is sent; everyone else gets this message whatever SIGNWELL_BAA_SIGNED says. Lift by removing the two `!isTestOwner` checks.
const isTestOwner = (lastName: unknown) => String(lastName ?? "").trim().toLowerCase() === SIGNWELL_TEST_LAST_NAME;
const NO_ESIGN = "E-signature is not turned on yet for real residents. Print the form, have it signed, and upload the signed copy to the Documents tab.";
const swError = (r: { status: number; body: any }) =>
  r.body?.crm === "no_checkbox_fields" ? "SignWell did not create the accept/decline tick boxes for this test form. The test document was kept so support can look at it." :
  r.status === 401 || r.status === 403 ? "SignWell did not accept the API key. Check the SIGNWELL_API_KEY secret."
  : `SignWell error ${r.status}: ${String(r.body?.message || r.body?.error || r.body?.raw || JSON.stringify(r.body?.errors || "")).slice(0, 200)}`;

// "Check for signed copy": no webhook needed. Asks PandaDoc for the status of this person's requests, and for each one
// that is completed and not yet filed, downloads the signed PDF and files it as "Signed - <name>" on the resident / lead.
async function syncRequests(payload: any) {
  const residentId = String(payload?.resident_id ?? "");
  const leadId = String(payload?.lead_id ?? "");
  const ownerCol = UUID.test(residentId) ? "resident_id" : UUID.test(leadId) ? "lead_id" : "";
  if (!ownerCol) return json({ success: false, error: "resident_id or lead_id is required." });
  const key = Deno.env.get("PANDADOC_API_KEY") || "";
  const swKey = Deno.env.get("SIGNWELL_API_KEY") || "";
  const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: rows } = await supa.from("esign_request").select("*").eq(ownerCol, ownerCol === "resident_id" ? residentId : leadId).is("signed_document_id", null).limit(20);
  let filed = 0, updated = 0;
  const notes: string[] = [];
  for (const r of rows || []) {
    if (["declined", "expired", "voided"].includes(r.status)) continue;
    const isSw = r.provider === "signwell";
    if (isSw ? !swKey : !key) { notes.push(isSw ? "SignWell is not set up yet: the SIGNWELL_API_KEY secret is missing." : "PandaDoc is not set up yet: the PANDADOC_API_KEY secret is missing."); continue; }
    const s = isSw ? await sw(swKey, `/documents/${r.provider_document_id}`) : await pd(key, `/documents/${r.provider_document_id}`);
    if (!s.ok) { notes.push(isSw ? swError(s) : pdError(s)); continue; }
    const next = nextStatus(r.status, isSw ? mapSignwellStatus(s.body?.status) : mapStatus(s.body?.status));
    const now = new Date().toISOString();
    if (next !== r.status) { await supa.from("esign_request").update({ status: next, last_event_at: now, ...(next === "completed" ? { completed_at: now } : {}) }).eq("id", r.id); updated++; }
    if (next !== "completed") continue;
    let pdf: Uint8Array | null = null;
    if (isSw) {
      const d = await fetch(`${SIGNWELL_API}/documents/${r.provider_document_id}/completed_pdf`, { headers: { "X-Api-Key": swKey } });
      if (d.ok) { const b = new Uint8Array(await d.arrayBuffer()); if (b.length > 4 && b[0] === 0x25 && b[1] === 0x50) pdf = b; }
    } else for (const path of [`/documents/${r.provider_document_id}/download-protected`, `/documents/${r.provider_document_id}/download`]) {
      const d = await fetch(`${API}${path}`, { headers: { Authorization: `API-Key ${key}` } });
      if (d.ok && (d.headers.get("content-type") || "").includes("pdf")) { pdf = new Uint8Array(await d.arrayBuffer()); break; }
    }
    if (!pdf) { notes.push("The signed copy is not ready to download yet. Try again in a minute."); continue; }
    const owner = r.resident_id || r.lead_id;
    const objPath = `${owner}/esign-signed-${Date.now()}-${String(r.document_name).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80)}.pdf`;
    const up = await supa.storage.from(BUCKET).upload(objPath, pdf, { contentType: "application/pdf", upsert: false });
    if (up.error) { notes.push(`Could not store the signed copy: ${up.error.message}`); continue; }
    const fileUrl = supa.storage.from(BUCKET).getPublicUrl(objPath).data.publicUrl;
    const table = r.source_kind === "resident" ? "resident_document" : "lead_document";
    const { data: src } = await supa.from(r.from_generated ? "generated_form" : table).select("document_type").eq("id", r.source_document_id).maybeSingle();
    const docRow: Record<string, unknown> = {
      document_type: src?.document_type || "other", document_name: `Signed - ${r.document_name}`, file_url: fileUrl, uploaded_at: now,
      ...(r.resident_id ? { resident_id: r.resident_id } : { lead_id: r.lead_id, storage_path: objPath }),
    };
    const ins = await supa.from(table).insert(docRow).select("id").single();
    if (ins.error) { notes.push(`Could not record the signed copy: ${ins.error.message}`); continue; }
    await supa.from("esign_request").update({ status: "completed", completed_at: r.completed_at || now, last_event_at: now, signed_document_id: ins.data.id, signed_file_url: fileUrl, error: null }).eq("id", r.id);
    filed++;
  }
  return json({ success: true, filed, updated, checked: (rows || []).length, note: notes[0] || null });
}

// Who SignWell shows as the sender. "ssc" = Sacramento Senior Care itself (recuperative program papers); otherwise a company
// (llc_id) from llc_sender. Suggested from the record, and staff can pick any of them before sending.
const SSC_ID = "ssc";
const SSC_EMAIL = "residentservices@inbox.sacseniorcarecrm.com";
async function senderChoices(supa: any) {
  const { data } = await supa.from("llc_sender").select("llc_id,display_name,general_local_parts,from_address").eq("is_active", true).order("display_name");
  const list = [{ id: SSC_ID, label: REQUESTER_FALLBACK, email: SSC_EMAIL }];
  for (const r of data || []) {
    const req = requesterFromSender(r as any);
    if (req.name && req.name !== REQUESTER_FALLBACK) list.push({ id: String((r as any).llc_id), label: req.name, email: req.email || "" });
  }
  return list;
}
// By DOCUMENT, not by payer: a recuperative program paper is sent by Sacramento Senior Care; every admission form (the
// LIC 604 included, even for a recuperative resident) is sent by the home's company. No recuperative program form exists
// in the generator yet, so today this always answers the home's company (Sacramento Senior Care when there is no home).
const isRecupProgramDoc = (hint: unknown) => /recup/i.test(String(hint ?? ""));
async function suggestedSender(supa: any, source: string, ownerId: string, choices: { id: string }[], hints: unknown[] = []) {
  try {
    if (hints.some(isRecupProgramDoc)) return SSC_ID;
    const isResident = source === "resident";
    const col = isResident ? "assigned_facility_id" : "target_facility_id";
    const { data: o } = await supa.from(isResident ? "resident" : "lead").select(col).eq("id", ownerId).maybeSingle();
    const fid = (o as any)?.[col];
    if (!fid) return SSC_ID;
    const { data: f } = await supa.from("facility").select("llc_id").eq("id", fid).maybeSingle();
    return f?.llc_id && choices.some((c) => c.id === f.llc_id) ? String(f.llc_id) : SSC_ID;
  } catch { return SSC_ID; }
}
async function requesterFor(supa: any, source: string, ownerId: string, chosen?: unknown, hints: unknown[] = []) {
  const choices = await senderChoices(supa);
  const want = String(chosen ?? "");
  const id = choices.some((c) => c.id === want) ? want : await suggestedSender(supa, source, ownerId, choices, hints);
  const c = choices.find((x) => x.id === id) || choices[0];
  return { name: c.label, ...(c.email ? { email: c.email } : {}) };
}
async function senderInfo(supa: any, source: string, ownerId: string, hints: unknown[] = []) {
  const senders = await senderChoices(supa);
  return { senders, suggested_sender: await suggestedSender(supa, source, ownerId, senders, hints) };
}

// Whole packet in ONE SignWell request: several generated forms (document_ids) become one document, one signing email per
// signer. SignWell only (PandaDoc takes one file per request); same SignWellTest / agreement guard as a single form.
async function packetAction(action: "preview" | "send", payload: any, userId: string) {
  const source = String(payload?.source ?? "");
  if (source !== "resident" && source !== "lead") return json({ success: false, error: "Unknown source." });
  const ids: string[] = Array.isArray(payload?.document_ids) ? [...new Set<string>(payload.document_ids.map((x: unknown) => String(x)))] : [];
  if (ids.length < 1 || ids.length > 12 || !ids.every((i) => UUID.test(i))) return json({ success: false, error: "Pick the forms to send." });
  const url = Deno.env.get("SUPABASE_URL")!;
  const supa = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const ownerCol = source === "resident" ? "resident_id" : "lead_id";
  const { data: found, error: rowsErr } = await supa.from("generated_form").select("*").in("id", ids);
  if (rowsErr || !found || found.length !== ids.length) return json({ success: false, error: "One of the forms was not found. Generate it again." });
  const rows = ids.map((i) => found.find((r: any) => r.id === i)!);
  const ownerId = String(rows[0][ownerCol] ?? "");
  if (!UUID.test(ownerId) || rows.some((r: any) => String(r[ownerCol] ?? "") !== ownerId)) return json({ success: false, error: "These forms do not all belong to the same person." });
  const ownerRow = await supa.from(source === "resident" ? "resident" : "lead").select("last_name").eq("id", ownerId).maybeSingle();
  const provider = providerForOwner(Deno.env.get("ESIGN_PROVIDER"), Deno.env.get("SIGNWELL_BAA_SIGNED"), (ownerRow.data as { last_name?: string } | null)?.last_name);
  if (provider !== "signwell" || !isTestOwner((ownerRow.data as { last_name?: string } | null)?.last_name)) return json({ success: false, error: NO_ESIGN });
  const key = Deno.env.get("SIGNWELL_API_KEY");
  if (!key) return json({ success: false, error: "SignWell is not set up yet: the SIGNWELL_API_KEY secret is missing." });

  const files: { row: any; zip: any; xml: string }[] = [];
  for (const row of rows) {
    const obj = parseOwnStorageObject(row.file_url, ownStorageHost(url));
    if (!obj || obj.bucket !== BUCKET || !/\.docx$/i.test(obj.path)) return json({ success: false, error: `${row.document_name || "A form"} is not a generated Word form (.docx).` });
    const dl = await supa.storage.from(BUCKET).download(obj.path);
    if (dl.error || !dl.data) return json({ success: false, error: `Could not read ${row.document_name || "a form"}.` });
    const zip = new PizZip(new Uint8Array(await dl.data.arrayBuffer()));
    const xml = zip.file("word/document.xml")?.asText();
    if (!xml) return json({ success: false, error: `${row.document_name || "A form"} looks damaged.` });
    files.push({ row, zip, xml });
  }
  const present = SIGN_ORDER.filter((r) => files.some((f) => addSigningTags(f.xml, { resident: true, responsible_party: true, administrator: true }).tags.some((t) => t.role === r)));
  const spots: Record<string, string[]> = {};
  for (const r of present) spots[r] = files.flatMap((f) => addSigningTags(f.xml, { resident: true, responsible_party: true, administrator: true }).tags.filter((t) => t.role === r).map((t) => t.kind));
  const packetName = String(payload?.packet_name || "").replace(/\s+/g, " ").trim().slice(0, 120) || "Admission packet";
  if (action === "preview") return json({ success: true, ...(await senderInfo(supa, source, ownerId, rows.map((r: any) => r.form ?? r.document_type ?? r.document_name))), document_name: packetName, forms: rows.map((r: any) => String(r.document_name || "Form")), roles_present: present, spots, choices: files.reduce((n, f) => n + addChoiceTags(f.xml, [{ role: "resident", name: "x", email: "x@x.x" } as any]).groups.length, 0), blank_staff_choices: files.flatMap((f) => blankStaffChoices(f.xml).map((c) => `${String(f.row.document_name || "Form")}: ${c}`)) });
  if (present.length === 0) return json({ success: false, error: "These forms have no signature spots to sign." });

  const cleaned = cleanRecipients(payload?.recipients);
  if (!cleaned.ok) return json({ success: false, error: cleaned.error });
  const unused = cleaned.recipients.filter((r) => !present.includes(r.role));
  if (unused.length) return json({ success: false, error: `These forms have no signing spot for the ${unused[0].role.replace("_", " ")}.` });
  const { data: open } = await supa.from("esign_request").select("id").in("source_document_id", ids).in("status", ["sent", "viewed", "waiting_approval"]).limit(1);
  if (open && open.length && payload?.resend !== true) return json({ success: false, error: "One of these forms was already sent and is waiting for signatures.", already_sent: true });

  const assigned: Partial<Record<SignerRole, boolean>> = {};
  for (const r of cleaned.recipients) assigned[r.role] = true;
  const fmt = signwellFormat(cleaned.recipients);
  const checkboxGroups: any[] = [];
  const finalXml: string[] = [];
  files.forEach((f, i) => {
    const tagged = addSigningTags(f.xml, assigned, fmt);
    const choices = addChoiceTags(tagged.xml, cleaned.recipients, `f${i + 1}`);
    const gaps = addGapTags(choices.xml, cleaned.recipients, `f${i + 1}`);
    checkboxGroups.push(...choices.groups, ...gaps.groups);
    finalXml.push(hideTagText(gaps.xml));
  });
  const encode = (checkTag: string) => files.map((f, i) => {
    f.zip.file("word/document.xml", finalXml[i].split("{{checkbox:").join(`{{${checkTag}:`));
    const bytes = f.zip.generate({ type: "uint8array" }) as Uint8Array;
    return { name: packetFileName(i, String(f.row.document_name || f.row.form || "form")), base64: btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")) };
  });
  const requester = await requesterFor(supa, source, ownerId, payload?.sender, rows.map((r: any) => r.form ?? r.document_type ?? r.document_name));
  const { made, body } = await swCreateChecked(key, (checkTag) => buildSignwellPacketBody(packetName, encode(checkTag), cleaned.recipients,
    { testMode: !(isLive(Deno.env.get("SIGNWELL_LIVE")) && baaSigned(Deno.env.get("SIGNWELL_BAA_SIGNED"))), message: String(payload?.message || "Please review and sign these documents. Thank you."), metadata: { crm_source: source, crm_document_ids: ids.join(",") }, checkboxGroups, requester }));
  if (!made.ok || !made.body?.id) return json({ success: false, error: swError(made) });
  const swId = String(made.body.id);
  const ins = await supa.from("esign_request").insert({
    provider: "signwell", provider_document_id: swId, source_kind: source, source_document_id: ids[0], from_generated: true,
    document_name: packetName, status: "sent", recipients: cleaned.recipients, sent_by: userId, [ownerCol]: ownerId,
  });
  if (ins.error) {
    console.error("[pandadoc-send] packet record failed", ins.error.message);
    return json({ success: true, sent: true, record_error: "Sent, but the CRM could not record it. Do not send it again.", provider_document_id: swId, forms: ids.length });
  }
  return json({ success: true, sent: true, provider: "signwell", test_mode: body.test_mode, provider_document_id: swId, forms: ids.length });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const access = await authorizeWrapPacketCaller({
    authHeader: req.headers.get("Authorization"),
    userClientFor: (token) => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } }) as any,
  });
  if (!access.ok) {
    console.warn(`[pandadoc-send] refused: ${access.reason}`);
    return json({ ...NOT_ALLOWED_BODY, error: "Not allowed. Your login cannot send documents for signature." });
  }
  try {
    const payload = await req.json().catch(() => ({}));
    const action = String(payload?.action ?? "");
    const source = String(payload?.source ?? "");
    const docId = String(payload?.document_id ?? "");
    if (action === "sync") return await syncRequests(payload);
    if ((action === "preview" || action === "send") && Array.isArray(payload?.document_ids)) return await packetAction(action, payload, access.userId);
    if (action !== "preview" && action !== "send") return json({ success: false, error: "Unknown action." });
    if (source !== "resident" && source !== "lead") return json({ success: false, error: "Unknown source." });
    if (!UUID.test(docId)) return json({ success: false, error: "document_id is required." });

    const url = Deno.env.get("SUPABASE_URL")!;
    const supa = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // 1. The document row, and the Word file it points to (this project's own bucket only).
    // generated: true = the form sits in public.generated_form (the Document Generator), not in Documents.
    const generated = payload?.generated === true;
    const table = generated ? "generated_form" : source === "resident" ? "resident_document" : "lead_document";
    const { data: row, error: rowErr } = await supa.from(table).select("*").eq("id", docId).maybeSingle();
    if (rowErr || !row) return json({ success: false, error: "Document not found." });
    const obj = parseOwnStorageObject(row.file_url, ownStorageHost(url));
    if (!obj || obj.bucket !== BUCKET || !/\.docx$/i.test(obj.path)) {
      return json({ success: false, error: "Only a generated Word form (.docx) can be sent for signature." });
    }
    const dl = await supa.storage.from(BUCKET).download(obj.path);
    if (dl.error || !dl.data) return json({ success: false, error: "Could not read the document file." });
    const zip = new PizZip(new Uint8Array(await dl.data.arrayBuffer()));
    const xml = zip.file("word/document.xml")?.asText();
    if (!xml) return json({ success: false, error: "The Word file looks damaged." });

    // 2. Which roles have signing spots on this form.
    const all = addSigningTags(xml, { resident: true, responsible_party: true, administrator: true });
    const present = SIGN_ORDER.filter((r) => all.tags.some((t) => t.role === r));
    const spots = Object.fromEntries(present.map((r) => [r, all.tags.filter((t) => t.role === r).map((t) => t.kind)]));
    const docName = String(row.document_name || "Admission form");
    if (action === "preview") return json({ success: true, ...(await senderInfo(supa, source, String(row[source === "resident" ? "resident_id" : "lead_id"] ?? ""), [row.form, row.document_type, row.document_name])), document_name: docName, roles_present: present, spots, choices: addChoiceTags(xml, [{ role: "resident", name: "x", email: "x@x.x" }]).groups.length, blank_staff_choices: blankStaffChoices(xml) });
    if (present.length === 0) return json({ success: false, error: "This form has no signature spots to sign." });

    // 3. Recipients, and the key.
    const cleaned = cleanRecipients(payload?.recipients);
    if (!cleaned.ok) return json({ success: false, error: cleaned.error });
    const unused = cleaned.recipients.filter((r) => !present.includes(r.role));
    if (unused.length) return json({ success: false, error: `This form has no signing spot for the ${unused[0].role.replace("_", " ")}.` });
    // SignWell only for the made-up test record until the agreement is signed (SIGNWELL_BAA_SIGNED=on); everything else stays on PandaDoc.
    const ownerTable = source === "resident" ? "resident" : "lead";
    const ownerRow = await supa.from(ownerTable).select("last_name").eq("id", String(row[source === "resident" ? "resident_id" : "lead_id"] ?? "")).maybeSingle();
    const provider = providerForOwner(Deno.env.get("ESIGN_PROVIDER"), Deno.env.get("SIGNWELL_BAA_SIGNED"), (ownerRow.data as { last_name?: string } | null)?.last_name);
    // PandaDoc was cancelled (2027-01-01): a real record with no signed SignWell agreement sends nothing.
    if (provider !== "signwell" || !isTestOwner((ownerRow.data as { last_name?: string } | null)?.last_name)) return json({ success: false, error: NO_ESIGN });
    const key = Deno.env.get("SIGNWELL_API_KEY");
    if (!key) return json({ success: false, error: "SignWell is not set up yet: the SIGNWELL_API_KEY secret is missing." });

    // 4. One open request per document.
    const ownerCol = source === "resident" ? "resident_id" : "lead_id";
    const { data: open } = await supa.from("esign_request").select("id,status").eq("source_document_id", docId).in("status", ["sent", "viewed", "waiting_approval"]).limit(1);
    if (open && open.length && payload?.resend !== true) {
      return json({ success: false, error: "This document was already sent and is waiting for signatures.", already_sent: true });
    }

    // 5. Put the tags on the Word file for the people who sign, and upload to PandaDoc.
    const assigned: Partial<Record<SignerRole, boolean>> = {};
    for (const r of cleaned.recipients) assigned[r.role] = true;
    const tagged = addSigningTags(xml, assigned, provider === "signwell" ? signwellFormat(cleaned.recipients) : undefined);
    const choices = provider === "signwell" ? addChoiceTags(tagged.xml, cleaned.recipients) : { xml: tagged.xml, groups: [] as any[] };
    const gaps = provider === "signwell" ? addGapTags(choices.xml, cleaned.recipients) : { xml: choices.xml, groups: [] as any[], texts: 0 };
    choices.groups.push(...gaps.groups);
    zip.file("word/document.xml", provider === "signwell" ? hideTagText(gaps.xml) : tagged.xml);
    const bytes = zip.generate({ type: "uint8array" }) as Uint8Array;
    if (provider === "signwell") {
      // One document, one Word file (a 90-page packet is still well under 1 MB as Word). Without SIGNWELL_LIVE=on it is a free test document.
      const b64 = (xmlText: string) => { zip.file("word/document.xml", xmlText); return btoa(Array.from(zip.generate({ type: "uint8array" }) as Uint8Array, (x) => String.fromCharCode(x)).join("")); };
      const finalSingle = hideTagText(gaps.xml);
      const requester1 = await requesterFor(supa, source, String(row[ownerCol] ?? ""), payload?.sender, [row.form, row.document_type, row.document_name]);
      const { made, body } = await swCreateChecked(key, (checkTag) => buildSignwellBody(docName, `${docId}.docx`, b64(finalSingle.split("{{checkbox:").join(`{{${checkTag}:`)), cleaned.recipients,
        { testMode: !(isLive(Deno.env.get("SIGNWELL_LIVE")) && baaSigned(Deno.env.get("SIGNWELL_BAA_SIGNED"))), message: String(payload?.message || "Please review and sign this document. Thank you."), metadata: { crm_source: source, crm_document_id: docId }, checkboxGroups: choices.groups, requester: requester1 }));
      if (!made.ok || !made.body?.id) return json({ success: false, error: swError(made) });
      const swId = String(made.body.id);
      const ownerId2 = String(row[ownerCol] ?? "");
      const rec2 = { provider: "signwell", provider_document_id: swId, source_kind: source, source_document_id: docId, from_generated: generated, document_name: docName,
        status: "sent", recipients: cleaned.recipients, sent_by: access.userId, [ownerCol]: ownerId2 };
      const ins2 = await supa.from("esign_request").insert(rec2);
      if (ins2.error) {
        console.error("[pandadoc-send] record failed", ins2.error.message);
        return json({ success: true, sent: true, record_error: "Sent, but the CRM could not record it. Do not send it again.", provider_document_id: swId, tags: tagged.tags.length });
      }
      return json({ success: true, sent: true, provider: "signwell", test_mode: body.test_mode, provider_document_id: swId, tags: tagged.tags.length });
    }
    const data = buildCreateData(docName, cleaned.recipients, { crm_source: source, crm_document_id: docId });
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), `${docId}.docx`);
    form.append("data", JSON.stringify(data));
    const created = await pd(key, "/documents?upload", { method: "POST", body: form });
    if (!created.ok || !created.body?.id) return json({ success: false, error: pdError(created) });
    const pdId = String(created.body.id);

    // 6. Wait for draft (PandaDoc builds the document first), then send.
    let status = "";
    for (let i = 0; i < 25; i++) {
      const s = await pd(key, `/documents/${pdId}`);
      if (!s.ok) return json({ success: false, error: pdError(s), provider_document_id: pdId });
      status = String(s.body?.status || "");
      if (status === "document.draft") break;
      if (status === "document.error") return json({ success: false, error: "PandaDoc could not read this file.", provider_document_id: pdId });
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (status !== "document.draft") return json({ success: false, error: "PandaDoc is still preparing the document. Try again in a minute.", provider_document_id: pdId });
    const sendBody = { subject: `Please review and sign: ${docName}`.slice(0, 200), message: String(payload?.message || "Please review and sign this document. Thank you.").slice(0, 1000), silent: false };
    const sent = await pd(key, `/documents/${pdId}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sendBody) });
    if (!sent.ok) return json({ success: false, error: pdError(sent), provider_document_id: pdId });

    // 7. Record it. If this fails the document IS out, so say so.
    const ownerId = String(row[ownerCol] ?? "");
    const rec = {
      provider_document_id: pdId, source_kind: source, source_document_id: docId, from_generated: generated, document_name: docName,
      status: "sent", recipients: cleaned.recipients, sent_by: access.userId, [ownerCol]: ownerId,
    };
    const { error: insErr } = await supa.from("esign_request").insert(rec);
    if (insErr) {
      console.error("[pandadoc-send] record failed", insErr.message);
      return json({ success: true, sent: true, record_error: "Sent, but the CRM could not record it. Do not send it again.", provider_document_id: pdId, tags: tagged.tags.length });
    }
    return json({ success: true, sent: true, provider_document_id: pdId, tags: tagged.tags.length, roles: cleaned.recipients.map((r) => PANDADOC_ROLE[r.role]) });
  } catch (e) {
    console.error("[pandadoc-send]", (e as Error)?.message);
    return json({ success: false, error: `Unexpected error: ${(e as Error)?.message || String(e)}` });
  }
});
