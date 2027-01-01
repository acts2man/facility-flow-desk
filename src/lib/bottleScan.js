// Bottle scan rules (pure). A photo of one pharmacy bottle label is read by the AI (edge function read-bottle-label), the screen
// shows what was read, a person picks which medication it belongs to and ticks each value to keep. Only the SUPPLY boxes below can
// ever be saved onto an EXISTING line; its order (drug, dose, frequency, route) is never changed here, only compared and flagged. A scan can
// also fill the form for a NEW medication (newMedFromBottle); a person checks every box and presses Add.
import { compareMeds, describeDifferences, normDrug } from "@/lib/medMatch";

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

const txt = (v) => (v === null || v === undefined ? "" : String(v));

/**
 * The Add Medication form filled from a label, exactly as printed. Anything not read stays "" and is never worked out: route and start
 * date are not on a label, so the person always chooses them. The printed directions go in Frequency, which the MAR prints.
 */
export function newMedFromBottle(read) {
  return {
    medication_name: txt(read?.drugName),
    dosage: txt(read?.strength),
    frequency: txt(read?.directions),
    route: "",
    start_date: "",
    prescribing_physician: txt(read?.prescriber),
    prescription_number: txt(read?.rxNumber),
    refills: txt(read?.refills),
    pharmacy: txt(read?.pharmacy),
    quantity: txt(read?.quantity),
    date_filled: txt(read?.dateFilled),
    expiration_date: txt(read?.discardAfter),
    days_supply: txt(read?.daysSupply),
  };
}

/** What a person must settle before a scanned medication is added: unreadable values, a form that no longer matches the label, a
 *  drug already on the MAR, an Rx number already on another line. [] = nothing found. Plain sentences; nothing is changed. */
export function newMedChecks(read, form, meds) {
  const out = [];
  const missing = new Set(read?.unclear || []);
  if (!read?.drugName) missing.add("drug");
  if (!read?.strength) missing.add("strength");
  if (!read?.directions) missing.add("directions");
  if (missing.size) out.push(`Not readable on the label, left blank: ${[...missing].join(", ")}. Copy it from the bottle, or call the pharmacy.`);
  const vsLabel = compareMeds(bottleAsMed(read), { name: form.medication_name, dosage: form.dosage, frequency: form.frequency });
  for (const d of vsLabel.differences) out.push(`The form no longer matches the label. ${d.note}`);
  for (const m of matchCandidates({ drugName: form.medication_name }, meds)) {
    const r = compareMeds({ name: form.medication_name, dosage: form.dosage, frequency: form.frequency }, { name: m.medication_name, dosage: m.dosage, frequency: m.frequency });
    out.push(`${m.medication_name} ${m.dosage || ""} is already on this MAR.`.replace(/\s+/g, " ") + (r.same ? " It may be the same medication." : ` ${describeDifferences(r)}`));
  }
  const rx = txt(form.prescription_number).trim();
  for (const m of meds || []) {
    if (rx && m.status === "active" && txt(m.prescription_number).trim() === rx) out.push(`Rx number ${rx} is already on ${m.medication_name}.`);
  }
  return out;
}

export function scanFailureText(reason) {
  switch (reason) {
    case "not_a_bottle_label": return "That does not look like a medication bottle label. Take the photo again with the label filling the picture.";
    case "unreadable_answer": return "The label could not be read. Try a clearer photo, with the label flat and well lit.";
    case "rate_limited": return "Too many bottles were scanned just now. Try again in a little while.";
    case "file_too_large": return "That photo is too big. Take it again.";
    case "not_configured": return "Bottle reading is not set up yet. Tell the CRM team.";
    case "switched_off": return "Bottle scanning is not turned on yet.";
    case "not_allowed": return "You can only scan bottles for residents whose MAR you can edit.";
    default: return "The bottle could not be read. Try again, or type the values in by hand.";
  }
}
