/**
 * Everything done to an admission form AFTER docxtemplater has filled its tokens, in one place, so the resident
 * packet and the lead packet can never differ. Order matters:
 *   1. rate form answers and packet choices (they tick boxes)
 *   2. responsible party, then the resident's name (the second also gives every box its own font run)
 *   3. fee wording
 *   4. signing colors, last, so they see the finished text
 *
 * Returns `error` when the form must not be saved (rate answers that could not be placed) and `warnings` for
 * anything the person has to write in by hand.
 */
import { applyRateForm, type RateFormInput, type RateVariant } from "./rateForm.ts";
import { patchChoicesXml, patchResponsiblePartyXml, responsibleName, type PacketDetails, type ResponsibleParty } from "./admissionPacketDetails.ts";
import { patchSignatureXml } from "./admissionSignatureNames.ts";
import { patchFeeWordingXml } from "./admissionFeeWording.ts";
import { applySignerHighlights } from "./admissionSignerSpots.ts";

export type FinishInput = {
  formKey: string;
  variant: string;
  residentName: string;
  rateForm: RateFormInput | null;
  details: PacketDetails | null;
  responsibleParty: ResponsibleParty | null;
};

const DOC = "word/document.xml";

/** The rate form dialog has its own responsible party box; what was typed (or cleared) there wins on that form. */
function partyForForm(f: FinishInput): ResponsibleParty | null {
  const typed = f.formKey === "rate_disclosure" ? f.rateForm?.responsible_party : undefined;
  if (typeof typed !== "string") return f.responsibleParty;
  const name = responsibleName(typed, f.residentName);
  return name ? { relationship: "", phone: "", email: "", address: "", ...f.responsibleParty, name } : null;
}

// deno-lint-ignore no-explicit-any
export function finishAdmissionForm(zip: any, f: FinishInput): { error?: string; warnings: string[] } {
  if (f.formKey === "rate_disclosure" && f.rateForm) {
    const res = applyRateForm(zip, f.rateForm, f.variant as RateVariant);
    if (res.errors.length) return { error: `Rate form: ${res.errors.join(" ")}`, warnings: [] };
    if (res.missing.length) {
      return {
        error: `The rate form template does not match what the CRM expects, so these answers could not be placed: ${res.missing.join(", ")}. ` +
          "Nothing was saved for this form. Generate it blank and fill it in by hand, and ask for the template to be checked.",
        warnings: [],
      };
    }
  }
  const file = zip.file(DOC);
  if (!file) return { error: "The form file has no document body.", warnings: [] };

  const choices = patchChoicesXml(file.asText(), f.formKey, f.details);
  const responsible = partyForForm(f);
  const party = patchResponsiblePartyXml(choices.xml, f.formKey, responsible);
  const named = patchSignatureXml(party.xml, f.residentName);
  const fees = patchFeeWordingXml(named.xml);
  const painted = applySignerHighlights(fees.xml, { hasResponsibleParty: !!responsible, answered: choices.placed });
  zip.file(DOC, painted.xml);

  const warnings = [...choices.missing, ...party.missing].map((m) => `${m}: could not be placed on the form. Please write it in by hand.`);
  if (f.formKey === "fee_schedule" && !fees.counts.credit && !fees.counts.ach) {
    warnings.push("The card and ACH fee lines were not found, so their wording was not updated.");
  }
  if (!painted.spots) warnings.push("No signing areas were found to highlight.");
  return { warnings };
}
