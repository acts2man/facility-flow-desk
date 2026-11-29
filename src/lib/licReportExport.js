/**
 * The "Document" column of the LIC 602 / 603 / 625 report CSV exports.
 *
 * Owner decision 2026-11-28: the export no longer carries the file's link. The on-screen "View" link is signed when it is
 * clicked and expires in about an hour, and the stored public link stops working once the resident-documents bucket is
 * private, so a link in a downloaded spreadsheet would be dead or, worse, would put a permanent file address into a
 * spreadsheet that gets emailed around. The cell says whether a file is on record, nothing more.
 */
export const FILE_ON_RECORD = "File on record";
export const NO_FILE = "—";

/** CSV cell for one report row's document: a plain note, never the address. */
export function documentCell(rec) {
  return rec?.document_url ? FILE_ON_RECORD : NO_FILE;
}
