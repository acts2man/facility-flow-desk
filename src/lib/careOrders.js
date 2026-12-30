// Repositioning every 2 hours (a care order on the MAR) and the placement rate check. Pure rules, no network.
// The database twin is migration 20261230194700_resident_reposition_orders.sql; careOrders.test.js pins the two together.

/** Health flags that start "Reposition every 2 hours" on their own. */
export const REPOSITION_FLAG_NAMES = ["BEDRIDDEN", "PRESSURE WOUND"];
/** Hospice alone only asks the home's overseer or an administrator. */
export const HOSPICE_FLAG_NAME = "HOSPICE";

/** Same mapping as public.care_order__flag_kind(). */
export function careFlagKind(name) {
  const n = String(name || "").trim().toUpperCase();
  if (n === "BEDRIDDEN" || n === "BED RIDDEN") return "bedridden";
  if (n === "PRESSURE WOUND" || n === "PRESSURE WOUNDS") return "pressure_wound";
  if (n === "HOSPICE") return "hospice";
  return null;
}

/** The 12 turns of a day, every 2 hours from midnight. */
export const REPOSITION_TIMES = Array.from({ length: 12 }, (_, i) => {
  const h = i * 2;
  const hr = h % 12 === 0 ? 12 : h % 12;
  return `${hr}:00 ${h < 12 ? "AM" : "PM"}`;
});

export const STARTED_REASON_LABELS = {
  bedridden: "Bedridden flag",
  pressure_wound: "Pressure wound flag",
  hospice_confirmed: "Hospice, confirmed as needed",
  manual: "Added by hand",
};

/** What the MAR card should show, from care_order_read()'s answer. */
export function repositionCardState(data) {
  if (!data) return { show: false };
  const orders = Array.isArray(data.orders) ? data.orders : [];
  const reviews = Array.isArray(data.reviews) ? data.reviews : [];
  const active = orders.find((o) => o.status === "active") || null;
  const openReviews = reviews.filter((r) => r.status === "open");
  const removedQuestion = openReviews.find((r) => r.kind === "flag_removed") || null;
  const hospiceOpen = openReviews.find((r) => r.kind === "hospice_reposition") || null;
  const hospiceAnsweredNo = reviews.some((r) => r.kind === "hospice_reposition" && r.status === "answered" && r.answer === "no");
  // Ask the hospice question when there is an open one, or the flag is on with no line and nobody said "not needed" yet.
  const askHospice = !active && !!data.has_hospice_flag && (!!hospiceOpen || !hospiceAnsweredNo);
  // The room is described in Home Setup; a bedridden resident in a room not set as bedridden is worth a look (never changed here).
  const roomMismatch = !!data.has_bedridden_flag && data.room_level !== "bedridden";
  const ended = orders.filter((o) => o.status === "ended");
  const show = !!active || askHospice || !!removedQuestion || ended.length > 0 || roomMismatch;
  return { show, active, removedQuestion, askHospice, roomMismatch, ended, canAnswer: !!data.can_answer };
}

/**
 * Why a placement lead needs a rate check: bedridden, hospice or wounds in either assessment. [] = none.
 * Same conditions as the triggers on pre_assessment and in_person_assessment.
 */
export function leadCareRateReasons(pre, inPerson) {
  const out = new Set();
  const p = pre || {};
  const ip = inPerson || {};
  if (p.flag_bedridden === true || ip.ambulatory_status === "Bedridden") out.add("Bedridden");
  if (p.flag_hospice === true || ip.hospice_enrolled === true) out.add("Hospice");
  if (p.flag_wound_care === true || ip.wounds_present === true) out.add("Wounds");
  return [...out];
}
