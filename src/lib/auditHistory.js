// Plain-language rendering of universal audit_log rows (who / what / when /
// old → new). Shared by the resident Billing › Audit card (RecordAuditHistory)
// and the /audit-log page so both describe a change the same way.
//
// Rows arrive from the list_audit_log RPC (base44.functions.invoke("listAuditLog")),
// which returns the raw audit_log columns plus:
//   resident_name — resolved resident name
//   details       — ordered [{label, value}] with values already humanized
//                   (ids → names, money, dates). On update rows it mixes
//                   identity/context lines (CURRENT values) with the changed
//                   fields, and a change from blank shows only the new value — so
//                   `details` alone cannot tell what changed. field_changes decides
//                   WHICH fields changed; details only supplies nicer text.
// field_changes is {field: {old, new}} on update rows, a full-row snapshot on
// insert/delete rows, and NULL when a save changed nothing.

const LA_TIMEZONE = "America/Los_Angeles";
const ARROW = "→";

/** Timestamp → "Sep 14, 2026, 10:49 AM PDT" in Pacific, regardless of browser tz. */
export function formatPacificDateTime(value) {
  if (!value) return "—";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: LA_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(d);
}

// ── WHO ──────────────────────────────────────────────────────────────────────
//
// The actor is the LOGIN on the audit row (audit_log.actor_email), shown by the
// login owner's name from user_profile — never whoever was physically at the
// keyboard, and never a name typed into a record (e.g. invoice.delivered_by).
//
// audit_log.source values (checked live 2026-09-28):
//   app, user, crm      → a person's login; actor_email is always filled
//   system, automation  → no person; actor_email is always null
export const PERSON_SOURCES = ["app", "user", "crm"];
export const SYSTEM_SOURCES = ["system", "automation"];

export const SYSTEM_TOOLTIP = "Automatic - no person made this change";
export const UNKNOWN_ACTOR = "Unknown (no user recorded)";

/**
 * Build { lower(email) → "First Last" } from user_profile rows
 * (base44.entities.User.filter({ email: { $in: emails } }) — one query per page).
 */
export function buildNameByEmail(profiles) {
  const map = {};
  for (const p of profiles || []) {
    if (!p?.email) continue;
    const name = `${(p.first_name || "").trim()} ${(p.last_name || "").trim()}`.trim();
    if (name) map[String(p.email).toLowerCase()] = name;
  }
  return map;
}

/** Distinct actor emails on a page of rows — the input to that one query. */
export function actorEmails(rows) {
  return [...new Set((rows || []).map(r => r?.actor_email).filter(Boolean))].sort();
}

/**
 * auditActor(row, nameByEmail) → { kind, label, tooltip }
 *   kind "person"  — label is the user_profile full name (email if no match); tooltip is the email
 *   kind "system"  — no actor_email and source is system/automation; render the gray "System" badge
 *   kind "unknown" — no actor_email and any other source; never call these "System"
 */
export function auditActor(row, nameByEmail = {}) {
  const email = row?.actor_email;
  if (email) {
    const name = nameByEmail[String(email).toLowerCase()];
    return { kind: "person", label: name || email, tooltip: email };
  }
  if (SYSTEM_SOURCES.includes(row?.source)) {
    return { kind: "system", label: "System", tooltip: SYSTEM_TOOLTIP };
  }
  return { kind: "unknown", label: UNKNOWN_ACTOR, tooltip: null };
}

// ── WHAT ─────────────────────────────────────────────────────────────────────

const ACTION_LABELS = { insert: "Created", update: "Updated", delete: "Deleted" };

export function auditActionLabel(action) {
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  const s = String(action || "").replace(/_/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "—";
}

const ENTITY_LABELS = {
  billing_profile: "Billing profile",
  accounting_invoice: "Invoice",
  accounting_payment: "Payment",
  resident: "Resident",
};

export function auditEntityLabel(entityType) {
  if (ENTITY_LABELS[entityType]) return ENTITY_LABELS[entityType];
  const s = String(entityType || "record").replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function parseFieldChanges(fc) {
  if (fc == null) return null;
  if (typeof fc === "string") {
    try { return JSON.parse(fc); } catch { return null; }
  }
  return typeof fc === "object" ? fc : null;
}

// Stored codes like "net_15" / "private_pay" read as "net 15" / "private pay".
function humanizeCode(s) {
  return /^[a-z0-9]+(_[a-z0-9]+)+$/.test(s) ? s.replace(/_/g, " ") : s;
}
function humanizeChangeValue(v) {
  return String(v)
    .split(` ${ARROW} `)
    .map(part => humanizeCode(part.trim()))
    .join(` ${ARROW} `);
}

const isBlank = (v) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

// Bookkeeping columns every save touches; not a change anyone made.
const PLUMBING_FIELDS = new Set(["updated_at", "updated_date", "last_edited_at", "last_edited_by"]);

// Label the list_audit_log RPC uses for a field (so its humanized text can be
// reused), and the label we show.
const FIELD_LABELS = {
  payer_alias_id: "Payer",
  payer_name: "Payer",
  rate_amount: "Rate",
  recurring_enabled: "Recurring",
  next_invoice_date: "Next invoice date",
};
const RPC_LABELS = { payer_alias_id: "Payer", rate_amount: "Rate" };
function defaultLabel(key) {
  const s = key.replace(/_id$/, "").replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const fieldLabel = (key) => FIELD_LABELS[key] || defaultLabel(key);
const rpcLabel = (key) => RPC_LABELS[key] || defaultLabel(key);

const MONEY_KEY = /(amount|total|balance|rate)$/;
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function formatScalar(key, v) {
  if (isBlank(v)) return "(blank)";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number" && MONEY_KEY.test(key)) {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(v);
  }
  if (typeof v === "string") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    // Date-only value: the calendar day as-is (no timezone shift).
    if (m) return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return formatPacificDateTime(v);
    return humanizeCode(v);
  }
  if (typeof v === "number") return String(v);
  try { return JSON.stringify(v); } catch { return String(v); }
}

function formatPair(key, pair) {
  const { old: o, new: n } = pair;
  if (isBlank(o) && !isBlank(n)) return `set to ${formatScalar(key, n)}`;
  if (!isBlank(o) && isBlank(n)) return `cleared (was ${formatScalar(key, o)})`;
  return `${formatScalar(key, o)} ${ARROW} ${formatScalar(key, n)}`;
}

const isPair = (v) => v && typeof v === "object" && !Array.isArray(v) && ("old" in v || "new" in v);

/**
 * Manual delivery. The person logged in TYPES the name of whoever physically
 * delivered the invoice into accounting_invoice.delivered_by (e.g. "Jackee",
 * who has no CRM login). That typed name is never the actor; it is described
 * here, credited to the login owner. delivery_status → manual_delivered and
 * delivered_at from the same save fold into this one line.
 */
function deliveryLine(fc, recordedBy) {
  const db = fc.delivered_by;
  if (!isPair(db)) return null;
  const who = recordedBy ? ` (recorded by ${recordedBy})` : "";
  const oldName = isBlank(db.old) ? null : String(db.old);
  const newName = isBlank(db.new) ? null : String(db.new);
  if (!oldName && newName) return `Marked as delivered by ${newName}${who}`;
  if (oldName && newName && oldName !== newName) return `Delivery changed from ${oldName} to ${newName}${who}`;
  if (oldName && !newName) return `Delivered-by name ${oldName} cleared${who}`;
  return null;
}

/**
 * describeAuditChanges(row, { recordedBy }) → { kind, lines: [{label, value}] }
 *
 *   kind "changes"    — update with real field changes (label null = a full sentence)
 *   kind "no_changes" — update whose field_changes is null/empty, or touched only
 *                       bookkeeping columns ("Saved with no changes")
 *   kind "snapshot"   — insert/delete; lines summarize the record's values
 *   kind "none"       — any other event (access, etc.); nothing to list
 *
 * recordedBy is the login owner's display name (auditActor(...).label), used in
 * the manual-delivery sentence.
 */
export function describeAuditChanges(row, { recordedBy } = {}) {
  const fc = parseFieldChanges(row?.field_changes);
  const details = Array.isArray(row?.details) ? row.details : [];

  if (row?.action === "update") {
    const keys = fc ? Object.keys(fc).filter(k => !PLUMBING_FIELDS.has(k)) : [];
    if (keys.length === 0) return { kind: "no_changes", lines: [] };

    const lines = [];
    const handled = new Set();

    const delivery = deliveryLine(fc, recordedBy);
    if (delivery) {
      lines.push({ label: null, value: delivery });
      handled.add("delivered_by");
      handled.add("delivered_at");
      if (isPair(fc.delivery_status) && fc.delivery_status.new === "manual_delivered") {
        handled.add("delivery_status");
      }
    }

    // payer_name and payer_alias_id describe the same change; show it once.
    if (keys.includes("payer_alias_id") && keys.includes("payer_name")) handled.add("payer_name");

    for (const key of keys) {
      if (handled.has(key)) continue;
      const v = fc[key];
      let value;
      if (isPair(v)) {
        // Reuse the RPC's humanized text (ids → names) when it shows the change.
        const d = details.find(x => x?.label === rpcLabel(key));
        const rpcShowsChange = d && typeof d.value === "string"
          && (d.value.includes(ARROW) || d.value.startsWith("cleared (was"));
        value = rpcShowsChange ? humanizeChangeValue(d.value) : formatPair(key, v);
      } else {
        value = formatScalar(key, v);
      }
      lines.push({ label: fieldLabel(key), value });
    }
    // Keep "Payer" first after any delivery sentence — it is what operators look for.
    const rank = (l) => (l.label === null ? 0 : l.label === "Payer" ? 1 : 2);
    lines.sort((x, y) => rank(x) - rank(y)); // stable: other fields keep their order
    return { kind: "changes", lines };
  }

  if (row?.action === "insert" || row?.action === "delete") {
    return {
      kind: "snapshot",
      lines: details
        .filter(d => d && d.label !== "Resident")
        .map(d => ({ label: d.label, value: humanizeChangeValue(d.value) })),
    };
  }

  return { kind: "none", lines: [] };
}

/** One-line plain-English summary for exports: "Updated invoice — Marked as delivered by …; …". */
export function auditSummaryText(row, opts) {
  const { kind, lines } = describeAuditChanges(row, opts);
  const head = `${auditActionLabel(row?.action)} ${auditEntityLabel(row?.entity_type).toLowerCase()}`;
  if (kind === "no_changes") return `${head} — Saved with no changes`;
  const flat = lines.map(l => (l.label ? `${l.label}: ${l.value}` : l.value)).join("; ");
  return flat ? `${head} — ${flat}` : head;
}

// ── FETCH (All / People only / System only) ──────────────────────────────────

export const ACTOR_FILTERS = [
  { value: "all", label: "All" },
  { value: "people", label: "People only" },
  { value: "system", label: "System only" },
];

/**
 * fetchAuditPage(invoke, params, actorFilter, limit, offset) → { total_count, rows }
 *
 * list_audit_log filters on ONE source value, and "people" / "system" are each
 * several sources. Rather than change the RPC, run one call per source, merge
 * newest-first and slice the requested page: each call fetches `offset + limit`
 * rows from 0, which always contains the merged page. total_count is the sum.
 *
 * `params` is the listAuditLog payload WITHOUT limit/offset. When it already
 * pins a source, that source is used alone if it belongs to the chosen group,
 * and the result is empty if it does not.
 *
 * `invoke(params)` must resolve to list_audit_log's { total_count, rows }.
 */
export async function fetchAuditPage(invoke, params, actorFilter, limit, offset) {
  if (!actorFilter || actorFilter === "all") {
    return (await invoke({ ...params, limit, offset })) || { total_count: 0, rows: [] };
  }
  const group = actorFilter === "system" ? SYSTEM_SOURCES : PERSON_SOURCES;
  const sources = params.source ? group.filter(s => s === params.source) : group;
  if (sources.length === 0) return { total_count: 0, rows: [] };
  if (sources.length === 1) {
    return (await invoke({ ...params, source: sources[0], limit, offset })) || { total_count: 0, rows: [] };
  }
  const results = await Promise.all(
    sources.map(source => invoke({ ...params, source, limit: offset + limit, offset: 0 })),
  );
  const total = results.reduce((n, r) => n + (r?.total_count || 0), 0);
  const merged = results
    .flatMap(r => r?.rows || [])
    // Compare instants, not strings: offsets differ across the DST change.
    .sort((a, b) => (new Date(b.occurred_at) - new Date(a.occurred_at)) || String(b.id).localeCompare(String(a.id)));
  return { total_count: total, rows: merged.slice(offset, offset + limit) };
}
