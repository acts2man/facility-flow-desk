/**
 * submit-wrap-packet (Supabase Edge Function)
 *
 * Assembles a MasterCare resident's "wrap packet" (a set of uploaded documents)
 * and emails it to MasterCare as PROTECTED email (Paubox). Invoked from the React app through the
 * strangler dispatcher in src/api/base44Client.js:
 *
 *   base44.functions.invoke("submitWrapPacket", { resident_id, recipient_override })
 *     -> FUNCTION_ROUTES.submitWrapPacket = { edge: "submit-wrap-packet" }
 *     -> supabase.functions.invoke("submit-wrap-packet", { body: { resident_id, recipient_override } })
 *
 * Two call sites pass that exact payload:
 *   - src/components/billing/WrapPacketSection.jsx (resident-detail Billing tab)
 *   - src/components/activation/ActivationSteps.jsx  (Step6Summary, wizard finalize)
 *
 * WHY AN EDGE FUNCTION (not an RPC): sending mail with file attachments requires
 * outbound network egress (fetch the files, POST to Paubox). A
 * Postgres RPC cannot do that — the same reason crm-send-messages and
 * send-mc-notification are edge functions. The previous wiring pointed
 * submitWrapPacket at a `submit_wrap_packet` RPC, which is why the send errored.
 *
 * PROTECTED EMAIL (2026-12-31). The packet is health information, so it only ever goes through the protected email
 * service (_shared/pauboxSend.ts), from and back to billing@secure.sacseniorcarecrm.com. If that service is off, not
 * connected or refuses, nothing is sent; there is no other route.
 *
 * SIZE: the protected service takes the files themselves, up to 20 MB per email. The documents are measured first
 * (HEAD) and the download stops at the cap, so memory stays bounded. A packet over the cap is sent, still protected,
 * with signed download links in the body instead, so MasterCare receives every document.
 *
 * CONTRACT (read by both call sites' handlers):
 *   Request  body : { resident_id: uuid, recipient_override?: string }
 *   Response body : { success: boolean, attachments_count?: number,
 *                     sent_to?: string, error?: string }
 *
 * Every response is HTTP 200 with a `success` flag (business failures included),
 * so `supabase.functions.invoke` does NOT raise a generic FunctionsHttpError and
 * the specific `error` string reaches the operator's toast. (The original bug was
 * an opaque failure; surfacing a clear message is deliberate here.)
 *
 * Documents enumerated for the resident (see src/lib/wrapPacket.js — keep
 * STANDARD_TYPES in sync): the 5 required wrap-packet types, most-recent row per
 * type, plus every `wrap_packet_other` supplement.
 *
 * WHO MAY CALL (rules in ../_shared/wrapPacketAccess.ts and ../_shared/wrapPacketGuards.ts):
 *   verify_jwt only proves SOME valid project JWT, and the public anon key is one,
 *   so the handler checks the caller itself, BEFORE the body is read and BEFORE
 *   the service-role client exists: a signed-in, active, un-banned login whose
 *   primary role can open the resident Billing tab or the activation wizard
 *   (the two screens with the Submit button). Anyone else gets
 *   { success: false, error: "Not allowed. ..." } at HTTP 200 (the same shape
 *   every other business failure here uses). A `recipient_override` is honoured
 *   only when it exactly equals the MasterCare Long-Term alias address or the
 *   caller's own login email (ASCII case-insensitive), and what is MAILED is that
 *   stored address, not the typed spelling. The function only ever signs, fetches or
 *   attaches Storage objects on this project in the two wrap-packet buckets.
 *   Nothing else about the request, the email or the response changed.
 *
 * Auth/secrets (Supabase Edge env):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — auto-injected; service role is used
 *     for all DB + Storage access (read documents, mint signed URLs, stamp
 *     resident, write the alert).
 *   PAUBOX_API_KEY — the protected email key (same key crm-send-messages uses).
 *   The From shows the care home's name; the address is always the protected billing address.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import { authorizeWrapPacketCaller, NOT_ALLOWED_BODY } from "../_shared/wrapPacketAccess.ts";
import {
  approvedRecipient,
  isOwnSignedUrl,
  ownStorageHost,
  parseOwnStorageObject,
} from "../_shared/wrapPacketGuards.ts";
import { MAX_PROTECTED_ATTACHMENT_BYTES, type PauboxFile, secureTwin } from "../_shared/pauboxMail.ts";
import { fetchPauboxFiles, protectedBlocker, sendProtected } from "../_shared/pauboxSend.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// The 5 required wrap-packet document types. SYNCED with WRAP_PACKET_DOCS in
// src/lib/wrapPacket.js (Deno cannot import from src/). If that list changes,
// update this one in the same commit.
const STANDARD_TYPES = [
  "lic_602",
  "rate_justification",
  "poi_charity_letter",
  "mc_scorecard",
  "discharge_paperwork",
];
const OTHER_TYPE = "wrap_packet_other";

// Billing always gets a copy, mirroring the MasterCare move-in notification.
const BCC = "Billing@sacseniorcarecrm.com";
// The display name is the care home's; this address becomes billing@secure... on the way out (buildPauboxMessage), and
// replies come back to it.
const SENDER_EMAIL = "billing@sacseniorcarecrm.com";

// Characters that would break the From header become spaces.
const headerName = (name: string) =>
  name.replace(/[\r\n",<>@()\[\]:;\\]+/g, " ").replace(/\s+/g, " ").trim() || "Sacramento Senior Care Billing";

// Format an ISO/Y-M-D date string as "Month D, YYYY". Parses the calendar parts
// directly (no Date timezone math) so a stored "1940-05-03" never drifts a day.
function formatLongDate(value: unknown): string | null {
  const s = String(value || "").trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const [, y, mo, d] = m;
  const MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const monthIdx = Number(mo) - 1;
  if (monthIdx < 0 || monthIdx > 11) return null;
  return `${MONTHS[monthIdx]} ${Number(d)}, ${y}`;
}

// Emit "- Label: value" only when value is a non-empty string; otherwise nothing.
// (Never print a label with no value.)
function detailLine(label: string, value: unknown): string | null {
  const v = String(value ?? "").trim();
  return v ? `- ${label}: ${v}` : null;
}

// Always answer 200 + JSON so the caller reads { success, error } instead of a
// generic non-2xx FunctionsHttpError.
function json(body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

// Newest row wins for a given standard type.
function newer(a: Record<string, unknown>, b: Record<string, unknown>) {
  const ta = String(a.uploaded_at ?? a.created_at ?? "");
  const tb = String(b.uploaded_at ?? b.created_at ?? "");
  return ta >= tb ? a : b;
}

// A safe, human attachment filename derived from the stored document_name.
function attachmentName(doc: Record<string, unknown>): string {
  const raw = String(doc.document_name || doc.document_type || "document").trim();
  const cleaned = raw.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").slice(0, 180);
  return cleaned || "document";
}

// Long enough for the "links in the body" fallback to stay downloadable for a week.
const SIGNED_URL_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

// Mint a signed URL for one document. Works for public AND private buckets. Only a
// Storage object on THIS project, in one of the wrap-packet buckets, is ever
// signed (parseOwnStorageObject); anything else — another host, another bucket,
// a URL that is not a Storage object at all — is refused (null), where it used
// to be used as-is or signed in any bucket. The signed link itself must be a
// sign/ link on this project's host before it is fetched or mailed.
async function signedUrlForDocument(
  supabase: ReturnType<typeof createClient>,
  supabaseUrl: string,
  fileUrl: string,
): Promise<string | null> {
  const ownHost = ownStorageHost(supabaseUrl);
  const parsed = parseOwnStorageObject(fileUrl, ownHost);
  if (!parsed) return null;
  try {
    const { data, error } = await supabase.storage
      .from(parsed.bucket)
      .createSignedUrl(parsed.path, SIGNED_URL_TTL_SECONDS);
    if (error || !data?.signedUrl) return null;
    // supabase-js returns an absolute URL in v2; guard older/relative shapes.
    const signed = data.signedUrl.startsWith("http")
      ? data.signedUrl
      : `${supabaseUrl.replace(/\/$/, "")}${data.signedUrl.startsWith("/") ? "" : "/"}${data.signedUrl}`;
    return isOwnSignedUrl(signed, ownHost) ? signed : null;
  } catch (_e) {
    return null;
  }
}

// Best-effort byte size of a URL via a HEAD request. Returns null when the
// server doesn't report content-length (the download itself is then capped).
// No response body is read.
async function contentLength(url: string): Promise<number | null> {
  try {
    const resp = await fetch(url, { method: "HEAD" });
    if (!resp.ok) return null;
    const len = resp.headers.get("content-length");
    const n = len ? Number(len) : NaN;
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch (_e) {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  // ── Caller check. Runs BEFORE the body is read and BEFORE the service-role
  //    client exists, on a client that carries only the caller's own token. It
  //    never throws: every failure is a refusal. ────────────────────────────────
  const access = await authorizeWrapPacketCaller({
    authHeader: req.headers.get("Authorization"),
    userClientFor: (token) => createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      },
    ) as any,
  });
  if (!access.ok) {
    console.warn(`[submit-wrap-packet] refused: ${access.reason}`);
    return json({ ...NOT_ALLOWED_BODY });
  }

  try {
    const payload = await req.json().catch(() => ({}));
    const residentId = payload?.resident_id;
    const recipientOverride = (payload?.recipient_override || "").toString().trim();
    // Who clicked submit, per the caller (name or email). Audit-stamped on the
    // resident + alert; falls back to "submitWrapPacket" when the caller omits it.
    const submittedBy = (payload?.submitted_by || "").toString().trim() || "submitWrapPacket";

    if (!residentId) return json({ success: false, error: "resident_id is required" });

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const pauboxKey = (Deno.env.get("PAUBOX_API_KEY") ?? "").trim();
    if (!supabaseUrl || !serviceKey) {
      return json({ success: false, error: "Server misconfigured: missing Supabase service-role env." });
    }

    const supabase = createClient(supabaseUrl, serviceKey);

    // ── Resident ──────────────────────────────────────────────────────────────
    const { data: resident, error: rErr } = await supabase
      .from("resident")
      .select("*")
      .eq("id", residentId)
      .maybeSingle();
    if (rErr) throw rErr;
    if (!resident) return json({ success: false, error: "Resident not found." });

    // ── Facility details: resident → care_home (name, address) → facility ───────
    // resident.assigned_facility_id keys both lookups: it matches care_home.facility_id
    // and facility.id (care_home.facility_id === facility.id). All via service role.
    // A missing care_home/facility is non-fatal: those detail lines are simply omitted.
    let careHome: Record<string, unknown> | null = null;
    let facility: Record<string, unknown> | null = null;
    const facilityKey = resident.assigned_facility_id;
    if (facilityKey) {
      const { data: ch, error: chErr } = await supabase
        .from("care_home")
        .select("*")
        .eq("facility_id", facilityKey)
        .maybeSingle();
      if (chErr) {
        console.warn(`[submit-wrap-packet] care_home lookup failed (non-blocking): ${chErr.message}`);
      } else {
        careHome = ch;
      }
      const facilityId = (careHome?.facility_id as string) || facilityKey;
      const { data: fac, error: facErr } = await supabase
        .from("facility")
        .select("*")
        .eq("id", facilityId)
        .maybeSingle();
      if (facErr) {
        console.warn(`[submit-wrap-packet] facility lookup failed (non-blocking): ${facErr.message}`);
      } else {
        facility = fac;
      }
    }

    // ── Recipient: override else MasterCare Long-Term alias submission email ────
    // The alias lookup now runs for an override too: the override is only honoured
    // when it equals this address or the caller's own login email (see
    // wrapPacketGuards.ts). Without an override the recipient is the alias address,
    // exactly as before.
    const { data: aliases, error: aErr } = await supabase.from("payer_alias").select("*");
    if (aErr) throw aErr;
    const lt = (aliases || []).find((a: Record<string, unknown>) => {
      const c = String(a.canonical || "").toLowerCase();
      const al = String(a.alias || "").toLowerCase();
      return c.includes("long_term") || c.includes("long term") ||
        (al.includes("mastercare") && al.includes("long"));
    });
    const aliasEmail = String(lt?.wrap_packet_submission_email || "").trim();
    let recipient = recipientOverride || aliasEmail;
    if (!recipient) {
      return json({
        success: false,
        error:
          "No recipient on file. Provide a recipient, or set wrap_packet_submission_email on the MasterCare Long-Term payer alias.",
      });
    }
    if (recipientOverride) {
      // What is mailed is the CANONICAL allowed address, not the typed spelling.
      const approved = approvedRecipient(recipientOverride, aliasEmail, access.email);
      if (!approved) {
        console.warn(`[submit-wrap-packet] refused: recipient_override is not an approved address (caller ${access.userId})`);
        return json({
          success: false,
          error:
            "That recipient is not approved. Use the MasterCare Long-Term address on file, or your own login email.",
        });
      }
      recipient = approved;
    }

    // ── Enumerate the resident's wrap-packet documents ──────────────────────────
    const { data: docs, error: dErr } = await supabase
      .from("resident_document")
      .select("*")
      .eq("resident_id", residentId);
    if (dErr) throw dErr;

    const latestByType: Record<string, Record<string, unknown>> = {};
    const others: Record<string, unknown>[] = [];
    for (const d of docs || []) {
      if (!d.file_url) continue;
      if (d.document_type === OTHER_TYPE) {
        others.push(d);
      } else if (STANDARD_TYPES.includes(d.document_type)) {
        latestByType[d.document_type] = latestByType[d.document_type]
          ? newer(latestByType[d.document_type], d)
          : d;
      }
    }
    const selected = [
      ...STANDARD_TYPES.map((t) => latestByType[t]).filter(Boolean),
      ...others,
    ];
    if (selected.length === 0) {
      return json({
        success: false,
        error: "No wrap-packet documents found for this resident. Upload the required documents first.",
      });
    }

    // ── This packet always goes out protected. If it cannot, nothing is sent. ────
    const blocked = await protectedBlocker(supabase, pauboxKey, [recipient]);
    if (blocked) return json({ success: false, error: blocked });

    // ── Mint a signed URL per document ──────────────────────────────────────────
    const docRefs: { filename: string; url: string }[] = [];
    for (const d of selected) {
      const url = await signedUrlForDocument(supabase, supabaseUrl, String(d.file_url));
      if (!url) {
        return json({
          success: false,
          error: `Could not prepare a document (${attachmentName(d)}). Re-upload it and try again.`,
        });
      }
      docRefs.push({ filename: attachmentName(d), url });
    }

    // ── Size: attach up to the protected service's cap, otherwise links in the body ─
    let knownTotal = 0;
    for (const ref of docRefs) knownTotal += (await contentLength(ref.url)) ?? 0;
    let files: PauboxFile[] = [];
    let tooLargeToAttach = knownTotal > MAX_PROTECTED_ATTACHMENT_BYTES;
    if (!tooLargeToAttach) {
      const got = await fetchPauboxFiles(docRefs.map((r) => ({ fileName: r.filename, url: r.url })));
      if (got.ok) files = got.files;
      else if (got.tooBig) tooLargeToAttach = true;
      else return json({ success: false, error: `Could not open a document (${got.fileName}). Re-upload it and try again. Nothing was sent.` });
    }

    // ── Compose + send ──────────────────────────────────────────────────────────
    const residentName =
      `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "Resident";
    // Name/address resolve from care_home when present, else the facility row.
    // Residents that link straight to the facility table have no care_home row,
    // but facility.name / facility.address still carry the branding details.
    const facilityName = String(careHome?.name || facility?.name || "").trim();
    const facilityAddress = String(careHome?.address || facility?.address || "").trim();
    const subject = `Wrap Packet — ${residentName}`;

    // Resident + facility detail block. Each line is omitted when its value is
    // empty — never a label with no value.
    const detailLines = [
      detailLine("Medi-Cal / CIN Number", resident.medi_cal_cin),
      detailLine("Date of Birth", formatLongDate(resident.date_of_birth)),
      detailLine("Move-In Date", formatLongDate(resident.move_in_date)),
      detailLine("Facility", facilityName),
      detailLine("Address", facilityAddress),
      detailLine("Phone", facility?.facility_phone ?? facility?.phone),
      detailLine(
        "Facility License Number",
        facility?.care_home_license_number ?? facility?.license_number,
      ),
    ].filter(Boolean);

    // The wrap_packet_other supplements, listed by their document name.
    const otherNames = others
      .map((d) => String(d.document_name || d.document_type || "").trim())
      .filter(Boolean);
    const otherSection = otherNames.length
      ? ["", "Other Documents Attached:", ...otherNames.map((n) => `- ${n}`)]
      : [];

    // Body-links fallback (packet over the 20 MB cap): same wording, with
    // the signed download links appended so every document is still delivered.
    const linksSection = tooLargeToAttach
      ? [
          "",
          `The document(s) are too large to attach. Download them here ` +
            `(links expire in 7 days):`,
          ...docRefs.map((ref) => `- ${ref.filename}: ${ref.url}`),
        ]
      : [];

    const signature = facilityName || "Sacramento Senior Care Billing";

    const text = [
      "Hello,",
      "",
      `The wrap packet for ${residentName} is attached.`,
      "",
      ...detailLines,
      ...otherSection,
      ...linksSection,
      "",
      `Please send all communications for this resident to: ${secureTwin(BCC)}`,
      "",
      "Thank you,",
      signature,
    ].join("\n");

    const out = await sendProtected({
      db: supabase, apiKey: pauboxKey, source: "submit-wrap-packet",
      message: { from: SENDER_EMAIL, fromName: headerName(facilityName), to: [recipient], bcc: [BCC], subject, text, files },
    });
    if (!out.ok) return json({ success: false, error: out.error });

    // ── Best-effort: stamp the resident + log an info alert ──────────────────────
    // The email is the canonical action; a stamp/alert failure must NOT report the
    // send as failed (that would tempt a duplicate re-send).
    const now = new Date().toISOString();
    try {
      await supabase
        .from("resident")
        .update({
          wrap_packet_submitted: true,
          wrap_packet_submitted_at: now,
          wrap_packet_submitted_by: submittedBy,
        })
        .eq("id", residentId);
    } catch (stampErr) {
      console.warn(`[submit-wrap-packet] resident stamp failed (non-blocking): ${stampErr}`);
    }

    try {
      // Info-level, auto-resolved confirmation (resolved_at set immediately so it
      // never clutters open-alert dashboards). Mirrors the SystemAlert shape used
      // by triggerCatchUpOnProfileCreate.
      await supabase.from("system_alert").insert({
        alert_domain: "billing_setup",
        alert_type: "wrap_packet_submitted",
        severity: "info",
        resident_id: residentId,
        facility_id: resident.assigned_facility_id || null,
        triggered_at: now,
        triggered_by_action: "submitWrapPacket",
        title: `Wrap packet submitted — ${residentName}`,
        description: `Wrap packet emailed to ${recipient} with ${docRefs.length} document(s) ` +
          `${tooLargeToAttach ? "as download links (too large to attach)" : "attached"} ` +
          `by ${submittedBy}.`,
        action_url: `/residents/${residentId}?tab=billing`,
        context_key: `wrap_packet_submitted_${residentId}`,
        resolved_at: now,
        resolved_by: "system (auto)",
      });
    } catch (alertErr) {
      console.warn(`[submit-wrap-packet] alert insert failed (non-blocking): ${alertErr}`);
    }

    return json({
      success: true,
      attachments_count: docRefs.length,
      delivery_mode: tooLargeToAttach ? "links" : "attached",
      sent_to: recipient,
    });
  } catch (e) {
    console.error("[submit-wrap-packet] unhandled error:", e);
    return json({ success: false, error: (e as Error)?.message || String(e) });
  }
});
