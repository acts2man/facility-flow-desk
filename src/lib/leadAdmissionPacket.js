// Admission packet from a LEAD (LIC 604 + forms), before the person moves in.
//
// The edge function `generate-admission-document` does the work in lead mode ({ lead_id }): it fills the current
// templates from the lead card and saves each form as a lead document, so the carry-over at conversion copies them to
// the resident. Rules on the server: supabase/functions/_shared/leadAdmissionPacket.ts.
import { supabase } from "@/lib/supabaseClient";

export const EDGE_FUNCTION = "generate-admission-document";

// Canonical packet order: 604, Addendum, Fee Schedule, Rate Disclosure, House Rules. Same keys as the resident
// generator (AdmissionAgreement604Generator) and the edge function's FORM_HANDLERS.
export const PACKET_FORMS = [
  { key: "lic_604", label: "LIC 604 Admission Agreement", document_type: "lic_604a" },
  { key: "admissions_addendum", label: "Admissions Agreement Addendum", document_type: "admission_agreement_addendum" },
  { key: "fee_schedule", label: "Optional Services & Fee Schedule", document_type: "optional_fees_and_services" },
  { key: "rate_disclosure", label: "Rate Disclosure & Change Addendum", document_type: "rate_change_addendum" },
  { key: "house_rules", label: "House Rules", document_type: "house_rules" },
];
export const ALL_PACKET_FORM_KEYS = PACKET_FORMS.map((f) => f.key);
export const PACKET_DOCUMENT_TYPES = PACKET_FORMS.map((f) => f.document_type);
export const PACKET_DOC_TYPE_LABELS = Object.fromEntries(PACKET_FORMS.map((f) => [f.document_type, f.label]));

/** Forms in packet order, unknown keys dropped. */
export function orderedForms(keys) {
  const set = new Set(keys || []);
  return ALL_PACKET_FORM_KEYS.filter((k) => set.has(k));
}

/** Plain words for the variant badge. */
export function variantLabel(variant) {
  if (variant === "private_pay") return "Private Pay";
  if (variant === "program_funded") return "Program-Funded";
  return "";
}

/** Call the edge function. Returns its body; a transport failure throws with the server's message when it has one. */
export async function invokeLeadPacket(body) {
  const { data, error } = await supabase.functions.invoke(EDGE_FUNCTION, { body });
  if (error) {
    let detail = error.message;
    try {
      const ctx = await error.context?.json?.();
      if (ctx?.error) detail = ctx.error;
    } catch { /* ignore */ }
    throw new Error(detail || "Edge function call failed");
  }
  return data;
}

export const previewLeadPacket = (leadId) => invokeLeadPacket({ lead_id: leadId, preview: true });

// packet_details: responsible party and pre-ticked choices (packetDetailsDialog.js); absent = left blank.
// rate_form: the rate form dialog's answers (fills the Rate Disclosure & Change Addendum); null/absent = blank.
export const generateLeadPacket = (leadId, forms, { replace_confirmed = false, replace_reason = "", uploaded_by, rate_form, packet_details } = {}) =>
  invokeLeadPacket({
    lead_id: leadId,
    forms: orderedForms(forms),
    replace_confirmed,
    replace_reason,
    ...(uploaded_by ? { uploaded_by } : {}),
    ...(rate_form ? { rate_form } : {}),
    ...(packet_details ? { packet_details } : {}),
  });
