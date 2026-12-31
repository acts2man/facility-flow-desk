// Full Assessment: device-only drafts, required items and step rules.
//
// WHY ON THE DEVICE (decided 2026-12-01, see the PR): nothing in the database
// can hold a half-finished in-person assessment safely today.
//   - LeadDetail, AssessmentSummary, ActivationWizard, lic603Mapping,
//     mcReferralMapping and ConvertToResidentDialog all treat "a row exists in
//     in_person_assessment" as "the assessment is done" (the lead page shows
//     "Edit Full Assessment", the summary and the supplemental tools off the
//     first row; the two form mappings fall back to a non-complete row).
//   - A draft row would therefore read as a finished assessment in all of them.
// So a draft lives in this browser (localStorage), keyed by lead id, and only
// the existing "Complete assessment" mutation ever writes the database.
//
// This module is pure (storage is injected) so the rules are unit-testable.

export const DRAFT_KEY_PREFIX = "inperson-assessment-draft:";
// A draft older than this is ignored and removed (health information should
// not sit on a shared phone indefinitely).
export const DRAFT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
// Never written to the device. The SSN is the one field that is identity
// theft material rather than just health information; it must be typed again
// after a draft restore. (Owner decision pending - see the PR.)
export const DRAFT_EXCLUDED_KEYS = ["ssn"];

export const draftKey = (leadId) => `${DRAFT_KEY_PREFIX}${leadId}`;

function defaultStorage() {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null; // blocked storage (private mode, policy)
  }
}

// Returns { ok, savedAt } - ok=false when the device refused the write.
export function saveDraft(leadId, { form, step }, { storage = defaultStorage(), now = Date.now() } = {}) {
  if (!leadId || !storage) return { ok: false, savedAt: null };
  const safe = { ...form };
  for (const k of DRAFT_EXCLUDED_KEYS) delete safe[k];
  try {
    storage.setItem(draftKey(leadId), JSON.stringify({ v: 1, savedAt: now, step: step ?? 0, form: safe }));
    return { ok: true, savedAt: now };
  } catch {
    return { ok: false, savedAt: null }; // quota / blocked
  }
}

// Returns { form, step, savedAt } or null (none, expired, unreadable).
export function loadDraft(leadId, { storage = defaultStorage(), now = Date.now() } = {}) {
  if (!leadId || !storage) return null;
  try {
    const raw = storage.getItem(draftKey(leadId));
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (!d || d.v !== 1 || typeof d.form !== "object" || d.form === null) return null;
    if (now - Number(d.savedAt || 0) > DRAFT_MAX_AGE_MS) {
      storage.removeItem(draftKey(leadId));
      return null;
    }
    return { form: d.form, step: Number.isInteger(d.step) ? d.step : 0, savedAt: d.savedAt };
  } catch {
    return null;
  }
}

export function clearDraft(leadId, { storage = defaultStorage() } = {}) {
  if (!leadId || !storage) return;
  try { storage.removeItem(draftKey(leadId)); } catch { /* nothing to do */ }
}

// Logout / session end: remove EVERY draft this module stored (all leads).
export function clearAllDrafts({ storage = defaultStorage() } = {}) {
  if (!storage) return;
  try {
    const keys = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(DRAFT_KEY_PREFIX)) keys.push(k);
    }
    keys.forEach((k) => storage.removeItem(k));
  } catch { /* storage blocked: nothing was stored */ }
}

// ── Steps ───────────────────────────────────────────────────────────────────
// The 12 form sections keep their order; the Review & Sign-off step follows.
export const REVIEW_STEP_NAME = "Review & Sign-off";

// ── Required items (unchanged rules, owner-confirmed) ───────────────────────
// weight (Demographics), fall history (Mobility & ADLs), elopement (Psychiatric).
export const REQUIRED_ITEMS = [
  { key: "weight_lbs", label: "Weight", step: 0, stepName: "Demographics", message: "Weight is required to finish" },
  { key: "fall_history", label: "Fall history", step: 2, stepName: "Mobility & ADLs", message: "Fall history is required to finish" },
  { key: "elopement_risk", label: "Elopement risk", step: 5, stepName: "Psychiatric", message: "Elopement risk is required to finish" },
  // Owner rule 2026-12-29: ambulatory status and oxygen are required too. "No oxygen" is an answer (stored as flow rate "N/A").
  { key: "ambulatory_status", label: "Ambulatory status", step: 2, stepName: "Mobility & ADLs", message: "Ambulatory status is required to finish" },
  { key: "oxygen_flow_rate", label: "Oxygen (yes or no)", step: 10, stepName: "Care & Transition", message: "Oxygen is required to finish: choose No oxygen, or enter the flow rate" },
];

// Prohibited condition on the lead (owner rule 2026-12-29): the proposed monthly rate is required, so the approver
// sees the rate together with the condition. Proposed only; nothing here touches billing.
export const PROHIBITED_RATE_ITEM = {
  key: "placement_rate_agreed", label: "Proposed monthly rate (prohibited condition)", step: 11, stepName: "Sign-off",
  message: "A prohibited condition needs a proposed monthly rate to finish",
};
// Oxygen in use (meeting 2026-12-30): cognitive ability is asked and required next to the oxygen answer. It is the
// same cognitive_status field as the Psychiatric step, so the two places always agree.
export const OXYGEN_COGNITIVE_ITEM = {
  key: "cognitive_status", label: "Cognitive ability (oxygen in use)", step: 10, stepName: "Care & Transition",
  message: "Oxygen is in use, so cognitive ability is required to finish",
};
export function requiredItemsFor(ctx = {}) {
  return [
    ...REQUIRED_ITEMS,
    ...(ctx.oxygen ? [OXYGEN_COGNITIVE_ITEM] : []),
    ...(ctx.prohibited ? [PROHIBITED_RATE_ITEM] : []),
  ];
}

export function isRequiredItemMissing(item, form) {
  if (item.key === "placement_rate_agreed") { const n = Number(form?.placement_rate_agreed); return !(Number.isFinite(n) && n > 0); }
  const v = form?.[item.key];
  if (item.key === "weight_lbs") return v === "" || v == null;
  if (item.key === "oxygen_flow_rate") return !String(v ?? "").trim();
  return !v; // fall_history ("Yes"/"No" string) and elopement_risk
}

export function missingRequiredItems(form, ctx = {}) {
  return requiredItemsFor(ctx).filter((it) => isRequiredItemMissing(it, form));
}

export function missingRequiredOnStep(form, step, ctx = {}) {
  return missingRequiredItems(form, ctx).filter((it) => it.step === step);
}

// Only the final step blocks completing; Save & Next never does.
export const canComplete = (form, ctx = {}) => missingRequiredItems(form, ctx).length === 0;

// "Saving..." / "Saved just now" / "Saved 3 min ago"
export function savedLabel(savedAt, now = Date.now()) {
  if (!savedAt) return "";
  const s = Math.max(0, Math.round((now - savedAt) / 1000));
  if (s < 60) return "Saved just now";
  const m = Math.round(s / 60);
  if (m < 60) return `Saved ${m} min ago`;
  return `Saved ${Math.round(m / 60)} h ago`;
}
