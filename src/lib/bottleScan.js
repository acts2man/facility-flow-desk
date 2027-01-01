// Bottle scan rules (pure). A photo of one pharmacy bottle label is read by the AI (edge function read-bottle-label), the screen
// shows what was read, a person picks which medication it belongs to and ticks each value to keep. Only the SUPPLY boxes below can
// ever be saved from a scan; the order itself (drug, dose, frequency, route) is never changed here, only compared and flagged.
import { compareMeds, normDrug } from "@/lib/medMatch";

/** The only medication columns a scan may write. Anything else in a patch is dropped. */
export const SCAN_SAVE_KEYS = ["prescription_number", "refills", "pharmacy", "quantity", "date_filled", "expiration_date", "days_supply", "bottle_start_date"];

/** The label as a {name, dosage, frequency} the same comparison used everywhere else understands. */
export function bottleAsMed(read) {
  return {
    name: read?.drugName || "",
    dosage: [read?.strength, read?.directions].filter(Boolean).join(" "),
    frequency: read?.directions || "",
  };
}

/** Active, non-supply medications whose drug name equals (or starts with) the bottle's. Exact matches first. */
export function matchCandidates(read, meds) {
  const nb = normDrug(read?.drugName);
  if (!nb) return [];
  const rows = (meds || []).filter((m) => m.status === "active" && m.is_supply !== true);
  const exact = rows.filter((m) => normDrug(m.medication_name) === nb);
  const loose = rows.filter((m) => {
    const nm = normDrug(m.medication_name);
    return nm !== nb && nm && (nm.startsWith(nb) || nb.startsWith(nm));
  });
  return [...exact, ...loose];
}

/** Bottle vs the chosen MAR line. Differences are flagged for a person; nothing here changes the order. */
export function bottleCheck(read, med) {
  if (!med) return { same: false, differences: [], cannotTell: [] };
  return compareMeds(bottleAsMed(read), { name: med.medication_name, dosage: med.dosage, frequency: med.frequency, route: med.route });
}

/** What the label offers to put in the supply boxes: [{key, label, value, current}] for every printed value. */
export function proposedSupply(read, med) {
  const offers = [
    ["prescription_number", "Rx number", read?.rxNumber],
    ["refills", "Refills left", read?.refills],
    ["pharmacy", "Pharmacy", read?.pharmacy],
    ["quantity", "Quantity", read?.quantity === null || read?.quantity === undefined ? null : String(read.quantity)],
    ["date_filled", "Filled", read?.dateFilled],
    ["expiration_date", "Expires", read?.discardAfter],
    ["days_supply", "Days of supply", read?.daysSupply],
  ];
  return offers
    .filter(([, , v]) => v !== null && v !== undefined && v !== "")
    .map(([key, label, value]) => ({ key, label, value, current: med ? (med[key] ?? null) : null }));
}

/** A different Rx number from the one already on the MAR line is a flag for a person, not a silent overwrite. */
export function rxConflict(read, med) {
  return !!(read?.rxNumber && med?.prescription_number && String(med.prescription_number).trim() !== String(read.rxNumber).trim());
}

/** Only ticked, allowed keys; types match the columns (smallint, text, date). Returns {} when nothing is ticked. */
export function buildScanPatch(offers, ticked, bottleStart) {
  const patch = {};
  for (const o of offers || []) {
    if (!ticked?.[o.key] || !SCAN_SAVE_KEYS.includes(o.key)) continue;
    patch[o.key] = o.key === "refills" || o.key === "days_supply" ? Number(o.value) : o.value;
  }
  if (bottleStart && /^\d{4}-\d{2}-\d{2}$/.test(bottleStart)) patch.bottle_start_date = bottleStart;
  return patch;
}

export function scanFailureText(reason) {
  switch (reason) {
    case "not_a_bottle_label": return "That does not look like a medication bottle label. Take the photo again with the label filling the picture.";
    case "unreadable_answer": return "The label could not be read. Try a clearer photo, with the label flat and well lit.";
    case "rate_limited": return "Too many bottles were scanned just now. Try again in a little while.";
    case "file_too_large": return "That photo is too big. Take it again.";
    case "not_configured": return "Bottle reading is not set up yet. Tell the CRM team.";
    case "switched_off": return "Bottle scanning is not turned on yet.";
    case "not_allowed": return "Only people who can edit the MAR can scan a bottle.";
    default: return "The bottle could not be read. Try again, or type the values in by hand.";
  }
}
