// Pure wording rules for the "Are you sure you want to delete this ride?" prompt on the resident
// Transportation tab. No React, no network, no role check.
//
// WHY THIS FILE EXISTS. Before it, the trash icon on a ride deleted the row on the first tap for every
// role, with one exception: a ride that had already been charged to the resident's PNI account showed a
// browser window.confirm. Every other ride - and that is most of them - went with no question at all.
// Owner rule (Troy): there must be an "Are you sure you want to delete this ride?" prompt first, for
// everyone who can delete, not only the Administrator Overseer.
//
// The prompt names the resident and the ride date so the person can see WHICH ride they are about to
// lose. Nothing here decides who may delete (that stays `manage_transportation` in permissions.js) and
// nothing here deletes: the screen calls the delete mutation only from the prompt's Delete button.

import { format } from "date-fns";

const clean = (v) => String(v ?? "").trim();

/** "Jane Doe" for a prompt sentence. A nameless row is never blank. */
export function rideResidentName(resident) {
  const first = clean(resident?.first_name);
  const last = clean(resident?.last_name);
  const both = [first, last].filter(Boolean).join(" ");
  return both || clean(resident?.name) || "this resident";
}

/**
 * "Mar 4, 2027" from a stored 'YYYY-MM-DD'. Noon keeps the calendar day whatever the browser's zone is
 * (the same trick the rest of the tab already uses). A missing or unreadable date is said in words
 * rather than printed as "Invalid Date".
 */
export function rideDateLabel(appt) {
  const raw = clean(appt?.appointment_date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return "no date set";
  const d = new Date(`${raw}T12:00:00`);
  if (Number.isNaN(d.getTime())) return "no date set";
  return format(d, "MMM d, yyyy");
}

export const RIDE_DELETE_TITLE = "Are you sure you want to delete this ride?";

/**
 * What the prompt says about one ride.
 *   { title, body, pniWarning }
 * `body` always names the resident and the ride date. `pniWarning` is the extra sentence that used to be
 * the whole window.confirm - it is kept word for word in meaning, and is "" for a ride with no PNI charge.
 */
export function rideDeletePrompt(appt, resident) {
  const name = rideResidentName(resident);
  const date = rideDateLabel(appt);
  const dated = date === "no date set" ? "with no date set" : `on ${date}`;
  return {
    title: RIDE_DELETE_TITLE,
    body: `This deletes ${name}'s ride ${dated}. It cannot be undone.`,
    pniWarning: appt?.pni_transaction_id
      ? "This ride was charged to the resident's PNI account. Deleting it removes that charge too."
      : "",
  };
}
