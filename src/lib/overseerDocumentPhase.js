// B2 (owner decision 2026-12-02): an Administrator Overseer reads resident documents and cannot add, change or delete one.
// The database refuses her inserts (migration 20261203150000), so the Documents tab no longer offers Upload.
// Turn this on again only in a PR that gives her a narrow, reviewed way to add a document.
export const OVERSEER_DOCUMENT_UPLOAD_ENABLED = false;
