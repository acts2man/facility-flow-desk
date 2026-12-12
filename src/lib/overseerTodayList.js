// How one home's row on the overseer's Today list reads. Pure functions, shared by the desktop and phone screens.
//
//   * A walkthrough that was STARTED (status "draft") is not the same as one that never was ("none"): it says "Finish it".
//   * A home whose walkthrough was due on the previous work day and is still not submitted comes back from the database with
//     carried_over = true and carried_from = that due day. It goes to the top of the list for that one day and says so.
//     The database decides which homes are carried (overseer_today, migration 20261212161500); the screen only shows it, and
//     puts carried homes first again in case a caller hands the list over in another order; it never re-sorts the rest.

export const WT_STATUS_LABEL = { none: "Not started", draft: "Started, not finished", submitted: "Submitted" };

export const START_LABEL = "Start this week's walkthrough";
export const FINISH_LABEL = "Finish it";

export const walkthroughStatusLabel = (h) => WT_STATUS_LABEL[h?.walkthrough?.status] || WT_STATUS_LABEL.none;

/** The text on the button, or null when there is nothing to do (already submitted). */
export function walkthroughAction(h) {
  const st = h?.walkthrough?.status;
  if (st === "submitted") return null;
  return st === "draft" ? FINISH_LABEL : START_LABEL;
}

export const isCarriedOver = (h) => h?.carried_over === true;

/** "Carried over from Monday" for a carried home, else "". `carried_from` is a calendar date string (YYYY-MM-DD). */
export function carriedOverLabel(h) {
  if (!isCarriedOver(h)) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(h?.carried_from || ""));
  if (!m) return "Carried over from the last work day";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const day = d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  return `Carried over from ${day}`;
}

/** Carried homes first. Every other home keeps the order it was handed over in (the database sends them by home number). */
export function orderHomes(homes) {
  const list = homes || [];
  return [...list.filter(isCarriedOver), ...list.filter((h) => !isCarriedOver(h))];
}
