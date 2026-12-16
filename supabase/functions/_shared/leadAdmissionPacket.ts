// Lead mode of the admission packet generator (generate-admission-document).
//
// Pure rules only: no Deno globals, no remote imports, so the browser tests can import this file directly.
//
// A packet generated from a LEAD (before the person moves in) is filled from the lead card:
//   - the home        = lead.target_facility_id (the home picked on the lead card); required
//   - date of birth   = lead.date_of_birth
//   - admission date  = lead.expected_move_in_date (blank when not set)
//   - variant         = the lead's Primary + Secondary Payer (payer_alias canonicals)
// The filled files are saved as lead documents under <lead_id>/ in the resident-documents bucket, so the lead
// carry-over at conversion (20261215181000) copies them onto the resident with the same document types.

export const PP_FULL = "private_pay_full_private_pay";
export const PP_RESIDENT = "private_pay";
const isPrivateCanon = (c: string) => c === PP_FULL || c === PP_RESIDENT;
const isCharityCanon = (c: string) => c.includes("charity");

export type LeadRow = {
  id?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  date_of_birth?: string | null;
  status?: string | null;
  converted_resident_id?: string | null;
  target_facility_id?: string | null;
  expected_move_in_date?: string | null;
  payer_alias_id?: string | null;
  secondary_payer_alias_id?: string | null;
  payer_not_known?: boolean | null;
};

export type VariantInfo = {
  variant: "private_pay" | "program_funded";
  reason: string;
  confidence: "high" | "low";
  active_payers: string[];
};

/** Why a packet cannot be generated from this lead, or null when it can. */
export function leadPacketBlocker(lead: LeadRow | null | undefined): string | null {
  if (!lead || !lead.id) return "Lead not found.";
  if (lead.converted_resident_id) {
    return "This lead is already a resident. Generate the packet from the resident in Documents.";
  }
  if (lead.status === "closed_lost") return "This lead is closed. Reopen it before generating a packet.";
  if (!lead.target_facility_id) return "Pick the home this person will move into on the lead card first.";
  // Owner decision 2026-12-15: the expected move-in date is the packet's admission and effective date, so a packet
  // without it would print blank dates. The lead card's Tentative hold section sets it.
  if (!String(lead.expected_move_in_date || "").trim()) {
    return "Enter the expected move-in date on the lead card first. It is the packet's admission and effective date.";
  }
  return null;
}

/**
 * The variant from the lead's payers. Same rule as the resident path: any program payer -> program_funded; only
 * private pay -> private_pay; nothing known -> program_funded with low confidence so the screen asks to confirm.
 */
export function deriveLeadVariant(
  payers: { canonical?: string | null; alias?: string | null }[],
  payerNotKnown = false,
): VariantInfo {
  const known = (payers || []).filter((p) => p && String(p.canonical || "").trim());
  const labels = known.map((p) => String(p.alias || p.canonical || "")).filter(Boolean);
  if (known.length === 0) {
    return {
      variant: "program_funded",
      reason: payerNotKnown
        ? "The lead's payer is marked \"Not known yet\" - defaulted to Program-Funded. Please confirm before use."
        : "No payer on the lead card - defaulted to Program-Funded. Please confirm before use.",
      confidence: "low",
      active_payers: [],
    };
  }
  const canons = known.map((p) => String(p.canonical).toLowerCase());
  const program = canons.filter((c) => !isPrivateCanon(c) && !isCharityCanon(c));
  if (program.length > 0) {
    return {
      variant: "program_funded",
      reason: `Lead payer(s): ${labels.join(", ")} (program).`,
      confidence: "high",
      active_payers: labels,
    };
  }
  if (canons.some(isPrivateCanon)) {
    return {
      variant: "private_pay",
      reason: `Lead payer(s): ${labels.join(", ")} (private pay only).`,
      confidence: "high",
      active_payers: labels,
    };
  }
  return {
    variant: "program_funded",
    reason: `Lead payer(s): ${labels.join(", ")} - could not tell private pay from program; defaulted to Program-Funded. Please confirm.`,
    confidence: "low",
    active_payers: labels,
  };
}

/**
 * The lead as the record the token builders read. The builders use first/middle/last name, date_of_birth and
 * move_in_date; on a lead the admission date is the expected move-in date.
 */
export function leadAsSubject(lead: LeadRow): Record<string, unknown> {
  return {
    first_name: lead.first_name ?? "",
    middle_name: "",
    last_name: lead.last_name ?? "",
    date_of_birth: lead.date_of_birth ?? null,
    move_in_date: lead.expected_move_in_date ?? null,
  };
}

/** Storage path for a lead's generated form: <lead_id>/<ms>-<document_type>_<Name>.docx (same shape as resident). */
export function leadDocumentPath(leadId: string, documentType: string, safeName: string, nowMs: number): string {
  return `${leadId}/${nowMs}-${documentType}_${safeName}.docx`;
}
