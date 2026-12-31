// Ask AI: prepare a change to a resident's LIC 602 / 603 / 625 expiration date. PURE helpers. Nothing here saves anything.
// It does what the Compliance tab's "Update Date" button does: set the expiration date on the resident's newest record
// (or add the first one). The scanned form is NOT attached from chat; the card says so and "Renew + Upload" is where it goes.
import { isDateString } from "./askAiActions.ts";

export const COMPLIANCE_FORMS = ["lic602", "lic603", "lic625"] as const;
export type ComplianceForm = (typeof COMPLIANCE_FORMS)[number];
export const FORM_LABEL: Record<ComplianceForm, string> = { lic602: "LIC 602", lic603: "LIC 603", lic625: "LIC 625" };
export const FORM_TABLE: Record<ComplianceForm, string> = { lic602: "lic602_record", lic603: "lic603_record", lic625: "lic625_record" };

/** Same words the screen uses to pick the status when only a date is saved. */
export function statusForDate(newDate: string, today: string): string {
  const days = Math.round((Date.parse(newDate + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000);
  return days < 0 ? "expired" : days <= 30 ? "expiring_soon" : "active";
}

const fmt = (d: string | null | undefined) => {
  if (!d) return "none on file";
  const [y, m, day] = d.split("-");
  return `${m}/${day}/${y}`;
};

export function normalizeForm(v: unknown): ComplianceForm | null {
  const s = String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const m = s.match(/(602|603|625)/);
  return m ? (`lic${m[1]}` as ComplianceForm) : null;
}

export function buildComplianceProposal(
  input: any,
  resident: { id: string; name: string; home: string | null },
  latest: { id: string; expiration_date: string | null; document_url: string | null } | null,
  today: string,
): { error: string } | { proposal: any } {
  const form = normalizeForm(input?.form);
  if (!form) return { error: "I can change the LIC 602, LIC 603 or LIC 625 date. (TB test and LIC 603A are not available here yet.) Which form is it?" };
  const date = input?.new_date;
  if (!isDateString(date)) return { error: "I need the new expiration date." };
  if (date < "2000-01-01" || date > "2100-12-31") return { error: "That date does not look right. Ask which date they meant." };
  if (latest?.expiration_date === date) return { error: `${FORM_LABEL[form]} already shows ${fmt(date)} for ${resident.name}. Nothing to change.` };
  const lines = [
    `Resident: ${resident.name}${resident.home ? ` (${resident.home})` : ""}`,
    `Form: ${FORM_LABEL[form]} expiration date`,
    `On file now: ${fmt(latest?.expiration_date)}`,
    `New date: ${fmt(date)}`,
    latest ? "This updates the date on the newest record." : "No record exists yet, so this adds the first one.",
  ];
  if (!latest?.document_url) lines.push("The scanned form is still missing. Add it later with Renew + Upload on the Compliance tab.");
  return {
    proposal: {
      type: "proposal", action: "resident_compliance_date",
      heading: `Change the ${FORM_LABEL[form]} date?`,
      lines,
      args: { resident_id: resident.id, form, new_date: date, record_id: latest?.id ?? null, old_date: latest?.expiration_date ?? null },
      audit: { resident: resident.id, form, old_date: latest?.expiration_date ?? null, new_date: date },
    },
  };
}
