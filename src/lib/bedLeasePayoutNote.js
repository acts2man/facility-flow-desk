/**
 * Bed-lease home note (`bed_lease_facility.notes`) — read-only display helper.
 *
 * The notes field carries the home's payout instructions (who the check is made
 * out to, bank/account routing, "pay to Home Care El Shamah LLC"), so it is
 * surfaced as a callout on the home detail page and inside Record Payout rather
 * than buried at the bottom of the page. Nothing here writes the field.
 */

/** Trimmed note text, or "" when there is nothing worth showing. */
export function payoutNoteText(note) {
  return typeof note === "string" ? note.trim() : "";
}

/** True when the home has a note the payout surfaces should display. */
export function hasPayoutNote(note) {
  return payoutNoteText(note).length > 0;
}
