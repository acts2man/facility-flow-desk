/**
 * Shared inbox folders (with subfolders) and the rules that file new mail into them.
 * The database decides who can see or change them (20270104124500_shared_inbox_folders_and_rules.sql);
 * this file only holds the pure rules the screen needs. It imports nothing.
 */

export const MAX_FOLDER_DEPTH = 3;

export const RULE_FIELDS = [
  { id: "from_domain", label: "Sender's company (domain)", placeholder: "mastercareplan.com" },
  { id: "from_email", label: "Sender's email address", placeholder: "name@example.com" },
  { id: "subject_contains", label: "Subject contains", placeholder: "invoice" },
];

export function ruleFieldLabel(id) {
  return RULE_FIELDS.find((f) => f.id === id)?.label || id;
}

/** Plain-words description of one rule, e.g. "From @mastercareplan.com". */
export function describeRule(rule) {
  const v = rule?.match_value || "";
  if (rule?.match_field === "from_domain") return `From anyone at @${v}`;
  if (rule?.match_field === "from_email") return `From ${v}`;
  if (rule?.match_field === "subject_contains") return `Subject contains "${v}"`;
  return v;
}

/** Same checks the database makes. Returns an error sentence, or "" when fine. */
export function validateRuleValue(field, value) {
  const v = String(value || "").trim().toLowerCase();
  if (field === "from_domain") {
    return /^@*[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(v) ? "" : "Enter a domain like mastercareplan.com";
  }
  if (field === "from_email") {
    return /^[^@\s<>]+@[^@\s<>]+\.[a-z]{2,}$/.test(v) ? "" : "Enter a full email address";
  }
  if (field === "subject_contains") {
    return v.length >= 2 ? "" : "Enter at least 2 characters";
  }
  return "Choose what the rule looks at";
}

/**
 * Turn flat shared-folder rows into display order: each folder followed by its
 * children, with a `depth` (0 = top). Unknown parents are treated as top level
 * so a row can never disappear from the screen.
 */
export function flattenFolderTree(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const ids = new Set(list.map((r) => r.id));
  const kids = new Map();
  for (const r of list) {
    const p = r.parent_id && ids.has(r.parent_id) ? r.parent_id : null;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(r);
  }
  for (const arr of kids.values()) arr.sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: "base" }));
  const out = [];
  const seen = new Set();
  const walk = (parent, depth) => {
    for (const r of kids.get(parent) || []) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push({ ...r, depth });
      walk(r.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** "MasterCare / Invoices" for a folder id. */
export function folderPath(rows, id) {
  const byId = new Map((rows || []).map((r) => [r.id, r]));
  const parts = [];
  let cur = byId.get(id);
  let guard = 0;
  while (cur && guard++ < 10) {
    parts.unshift(cur.name);
    cur = cur.parent_id ? byId.get(cur.parent_id) : null;
  }
  return parts.join(" / ");
}

/** Can a subfolder be made inside this folder? */
export function canNestUnder(folder) {
  return (folder?.depth ?? 0) + 1 < MAX_FOLDER_DEPTH;
}
