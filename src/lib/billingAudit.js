import { base44 } from "@/api/base44Client";

/**
 * resolveCurrentActor(base44)
 *
 * Drop-in replacement for `base44.auth.me()` at audit-write call sites.
 * Returns a user object enriched with first_name / last_name / full_name
 * fetched from the User entity row, matching what AuthContext exposes via
 * useAuth().
 *
 * Why this exists: `base44.auth.me()` returns a thin auth-token object
 * that lacks first_name / last_name. The fields live on the separate User
 * entity row. AuthContext (src/lib/AuthContext.jsx:135–154) does this
 * enrichment for the React tree; this helper does the same for any async
 * caller that can't use hooks (event handlers, non-component helpers).
 *
 * Without this enrichment, displayActor() falls through to user.name —
 * which Base44 auto-populates from the email username — producing audit
 * rows like "reputationanalysts" instead of "Nina Johnson".
 *
 * Errors are swallowed; on any failure, returns the raw auth.me() result
 * (or null) so callers degrade gracefully to displayActor's existing
 * fallback chain.
 */
export async function resolveCurrentActor(client = base44) {
  let me;
  try {
    me = await client.auth.me();
  } catch {
    return null;
  }
  if (!me?.id) return me || null;
  // Always enrich from User entity — first_name/last_name are the real names.
  // Do NOT skip when full_name is set: the platform auto-populates full_name
  // from the email username (e.g. "reputationanalysts"), which is NOT a human name.
  try {
    const entityRows = await client.entities.User.filter({ id: me.id });
    const entity = entityRows?.[0];
    if (entity) {
      me.first_name = entity.first_name || me.first_name;
      me.last_name = entity.last_name || me.last_name;
      me.full_name = entity.full_name || me.full_name;
      me.display_name = entity.display_name || me.display_name;
    }
  } catch { /* swallow; degrade gracefully */ }
  return me;
}

/**
 * displayActor(user)
 *
 * Resolve a human-readable display name from a User entity object (typically
 * the return value of base44.auth.me()).
 *
 * Resolution order — first_name+last_name PRECEDES user.name because Base44
 * auto-populates user.name with the email username when no display name is
 * set. That auto-fill produced confusing audit rows like "reputationanalysts"
 * and "sacramentoseniorcare1" instead of the human's actual name. The
 * first_name and last_name fields hold the human's actual name and are
 * preferred when populated.
 *
 *   1. `${user.first_name} ${user.last_name}` — real name from User entity row
 *   2. user.display_name
 *   3. user.full_name  ← deprioritized; often platform email-username (e.g. "reputationanalysts")
 *   4. user.name  ← last resort; often email-derived
 *   5. "Unknown User (<first-8-chars-of-id>)" + console.warn
 *
 * NEVER falls back to email (Patricia Greene incident invariant).
 *
 * When the resolution falls through to step 5, a console.warn fires so the
 * underlying data-hygiene issue (User row missing name fields) surfaces.
 */
export function displayActor(user) {
  if (!user) return "Unknown User";
  const composed = `${user.first_name || ""} ${user.last_name || ""}`.trim();
  if (composed) return composed;
  if (user.display_name && String(user.display_name).trim()) return String(user.display_name).trim();
  if (user.full_name && String(user.full_name).trim()) return String(user.full_name).trim();
  if (user.name && String(user.name).trim()) return String(user.name).trim();
  const idShort = user.id ? String(user.id).slice(0, 8) : "no-id";
  console.warn("[displayActor] User has no name field populated — falling back to 'Unknown User (id)'. Data-hygiene: set first_name/last_name on User row.", { user_id: user.id, email: user.email });
  return `Unknown User (${idShort})`;
}

/**
 * Log a billing audit event.
 * All billing mutations should call this.
 *
 * `performed_by` should be a display name resolved via displayActor(user),
 * not a raw email. If omitted, this function logs a console.warn and falls
 * back to "Unknown" — do NOT silently catch this; fix the call site.
 */
export async function logBillingAudit({ resident_id, entity_type, entity_id, action, notes, performed_by, field_changes }) {
  try {
    if (!performed_by) {
      console.warn("[logBillingAudit] performed_by missing — falling back to 'Unknown'. Fix the call site to pass displayActor(user).", { resident_id, entity_type, entity_id, action });
    }
    await base44.entities.BillingAuditLog.create({
      resident_id,
      entity_type,
      entity_id,
      action,
      notes: notes || undefined,
      field_changes: field_changes || undefined,
      performed_by: performed_by || "Unknown",
      performed_at: new Date().toISOString(),
    });
  } catch (err) {
    console.warn("Billing audit log failed (non-fatal):", err.message);
  }
}

// ─── Display helpers for audit / activity logs ────────────────────────────
// These helpers exist so audit-log renderers don't have to reinvent ID-to-
// name resolution inline. Use them anywhere a stored `field_changes` JSON
// blob or a freeform activity-log description needs to be rendered to the
// operator.
//
// Design:
//   - `formatChangeValue(value)` normalises a single value — scalar, null,
//     "X → Y" already-flattened string, or {before, after} / {from, to}
//     object — into a single readable string.
//   - `formatFieldChange(key, value, lookups)` renders one "key: value"
//     entry, with ID-field resolution against a whitelist of known fields.
//     The whitelist (predictability over forward-compatibility): keys ending
//     in `_id` that we explicitly know about are resolved via the matching
//     lookup map; any other `_id` we leave as-is so the operator at least
//     sees the raw id rather than nothing.
//   - `buildResidentMap(residents)` / `buildBillingProfileMap(profiles,
//     payerAliases)` are thin map builders that other components can reuse
//     so we don't reinvent the lookup inline everywhere.

const ID_FIELD_RENDERERS = {
  billing_profile_id: { label: "billing profile", source: "billingProfileById" },
  resident_id:        { label: "resident",        source: "residentById"        },
  payer_alias_id:     { label: "payer",           source: "payerAliasById"      },
  invoice_id:         { label: "invoice",         source: "invoiceById"         },
  facility_id:        { label: "facility",        source: "facilityById"        },
  bed_id:             { label: "bed",             source: "bedById"             },
  staff_id:           { label: "staff",           source: "staffById"           },
};

/**
 * Normalise a single change value into a display string.
 *
 *   "open"                            → "open"
 *   "open → paid"                     → "open → paid"   (idempotent)
 *   { old: "open",    new: "paid" }   → "open → paid"
 *   { before: "open", after: "paid" } → "open → paid"
 *   { from: "open",   to: "paid" }    → "open → paid"
 *   null                              → "(null)"
 *   undefined                         → "(none)"
 *   42                                → "42"
 *   any other object                  → JSON.stringify(value)
 */
export function formatChangeValue(value) {
  if (value === null) return "(null)";
  if (value === undefined) return "(none)";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    // {old, new} — the shape the universal audit_log recorder writes for updates.
    if ("old" in value || "new" in value) {
      const a = "old" in value ? formatChangeValue(value.old) : "(none)";
      const b = "new" in value ? formatChangeValue(value.new) : "(none)";
      return `${a} → ${b}`;
    }
    // {before, after} or {from, to}
    if ("before" in value || "after" in value) {
      const a = "before" in value ? formatChangeValue(value.before) : "(none)";
      const b = "after" in value ? formatChangeValue(value.after) : "(none)";
      return `${a} → ${b}`;
    }
    if ("from" in value || "to" in value) {
      const a = "from" in value ? formatChangeValue(value.from) : "(none)";
      const b = "to" in value ? formatChangeValue(value.to) : "(none)";
      return `${a} → ${b}`;
    }
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

/**
 * Render a single field_changes (key, value) pair to "label: value".
 *
 * Known ID fields are resolved against the provided `lookups` maps and shown
 * with a friendly label ("billing profile: Private Pay" instead of
 * "billing_profile_id: 6a0d…"). Unknown keys fall back to a snake_case-
 * stripped label and `formatChangeValue` rendering.
 *
 * `lookups` shape:
 *   {
 *     billingProfileById: { [id]: "Private Pay (Resident's Portion)" },
 *     residentById:       { [id]: "Ann Webb" },
 *     payerAliasById:     { [id]: "Kaiser" },
 *     invoiceById:        { [id]: "LLC0001-INV-2026-0006" },
 *     facilityById:       { [id]: "Sacramento Senior Care #23" },
 *     bedById:            { [id]: "Room 2 / Bed A" },
 *     staffById:          { [id]: "Maria Garcia" },
 *   }
 *
 * Resolution falls back to the raw id (never undefined) when the lookup
 * misses, so the operator always sees something.
 */
export function formatFieldChange(key, value, lookups = {}) {
  const renderer = ID_FIELD_RENDERERS[key];
  if (renderer && typeof value === "string" && value) {
    const map = lookups[renderer.source] || {};
    const resolved = map[value] || value; // fall back to raw id
    return `${renderer.label}: ${resolved}`;
  }
  // Pretty-print the key by stripping `_id` suffix and underscores.
  const prettyKey = key.replace(/_id$/, "").replace(/_/g, " ");
  return `${prettyKey}: ${formatChangeValue(value)}`;
}

/** Build { id → "First Last" } for resident-id resolution. */
export function buildResidentMap(residents) {
  const map = {};
  for (const r of residents || []) {
    if (!r?.id) continue;
    const name = `${r.first_name || ""} ${r.last_name || ""}`.trim();
    map[r.id] = name || `Resident (${String(r.id).slice(0, 8)})`;
  }
  return map;
}

/**
 * Build { id → "Payer Label" } for billing-profile-id resolution.
 *
 * Resolution chain matches the inline pattern used elsewhere in the
 * codebase: profile.payer_name → PayerAlias.alias (by payer_alias_id) →
 * raw profile id as last resort.
 */
export function buildBillingProfileMap(profiles, payerAliases) {
  const aliasById = {};
  for (const a of payerAliases || []) {
    if (a?.id) aliasById[a.id] = a;
  }
  const map = {};
  for (const p of profiles || []) {
    if (!p?.id) continue;
    const alias = p.payer_alias_id ? aliasById[p.payer_alias_id] : null;
    map[p.id] = p.payer_name || alias?.alias || `Profile (${String(p.id).slice(0, 8)})`;
  }
  return map;
}
