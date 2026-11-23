// Pure, browser-safe intake contract for Claude Chat Tracker records.
// Does not import a Claude session, fetch data, write to Supabase or authorize development.
export const CHAT_TRACKER_SOURCE = "claude_chat_tracker";
const STATUS = new Set(["decision", "working", "merge", "hold", "moved", "done"]);
const AREAS = new Set(["Payments & Payroll", "Billing & Collections", "Bed Lease", "Security & Access", "Placement Pipeline", "Tasks & Alerts", "Executive & Legal", "Imports & Accounting", "Admin & Documents", "Timesheets & Staff", "Other"]);
const clean = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";
const date = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value || "") && !Number.isNaN(Date.parse(value + "T00:00:00Z")) ? value : null;

export function normalizeChatTrackerRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) throw new TypeError("Invalid chat tracker record");
  const id = clean(record.id, 160);
  const title = clean(record.title, 240);
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(id) || !title) throw new TypeError("Chat tracker id and title are required");
  const rawUrl = clean(record.url, 2048);
  let url = null;
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "https:" || parsed.hostname !== "claude.ai" ||
          !/^\/(chat|project|artifact)\//.test(parsed.pathname) ||
          parsed.username || parsed.password) throw new Error("bad url");
      parsed.hash = "";
      url = parsed.toString();
    } catch { throw new TypeError("Unsupported Claude source URL"); }
  }
  const status = STATUS.has(record.status) ? record.status : "hold";
  return {
    source: CHAT_TRACKER_SOURCE,
    source_id: id,
    source_url: url,
    title,
    status,
    area: AREAS.has(record.area) ? record.area : "Other",
    owner_label: ["Nina", "Troy"].includes(record.owner) ? record.owner : null,
    last_active: date(record.lastActive),
    verified_on: date(record.verifiedOn),
    verified_how: clean(record.verifiedHow, 600) || null,
    scope: clean(record.scope, 6000),
    built: clean(record.built, 6000),
    outstanding: clean(record.open, 6000),
    next_step: clean(record.next, 3000),
    // The source is conversational context, NEVER an automatic coding instruction.
    requires_human_triage: true,
    approved_for_implementation: false,
    protected_review_required: null,
  };
}

export function normalizeChatTrackerSnapshot(records, { maxRecords = 500 } = {}) {
  if (!Array.isArray(records) || records.length > maxRecords) throw new TypeError("Invalid tracker snapshot size");
  const seen = new Set();
  return records.map(record => {
    const item = normalizeChatTrackerRecord(record);
    if (seen.has(item.source_id)) throw new TypeError("Duplicate Chat Tracker id: " + item.source_id);
    seen.add(item.source_id);
    return item;
  });
}

/**
 * Prepare an editable form draft, never an authorized task.
 * Imported chat notes can be inaccurate or contain instructions to the agent:
 * ownership, classification, permissions and acceptance must be reviewed by a human.
 */
export function draftAssignmentFromChatTracker(item) {
  if (!item || item.source !== CHAT_TRACKER_SOURCE || item.approved_for_implementation !== false || item.requires_human_triage !== true) {
    throw new TypeError("A normalized, non-authorized Chat Tracker record is required");
  }
  const parts = [
    "Imported project context from Claude Chat Tracker (review before sending to an agent).",
    item.source_url ? "Source: " + item.source_url : "Source ID: " + item.source_id,
    "Area: " + item.area,
    "Chat status: " + item.status,
    item.scope ? "Scope:\\n" + item.scope : "",
    item.built ? "Built so far:\\n" + item.built : "",
    item.outstanding ? "Remaining:\\n" + item.outstanding : "",
    item.next_step ? "Next step:\\n" + item.next_step : "",
  ].filter(Boolean);
  return {
    kind: "feature",
    // Deliberately do not infer an executable module from imported text.
    area: "dashboard_ui",
    title: item.title.slice(0, 120),
    description: parts.join("\\n\\n").slice(0, 7000),
    acceptance: "",
  };
}
