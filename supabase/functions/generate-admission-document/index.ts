/**
 * generate-admission-document (Supabase Edge Function) — Admission Packet
 * Generator, piece 2b.
 *
 * Fills versioned DOCX merge templates (public.document_template) for a selected
 * resident, saves each filled DOCX to the `resident-documents` bucket, and
 * records a public.resident_document row per form. Supports all five admission
 * forms and a Full Admissions Packet (all five in one call):
 *   lic_604             -> resident_document.document_type 'lic_604a'   (variant: derived)
 *   admissions_addendum -> 'admission_agreement_addendum'               (variant: derived)
 *   fee_schedule        -> 'optional_fees_and_services'                 (variant: derived)
 *   rate_disclosure     -> 'rate_change_addendum'                       (variant: derived)
 *   house_rules         -> 'house_rules'                                (variant: ALWAYS 'shared')
 *
 * Invoked from the React app directly via supabase.functions.invoke (NOT the
 * base44 strangler dispatcher), from
 *   src/components/documents/AdmissionAgreement604Generator.jsx
 *
 *   supabase.functions.invoke("generate-admission-document", {
 *     body: { resident_id, forms: ["lic_604", ...], replace_confirmed?, replace_reason?, uploaded_by? }
 *   })
 *
 * WHY AN EDGE FUNCTION (not an RPC): it must (a) read the PRIVATE
 * `document-templates` bucket, (b) run docxtemplater (JS) to fill the DOCX, and
 * (c) upload bytes + insert with the service role. A Postgres RPC can do none of
 * those. Runs with the service role, so it reads the private template bucket and
 * bypasses RLS for the insert (writes are backend-only by design).
 *
 * Auth/secrets (auto-injected into the Edge runtime):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — service role for all DB + Storage.
 *
 * VARIANT DERIVATION (see PR description for the full rationale + caveats):
 *   private_pay  — the resident's ONLY active billing profiles resolve to a
 *                  private-pay payer alias (Private Pay Full or Resident's
 *                  Portion) and there is NO active program payer.
 *   program_funded — any active program payer (MasterCare/ASC/Alta/Kaiser/…),
 *                    or the payer can't be resolved (low confidence — the UI
 *                    surfaces the guess for the operator to confirm before use).
 *   House Rules ignores the derived variant and always uses the 'shared' template.
 *   The response always returns { variant, variant_reason, variant_confidence }.
 *
 * REPLACE GUARD is PACKET-AWARE: every requested form is checked for an existing
 * current doc BEFORE anything is generated; if any exist and replace wasn't
 * confirmed, the function returns the full existing_forms[] list and generates
 * nothing.
 *
 * CONTRACT
 * LEAD MODE (added 2026-12-15): send { lead_id } instead of resident_id. The caller must pass
 * public.can_access_pipeline() (asked of the database with the caller's token). The packet is filled from the
 * lead card (home = target_facility_id, required; DOB; admission/effective date = expected_move_in_date; variant
 * from the lead's Primary + Secondary Payer) and saved as lead_document rows under <lead_id>/ in the
 * resident-documents bucket, so the carry-over at conversion copies them to the resident. Rules:
 * supabase/functions/_shared/leadAdmissionPacket.ts. Called from src/components/leads/LeadAdmissionPacketCard.jsx.
 *
 *   Request  : { resident_id: uuid, forms?: string[], preview?: bool,
 *                replace_confirmed?: bool, replace_reason?: string, uploaded_by?: string }
 *   Response : {
 *     success, variant, variant_reason, variant_confidence,
 *     // convenience fields pointing at the FIRST generated form (back-compat):
 *     file_url?, resident_document_id?, document_type?,
 *     // per-form breakdown:
 *     results?: [{ form, status:'generated'|'error'|'skipped', document_type?,
 *                  file_url?, resident_document_id?, error? }],
 *     // OR, when any requested form already has a current doc and replace
 *     // wasn't confirmed (nothing generated):
 *     requires_replace_confirmation?: true,
 *     existing_forms?: [{ form, document_type, label, document_name, file_url, uploaded_at }],
 *     error?: string,
 *   }
 *   Every response is HTTP 200 with a `success` flag so
 *   supabase.functions.invoke never raises a generic FunctionsHttpError and the
 *   specific message reaches the operator's toast.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import PizZip from "https://esm.sh/pizzip@3.1.7";
import Docxtemplater from "https://esm.sh/docxtemplater@3.50.0";
import { applySignatureNames } from "../_shared/admissionSignatureNames.ts";
import { applyRateForm, validateRateForm, type RateFormInput, type RateVariant } from "../_shared/rateForm.ts";
import {
  deriveLeadVariant,
  leadAsSubject,
  leadDocumentPath,
  leadPacketBlocker,
  type LeadRow,
} from "../_shared/leadAdmissionPacket.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const TEMPLATE_BUCKET_DEFAULT = "document-templates";
const OUTPUT_BUCKET = "resident-documents";

// Private-pay payer canonicals (mirrors src/lib/payerCanonical.js — Deno cannot
// import from src/). PP_FULL = Private Pay (Full); PP_RESIDENT = Private Pay
// (Resident's Portion). Both are "the resident self-pays"; neither is a program.
const PP_FULL = "private_pay_full_private_pay";
const PP_RESIDENT = "private_pay";
const isPrivateCanon = (c: string) => c === PP_FULL || c === PP_RESIDENT;
const isCharityCanon = (c: string) => c.includes("charity");

// PDFs / legal docs use the clean facility name — strip the internal UI-only
// "#NN " prefix (CLAUDE.md rule 8). Only a TRUE leading "#<digits> " prefix
// (hash, digits, at least one space) is removed; names that legitimately contain
// "#" elsewhere are left untouched. e.g. "#13 Golden Heritage Senior Care" ->
// "Golden Heritage Senior Care"; "Legacy Lane Senior Living" -> unchanged.
const cleanFacilityName = (n: string | null | undefined) =>
  String(n || "").replace(/^#\d+\s+/, "").trim();

// Best-effort split of a single free-text US address into street / city_state /
// zip. Falls back to putting the whole thing in `street` (city_state/zip blank)
// when it can't parse — never throws, so unresolved parts render blank.
function splitAddress(addr: string | null | undefined) {
  const s = String(addr || "").trim();
  if (!s) return { street: "", city_state: "", zip: "" };
  const zipM = s.match(/(\d{5})(-\d{4})?\s*$/);
  const zip = zipM ? zipM[1] : "";
  const rest = (zipM ? s.slice(0, zipM.index).trim() : s).replace(/,\s*$/, "");
  const parts = rest.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return { street: parts[0], city_state: parts.slice(1).join(", "), zip };
  }
  return { street: rest, city_state: "", zip };
}

const residentFullName = (r: Record<string, unknown>) =>
  [r.first_name, r.middle_name, r.last_name]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ")
    .trim() || "Resident";

const safeName = (s: string) => s.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "Resident";

const todayISODate = () => new Date().toISOString().slice(0, 10);
// Pacific calendar date (CLAUDE.md rule 10); used by the lead path.
const todayLA = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());

// Format a Postgres `date` ('YYYY-MM-DD') as MM/DD/YYYY with NO timezone shift
// (parse the date parts directly — never `new Date('YYYY-MM-DD')`, which is UTC
// midnight and can roll back a day in local time). Returns '' for null/blank/
// unparseable input, so an absent DOB / admission date renders blank.
function fmtDateMDY(d: unknown): string {
  const s = String(d || "").trim();
  if (!s) return "";
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[2]}/${m[3]}/${m[1]}`;
  return "";
}

type Supa = ReturnType<typeof createClient>;

// Derive the packet variant from the resident's ACTIVE billing profiles.
// Returns { variant, reason, confidence, active_payers }.
async function deriveVariant(supa: Supa, residentId: string) {
  const { data: profiles, error } = await supa
    .from("billing_profile")
    .select("id, payer_alias_id, status, is_primary, is_soft_deleted, payer_name")
    .eq("resident_id", residentId);
  if (error) throw error;

  const active = (profiles || []).filter(
    (p) => p.status === "active" && p.is_soft_deleted !== true,
  );
  if (active.length === 0) {
    return {
      variant: "program_funded",
      reason: "No active billing profile on file — defaulted to Program-Funded. Please confirm before use.",
      confidence: "low",
      active_payers: [] as string[],
    };
  }

  // Resolve each active profile's payer alias canonical.
  const aliasIds = [...new Set(active.map((p) => p.payer_alias_id).filter(Boolean))] as string[];
  const aliasById: Record<string, { canonical: string; alias: string }> = {};
  if (aliasIds.length) {
    const { data: aliases, error: aErr } = await supa
      .from("payer_alias")
      .select("id, canonical, alias")
      .in("id", aliasIds);
    if (aErr) throw aErr;
    for (const a of aliases || []) {
      aliasById[a.id] = {
        canonical: String(a.canonical || "").toLowerCase(),
        alias: String(a.alias || ""),
      };
    }
  }

  const missingAlias = active.some((p) => !p.payer_alias_id || !aliasById[p.payer_alias_id as string]);
  const canons = active
    .map((p) => (p.payer_alias_id ? aliasById[p.payer_alias_id as string]?.canonical : ""))
    .filter(Boolean) as string[];
  const labels = active
    .map((p) => (p.payer_alias_id ? aliasById[p.payer_alias_id as string]?.alias : "") || String(p.payer_name || ""))
    .filter(Boolean);

  const programCanons = canons.filter((c) => !isPrivateCanon(c) && !isCharityCanon(c));
  const privateCanons = canons.filter((c) => isPrivateCanon(c));

  if (programCanons.length > 0) {
    return {
      variant: "program_funded",
      reason: `Active program payer(s): ${labels.join(", ") || programCanons.join(", ")}.`,
      confidence: missingAlias ? "low" : "high",
      active_payers: labels,
    };
  }
  if (privateCanons.length > 0 && !missingAlias) {
    return {
      variant: "private_pay",
      reason: `Only private-pay payer(s) active (${labels.join(", ") || privateCanons.join(", ")}); no program payer.`,
      confidence: "high",
      active_payers: labels,
    };
  }
  // Active profiles exist but no alias resolved (legacy rows missing
  // payer_alias_id) — can't derive reliably.
  return {
    variant: "program_funded",
    reason: "Active billing profile(s) present but the payer alias could not be resolved — defaulted to Program-Funded. Please confirm.",
    confidence: "low",
    active_payers: labels,
  };
}

// Build the merge-token object for the LIC 604 from the FACILITY only.
//
// Owner rule: licensee block mirrors facility info; real licensee names must
// never appear on a 604. The "Name of Licensee" sub-block in Section 1 is
// therefore filled with the SAME facility values as the facility block at the
// top of Section 1 — the llc table (which holds the real licensee person name)
// is intentionally NOT read here, so no code path can write llc.licensee to the
// document.
//
// Any field that can't be resolved is left as "" (docxtemplater nullGetter also
// blanks anything we miss).
function buildLic604Tokens(
  resident: Record<string, unknown>,
  facility: Record<string, unknown> | null,
) {
  const fac = facility || {};
  // Parse facility.address ("street, city, ST zip") ONCE and reuse for BOTH the
  // facility_* and licensee_* tokens.
  const facAddr = splitAddress(fac.address as string);
  const facilityName = cleanFacilityName(fac.name as string);
  const facilityStreet = facAddr.street || String(fac.address || "");
  const facilityPhone = String(fac.phone || "");
  return {
    resident_name: residentFullName(resident),
    facility_name: facilityName,
    facility_license_number: String(fac.care_home_license_number || ""),
    facility_phone: facilityPhone,
    facility_address: facilityStreet,
    facility_city_state: facAddr.city_state,
    facility_zip: facAddr.zip,
    // Licensee block MIRRORS the facility info above (owner rule — never the
    // real licensee name from the llc table).
    licensee_name: facilityName,
    licensee_phone: facilityPhone,
    licensee_mailing_address: facilityStreet,
    licensee_city_state: facAddr.city_state,
    licensee_zip: facAddr.zip,
    // Payment/remit address = the facility's physical address on file.
    facility_payment_address: String(fac.address || ""),
    // Auto-filled dates (piece 2b): DOB + Date of Admission. These require the
    // revised 604 templates that contain {{resident_dob}} / {{admission_date}}.
    resident_dob: fmtDateMDY(resident.date_of_birth),
    admission_date: fmtDateMDY(resident.move_in_date),
  };
}

// Merge tokens for the four non-604 forms (Addendum, Fee Schedule, Rate
// Disclosure, House Rules). Their templates contain only {{resident_name}},
// {{facility_name}}, {{effective_date}} — effective_date = the resident's
// move-in date (blank if not set).
function buildCommonTokens(
  resident: Record<string, unknown>,
  facility: Record<string, unknown> | null,
) {
  const fac = facility || {};
  return {
    resident_name: residentFullName(resident),
    facility_name: cleanFacilityName(fac.name as string),
    effective_date: fmtDateMDY(resident.move_in_date),
  };
}

// Per-form handler registry. Adding a form = add an entry here + a token builder;
// the generation loop stays unchanged.
//
// variant_source controls how the document_template row is looked up:
//   'derived' — use the resident's derived variant (private_pay | program_funded)
//   'shared'  — always the single 'shared' template (House Rules has no per-payer
//               variant; looking it up by the derived variant would find nothing).
const FORM_HANDLERS: Record<
  string,
  {
    form_type: string;
    document_type: string;
    label: string;
    variant_source: "derived" | "shared";
    buildTokens: (
      resident: Record<string, unknown>,
      facility: Record<string, unknown> | null,
    ) => Record<string, string>;
  }
> = {
  lic_604: {
    form_type: "lic_604",
    document_type: "lic_604a",
    label: "LIC 604 Admission Agreement",
    variant_source: "derived",
    buildTokens: buildLic604Tokens,
  },
  admissions_addendum: {
    form_type: "admissions_addendum",
    document_type: "admission_agreement_addendum",
    label: "Admissions Agreement Addendum",
    variant_source: "derived",
    buildTokens: buildCommonTokens,
  },
  fee_schedule: {
    form_type: "fee_schedule",
    document_type: "optional_fees_and_services",
    label: "Optional Services & Fee Schedule",
    variant_source: "derived",
    buildTokens: buildCommonTokens,
  },
  rate_disclosure: {
    form_type: "rate_disclosure",
    document_type: "rate_change_addendum",
    label: "Rate Disclosure & Change Addendum",
    variant_source: "derived",
    buildTokens: buildCommonTokens,
  },
  house_rules: {
    form_type: "house_rules",
    document_type: "house_rules",
    label: "House Rules",
    variant_source: "shared",
    buildTokens: buildCommonTokens,
  },
};

// Canonical packet order: 604, Addendum, Fee Schedule, Rate Disclosure, House Rules.
const PACKET_ORDER = ["lic_604", "admissions_addendum", "fee_schedule", "rate_disclosure", "house_rules"];

// ---------------------------------------------------------------------------
// RATE FORM (added 2026-12-15): the rate form dialog's answers tick the boxes and fill the blanks of the
// Rate Disclosure & Change Addendum. Without `rate_form` in the request the form is generated blank, as before.
// ---------------------------------------------------------------------------
function rateFormFrom(payload: Record<string, unknown>): RateFormInput | null {
  const rf = payload?.rate_form;
  return rf && typeof rf === "object" ? (rf as RateFormInput) : null;
}

// Checked before anything is generated, so a bad answer never leaves half a packet behind.
function rateFormUpfrontError(forms: string[], rateForm: RateFormInput | null, variant: string): string | null {
  if (!rateForm || !forms.includes("rate_disclosure")) return null;
  const errors = validateRateForm(rateForm, variant as RateVariant);
  return errors.length ? `Rate form: ${errors.join(" ")}` : null;
}

// deno-lint-ignore no-explicit-any
function fillRateForm(zip: any, formKey: string, rateForm: RateFormInput | null, variant: string): string | null {
  if (formKey !== "rate_disclosure" || !rateForm) return null;
  const res = applyRateForm(zip, rateForm, variant as RateVariant);
  if (res.errors.length) return `Rate form: ${res.errors.join(" ")}`;
  if (res.missing.length) {
    return `The rate form template does not match what the CRM expects, so these answers could not be placed: ${res.missing.join(", ")}. ` +
      "Nothing was saved for this form. Generate it blank and fill it in by hand, and ask for the template to be checked.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// LEAD MODE
// ---------------------------------------------------------------------------
// Fill a template for one form and return the bytes, or an error message.
async function fillTemplate(
  supa: Supa,
  handler: (typeof FORM_HANDLERS)[string],
  templateVariant: string,
  tokens: Record<string, string>,
  rate?: { formKey: string; rateForm: RateFormInput | null; variant: string },
): Promise<{ bytes?: Uint8Array; error?: string }> {
  const { data: tpl, error: tErr } = await supa
    .from("document_template")
    .select("*")
    .eq("form_type", handler.form_type)
    .eq("variant", templateVariant)
    .eq("is_current", true)
    .limit(1)
    .maybeSingle();
  if (tErr) throw tErr;
  if (!tpl) return { error: `No current template for ${handler.form_type} / ${templateVariant}. Upload + seed it first.` };
  const bucket = tpl.storage_bucket || TEMPLATE_BUCKET_DEFAULT;
  const { data: tplBlob, error: dlErr } = await supa.storage.from(bucket).download(tpl.storage_path);
  if (dlErr || !tplBlob) {
    return { error: `Template file not found in bucket '${bucket}' at '${tpl.storage_path}'. ${dlErr?.message || ""}`.trim() };
  }
  try {
    const zip = new PizZip(new Uint8Array(await tplBlob.arrayBuffer()));
    const doc = new Docxtemplater(zip, {
      delimiters: { start: "{{", end: "}}" },
      paragraphLoop: true,
      linebreaks: true,
      nullGetter: () => "",
    });
    doc.render(tokens);
    // Rate form answers first, so the ticked boxes also get the checkbox font below.
    const rateErr = rate ? fillRateForm(doc.getZip(), rate.formKey, rate.rateForm, rate.variant) : null;
    if (rateErr) return { error: rateErr };
    // Resident name in every signature area + checkbox font (no template change).
    applySignatureNames(doc.getZip(), tokens.resident_name);
    return { bytes: doc.getZip().generate({ type: "uint8array", compression: "DEFLATE" }) };
  } catch (fillErr) {
    return { error: `Template fill failed: ${(fillErr as Error)?.message || String(fillErr)}` };
  }
}

// The caller must pass the pipeline gate (public.can_access_pipeline(), the gate every lead RPC uses). Asked of the
// DATABASE with the caller's own token, so the browser cannot claim it.
async function callerCanUsePipeline(req: Request, supabaseUrl: string): Promise<boolean> {
  const auth = req.headers.get("Authorization") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  if (!auth.startsWith("Bearer ") || !anon) return false;
  try {
    const userClient = createClient(supabaseUrl, anon, { global: { headers: { Authorization: auth } } });
    const { data, error } = await userClient.rpc("can_access_pipeline");
    return !error && data === true;
  } catch {
    return false;
  }
}

async function handleLead(req: Request, payload: Record<string, unknown>) {
  const leadId = String(payload.lead_id || "");
  const forms: string[] = Array.isArray(payload.forms) && (payload.forms as unknown[]).length
    ? (payload.forms as string[])
    : ["lic_604"];
  const replaceConfirmed = payload.replace_confirmed === true;
  const replaceReason = String(payload.replace_reason || "").trim();
  const uploadedBy = payload.uploaded_by ? String(payload.uploaded_by) : null;

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return json({ success: false, error: "Server misconfigured: missing Supabase service-role env." });
  }
  if (!(await callerCanUsePipeline(req, supabaseUrl))) {
    return json({ success: false, error: "You don't have access to the placement pipeline." });
  }
  const supa = createClient(supabaseUrl, serviceKey);

  const { data: lead } = await supa
    .from("lead")
    .select("id, first_name, last_name, date_of_birth, status, converted_resident_id, target_facility_id, expected_move_in_date, payer_alias_id, secondary_payer_alias_id, payer_not_known")
    .eq("id", leadId)
    .maybeSingle();
  const blocker = leadPacketBlocker(lead as LeadRow | null);

  // Variant from the lead's payers (even when blocked, so the screen can show it).
  const aliasIds = [lead?.payer_alias_id, lead?.secondary_payer_alias_id].filter(Boolean) as string[];
  let payers: { canonical?: string | null; alias?: string | null }[] = [];
  if (aliasIds.length) {
    const { data: aliases, error: aErr } = await supa.from("payer_alias").select("id, canonical, alias").in("id", aliasIds);
    if (aErr) throw aErr;
    payers = aliasIds.map((id) => (aliases || []).find((a) => a.id === id)).filter(Boolean) as typeof payers;
  }
  const variantInfo = deriveLeadVariant(payers, lead?.payer_not_known === true);
  const variantFields = {
    variant: variantInfo.variant,
    variant_reason: variantInfo.reason,
    variant_confidence: variantInfo.confidence,
    active_payers: variantInfo.active_payers,
  };

  if (payload.preview === true) {
    return json({ success: !blocker, preview: true, blocker, ...variantFields, ...(blocker ? { error: blocker } : {}) });
  }
  if (blocker) return json({ success: false, error: blocker, ...variantFields });
  const rateForm = rateFormFrom(payload);
  const rateUpfront = rateFormUpfrontError(forms, rateForm, variantInfo.variant);
  if (rateUpfront) return json({ success: false, error: rateUpfront, ...variantFields });

  const subject = leadAsSubject(lead as LeadRow);
  const personName = residentFullName(subject);
  const facility = (await supa.from("facility").select("*").eq("id", lead!.target_facility_id).single()).data;
  if (!facility) return json({ success: false, error: "The home picked on the lead card was not found.", ...variantFields });

  const orderedForms = [...forms].sort((a, b) => {
    const ia = PACKET_ORDER.indexOf(a);
    const ib = PACKET_ORDER.indexOf(b);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });

  // Packet-aware replace guard over the LEAD's documents (same rule as the resident path).
  const existingByForm: Record<string, Record<string, unknown>> = {};
  for (const formKey of orderedForms) {
    const handler = FORM_HANDLERS[formKey];
    if (!handler) continue;
    const { data: rows, error: exErr } = await supa
      .from("lead_document")
      .select("id, document_name, file_url, uploaded_at, created_at")
      .eq("lead_id", leadId)
      .eq("document_type", handler.document_type)
      .order("created_at", { ascending: false })
      .limit(1);
    if (exErr) throw exErr;
    if (rows && rows[0]) existingByForm[formKey] = rows[0];
  }
  const existingFormKeys = orderedForms.filter((f) => existingByForm[f]);
  if (existingFormKeys.length > 0 && !replaceConfirmed) {
    return json({
      success: false,
      requires_replace_confirmation: true,
      existing_forms: existingFormKeys.map((fk) => {
        const h = FORM_HANDLERS[fk];
        const ex = existingByForm[fk];
        return {
          form: fk,
          document_type: h.document_type,
          label: h.label,
          document_name: ex.document_name,
          file_url: ex.file_url,
          uploaded_at: ex.uploaded_at || ex.created_at,
        };
      }),
      ...variantFields,
    });
  }

  const results: Record<string, unknown>[] = [];
  for (const formKey of orderedForms) {
    const handler = FORM_HANDLERS[formKey];
    if (!handler) {
      results.push({ form: formKey, status: "skipped", error: `Unsupported form '${formKey}'.` });
      continue;
    }
    const templateVariant = handler.variant_source === "shared" ? "shared" : variantInfo.variant;
    const filled = await fillTemplate(supa, handler, templateVariant, handler.buildTokens(subject, facility), {
      formKey,
      rateForm,
      variant: variantInfo.variant,
    });
    if (!filled.bytes) {
      results.push({ form: formKey, status: "error", error: filled.error });
      continue;
    }
    const path = leadDocumentPath(leadId, handler.document_type, safeName(personName), Date.now());
    const up = await supa.storage.from(OUTPUT_BUCKET).upload(path, filled.bytes, { contentType: DOCX_MIME, upsert: false });
    if (up.error) {
      results.push({ form: formKey, status: "error", error: `Upload failed: ${up.error.message}` });
      continue;
    }
    const fileUrl = supa.storage.from(OUTPUT_BUCKET).getPublicUrl(path).data.publicUrl;
    const existing = existingByForm[formKey];
    let documentName = `${handler.label} — ${personName} — ${todayLA()}`;
    if (replaceConfirmed && existing && replaceReason) documentName += ` (replaces prior; reason: ${replaceReason})`;
    const { data: inserted, error: insErr } = await supa
      .from("lead_document")
      .insert({
        lead_id: leadId,
        document_type: handler.document_type,
        document_name: documentName,
        file_url: fileUrl,
        storage_path: path,
        uploaded_at: new Date().toISOString(),
        ...(uploadedBy ? { uploaded_by: uploadedBy } : {}),
      })
      .select("id")
      .single();
    if (insErr) {
      results.push({ form: formKey, status: "error", error: `Record insert failed: ${insErr.message}` });
      continue;
    }
    results.push({
      form: formKey,
      status: "generated",
      document_type: handler.document_type,
      file_url: fileUrl,
      lead_document_id: inserted.id,
      replaced: !!(replaceConfirmed && existing),
    });
  }

  const primary = results.find((r) => r.status === "generated");
  const anyError = results.every((r) => r.status !== "generated");
  return json({
    success: !anyError,
    ...variantFields,
    file_url: primary?.file_url,
    lead_document_id: primary?.lead_document_id,
    document_type: primary?.document_type,
    results,
    ...(anyError ? { error: results.map((r) => r.error).filter(Boolean).join("; ") || "Generation failed." } : {}),
  });
}

// ---------------------------------------------------------------------------
// SERVICE-ROLE INSPECTION (added 2026-12-15)
// ---------------------------------------------------------------------------
// { inspect: true } returns every current template (base64; with xml: true also its word/document.xml) and, with a resident_id, the
// filled forms for that resident as base64. It uploads nothing and inserts nothing. Only a caller holding the
// service-role key may use it (verify_jwt has already checked the signature; the role claim is read here), so a
// signed-in user cannot reach it. It exists so template changes can be checked from the database (pg_net), which
// is the only route an engineering session has to the private document-templates bucket.
function callerRole(req: Request): string {
  const auth = req.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const part = token.split(".")[1];
  if (!part) return "";
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    return String(JSON.parse(atob(b64))?.role || "");
  } catch {
    return "";
  }
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

async function handleInspect(payload: Record<string, unknown>) {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return json({ success: false, error: "Server misconfigured: missing Supabase service-role env." });
  }
  const supa = createClient(supabaseUrl, serviceKey);
  const { data: tpls, error } = await supa
    .from("document_template")
    .select("form_type, variant, version, storage_bucket, storage_path")
    .eq("is_current", true)
    .order("form_type");
  if (error) throw error;
  const templates: Record<string, unknown>[] = [];
  for (const t of tpls || []) {
    const { data: blob, error: dlErr } = await supa.storage.from(t.storage_bucket || TEMPLATE_BUCKET_DEFAULT).download(t.storage_path);
    if (dlErr || !blob) {
      templates.push({ ...t, error: dlErr?.message || "not found" });
      continue;
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const entry: Record<string, unknown> = { ...t, docx_base64: toBase64(bytes) };
    if (payload.xml === true) entry.document_xml = new PizZip(bytes).file("word/document.xml")?.asText() ?? null;
    templates.push(entry);
  }

  const filled: Record<string, unknown>[] = [];
  const residentId = payload.resident_id ? String(payload.resident_id) : "";
  if (residentId) {
    const { data: resident } = await supa.from("resident").select("*").eq("id", residentId).maybeSingle();
    if (resident) {
      const variantInfo = await deriveVariant(supa, residentId);
      const facility = resident.assigned_facility_id
        ? (await supa.from("facility").select("*").eq("id", resident.assigned_facility_id).single()).data
        : null;
      for (const formKey of PACKET_ORDER) {
        const handler = FORM_HANDLERS[formKey];
        const templateVariant = handler.variant_source === "shared" ? "shared" : variantInfo.variant;
        const out = await fillTemplate(supa, handler, templateVariant, handler.buildTokens(resident, facility));
        filled.push({
          form: formKey,
          variant: templateVariant,
          error: out.error,
          docx_base64: out.bytes ? toBase64(out.bytes) : undefined,
          document_xml: payload.xml === true && out.bytes ? new PizZip(out.bytes).file("word/document.xml")?.asText() ?? null : undefined,
        });
      }
    }
  }
  return json({ success: true, inspect: true, templates, filled });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const payload = await req.json().catch(() => ({}));
    if (payload?.inspect === true) {
      if (callerRole(req) !== "service_role") return json({ success: false, error: "Not allowed." });
      return await handleInspect(payload);
    }
    // Lead mode (added 2026-12-15): a lead_id and no resident_id fills the packet from the lead card and saves it as
    // lead documents. The resident path below is unchanged.
    if (payload?.lead_id && !payload?.resident_id) return await handleLead(req, payload);
    const residentId = payload?.resident_id;
    const forms: string[] = Array.isArray(payload?.forms) && payload.forms.length
      ? payload.forms
      : ["lic_604"];
    const replaceConfirmed = payload?.replace_confirmed === true;
    const replaceReason = String(payload?.replace_reason || "").trim();
    const uploadedBy = payload?.uploaded_by ? String(payload.uploaded_by) : null;

    if (!residentId) return json({ success: false, error: "resident_id is required" });

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      return json({ success: false, error: "Server misconfigured: missing Supabase service-role env." });
    }
    const supa = createClient(supabaseUrl, serviceKey);

    // a. Load resident.
    const { data: resident, error: rErr } = await supa
      .from("resident").select("*").eq("id", residentId).single();
    if (rErr || !resident) return json({ success: false, error: "Resident not found." });
    const residentName = residentFullName(resident);

    // b. Derive variant from the resident's active payer(s).
    const variantInfo = await deriveVariant(supa, residentId);

    // Preview mode: return the derived variant WITHOUT generating anything.
    // The UI calls this on resident-select to show the read-only variant badge.
    if (payload?.preview === true) {
      return json({
        success: true,
        preview: true,
        variant: variantInfo.variant,
        variant_reason: variantInfo.reason,
        variant_confidence: variantInfo.confidence,
        active_payers: variantInfo.active_payers,
      });
    }

    const rateForm = rateFormFrom(payload);
    const rateUpfront = rateFormUpfrontError(forms, rateForm, variantInfo.variant);
    if (rateUpfront) {
      return json({
        success: false,
        error: rateUpfront,
        variant: variantInfo.variant,
        variant_reason: variantInfo.reason,
        variant_confidence: variantInfo.confidence,
      });
    }

    // Resolve the facility once for all forms. The llc table is intentionally
    // NOT read: the licensee block mirrors facility info (owner rule — real
    // licensee names must never appear on a 604).
    const facility = resident.assigned_facility_id
      ? (await supa.from("facility").select("*").eq("id", resident.assigned_facility_id).single()).data
      : null;

    const results: Record<string, unknown>[] = [];

    // Order the requested forms by the canonical packet order (604, Addendum,
    // Fee Schedule, Rate Disclosure, House Rules); unknown forms keep their order
    // after the known ones.
    const orderedForms = [...forms].sort((a, b) => {
      const ia = PACKET_ORDER.indexOf(a);
      const ib = PACKET_ORDER.indexOf(b);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    });

    // PACKET-AWARE REPLACE GUARD. Look up the current doc for EVERY requested
    // (supported) form BEFORE generating anything. If ANY already exist and the
    // caller hasn't confirmed a replace, stop and return the full list — so a
    // packet run never half-generates before asking.
    const existingByForm: Record<string, Record<string, unknown>> = {};
    for (const formKey of orderedForms) {
      const handler = FORM_HANDLERS[formKey];
      if (!handler) continue;
      const { data: rows, error: exErr } = await supa
        .from("resident_document")
        .select("id, document_name, file_url, uploaded_at, created_at")
        .eq("resident_id", residentId)
        .eq("document_type", handler.document_type)
        .order("created_at", { ascending: false })
        .limit(1);
      if (exErr) throw exErr;
      if (rows && rows[0]) existingByForm[formKey] = rows[0];
    }

    const existingFormKeys = orderedForms.filter((f) => existingByForm[f]);
    if (existingFormKeys.length > 0 && !replaceConfirmed) {
      // Do NOT generate anything. Ask the UI to confirm replacement first.
      return json({
        success: false,
        requires_replace_confirmation: true,
        existing_forms: existingFormKeys.map((fk) => {
          const h = FORM_HANDLERS[fk];
          const ex = existingByForm[fk];
          return {
            form: fk,
            document_type: h.document_type,
            label: h.label,
            document_name: ex.document_name,
            file_url: ex.file_url,
            uploaded_at: ex.uploaded_at || ex.created_at,
          };
        }),
        variant: variantInfo.variant,
        variant_reason: variantInfo.reason,
        variant_confidence: variantInfo.confidence,
      });
    }

    for (const formKey of orderedForms) {
      const handler = FORM_HANDLERS[formKey];
      if (!handler) {
        results.push({ form: formKey, status: "skipped", error: `Unsupported form '${formKey}'.` });
        continue;
      }
      const existing = existingByForm[formKey];

      // c. Load the current template row + download the DOCX from the private
      // bucket. House Rules is looked up as the 'shared' variant; the others use
      // the resident's derived variant.
      const templateVariant = handler.variant_source === "shared" ? "shared" : variantInfo.variant;
      const { data: tpl, error: tErr } = await supa
        .from("document_template")
        .select("*")
        .eq("form_type", handler.form_type)
        .eq("variant", templateVariant)
        .eq("is_current", true)
        .limit(1)
        .maybeSingle();
      if (tErr) throw tErr;
      if (!tpl) {
        results.push({
          form: formKey,
          status: "error",
          error: `No current template for ${handler.form_type} / ${templateVariant}. Upload + seed it first.`,
        });
        continue;
      }

      const bucket = tpl.storage_bucket || TEMPLATE_BUCKET_DEFAULT;
      const { data: tplBlob, error: dlErr } = await supa.storage.from(bucket).download(tpl.storage_path);
      if (dlErr || !tplBlob) {
        results.push({
          form: formKey,
          status: "error",
          error: `Template file not found in bucket '${bucket}' at '${tpl.storage_path}'. ${dlErr?.message || ""}`.trim(),
        });
        continue;
      }
      const tplBytes = new Uint8Array(await tplBlob.arrayBuffer());

      // d + f. Build tokens and fill with docxtemplater ({{ }} delimiters).
      const tokens = handler.buildTokens(resident, facility);
      let outBytes: Uint8Array;
      try {
        const zip = new PizZip(tplBytes);
        const doc = new Docxtemplater(zip, {
          delimiters: { start: "{{", end: "}}" },
          paragraphLoop: true,
          linebreaks: true,
          nullGetter: () => "",
        });
        doc.render(tokens);
        // Rate form answers first, so the ticked boxes also get the checkbox font below.
        const rateErr = fillRateForm(doc.getZip(), formKey, rateForm, variantInfo.variant);
        if (rateErr) throw new Error(rateErr);
        // Resident name in every signature area + checkbox font (no template change).
        applySignatureNames(doc.getZip(), tokens.resident_name);
        outBytes = doc.getZip().generate({ type: "uint8array", compression: "DEFLATE" });
      } catch (fillErr) {
        results.push({
          form: formKey,
          status: "error",
          error: `Template fill failed: ${(fillErr as Error)?.message || String(fillErr)}`,
        });
        continue;
      }

      // g. Upload the filled DOCX (only after a successful fill). The path is
      // per-form (document_type prefix), so a full-packet run never collides.
      const path = `${residentId}/${Date.now()}-${handler.document_type}_${safeName(residentName)}.docx`;
      const up = await supa.storage.from(OUTPUT_BUCKET).upload(path, outBytes, {
        contentType: DOCX_MIME,
        upsert: false,
      });
      if (up.error) {
        results.push({ form: formKey, status: "error", error: `Upload failed: ${up.error.message}` });
        continue;
      }
      const fileUrl = supa.storage.from(OUTPUT_BUCKET).getPublicUrl(path).data.publicUrl;

      // h. Insert the resident_document row (only after a successful upload).
      const dateStr = todayISODate();
      let documentName = `${handler.label} — ${residentName} — ${dateStr}`;
      if (replaceConfirmed && existing && replaceReason) {
        documentName += ` (replaces prior; reason: ${replaceReason})`;
      }
      const { data: inserted, error: insErr } = await supa
        .from("resident_document")
        .insert({
          resident_id: residentId,
          document_type: handler.document_type,
          document_name: documentName,
          file_url: fileUrl,
          uploaded_at: new Date().toISOString(),
          ...(uploadedBy ? { uploaded_by: uploadedBy } : {}),
        })
        .select("id")
        .single();
      if (insErr) {
        results.push({ form: formKey, status: "error", error: `Record insert failed: ${insErr.message}` });
        continue;
      }

      results.push({
        form: formKey,
        status: "generated",
        document_type: handler.document_type,
        file_url: fileUrl,
        resident_document_id: inserted.id,
        replaced: !!(replaceConfirmed && existing),
      });
    }

    // i. Success envelope. Surface the single-form (lic_604) result at the top
    // level for the current UI while keeping the per-form breakdown for the packet.
    const primary = results.find((r) => r.status === "generated");
    const anyError = results.every((r) => r.status !== "generated");
    return json({
      success: !anyError,
      variant: variantInfo.variant,
      variant_reason: variantInfo.reason,
      variant_confidence: variantInfo.confidence,
      active_payers: variantInfo.active_payers,
      file_url: primary?.file_url,
      resident_document_id: primary?.resident_document_id,
      document_type: primary?.document_type,
      results,
      ...(anyError ? { error: results.map((r) => r.error).filter(Boolean).join("; ") || "Generation failed." } : {}),
    });
  } catch (err) {
    return json({ success: false, error: `Unexpected error: ${(err as Error)?.message || String(err)}` });
  }
});
