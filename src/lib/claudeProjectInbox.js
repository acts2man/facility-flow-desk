// The only editable project summary columns used by the browser.
// A saved chat record is context, never an authorization to run agent code.
export const INBOX_SUMMARY_COLUMNS = Object.freeze([
  "source_url", "title", "chat_status", "area", "owner_label",
  "last_active", "verified_on", "verified_how", "scope", "built",
  "outstanding", "next_step",
]);

export function chatToInboxRow(item) {
  if (!item || item.source !== "claude_chat_tracker" ||
      item.requires_human_triage !== true || item.approved_for_implementation !== false ||
      !item.source_id) throw new TypeError("Only normalized unapproved Chat Tracker projects can be imported");
  return {
    source: item.source, source_id: item.source_id, source_url: item.source_url,
    title: item.title, chat_status: item.status, area: item.area, owner_label: item.owner_label,
    last_active: item.last_active, verified_on: item.verified_on, verified_how: item.verified_how,
    scope: item.scope, built: item.built, outstanding: item.outstanding, next_step: item.next_step,
  };
}

export function inboxEditableSummary(row) {
  if (!row || typeof row !== "object") throw new TypeError("Missing project row");
  return Object.fromEntries(INBOX_SUMMARY_COLUMNS.map(key => [key, row[key] ?? null]));
}

export function storedProjectToDraftSource(row) {
  if (!row || row.source !== "claude_chat_tracker") throw new TypeError("Invalid saved project");
  return {
    ...row, status: row.chat_status,
    requires_human_triage: true, approved_for_implementation: false,
  };
}
