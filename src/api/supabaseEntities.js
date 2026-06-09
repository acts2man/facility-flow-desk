// Supabase entity-data adapter (strangler migration).
//
// This module reproduces the Base44 `base44.entities.*` interface on top of
// the Supabase JS client, so the React app's existing read/write call sites
// keep working unchanged while their data source moves from Base44 to
// Supabase. Return shapes match Base44 EXACTLY:
//   - list / filter / bulkCreate -> Array
//   - get                        -> single record object (or null)
//   - create / update            -> the affected record object
//   - delete                     -> { success: true }
//   - schema                     -> throws (not supported here)
//
// Only tables in KNOWN_TABLES are backed by Supabase. Any entity whose table
// is not yet migrated reads as empty ([] / null) and throws on write, so the
// boundary of the migration is explicit and loud rather than silent.

// Entity name -> table name: insert "_" on lower->upper boundaries and
// lowercase. Pure-acronym names (e.g. "LLC") have no lower->upper boundary
// and therefore collapse to a single lowercase token ("llc").
function snakeCase(name) {
  return name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
}

// Base44 entity name -> Supabase table name, for cases where the table name
// is NOT a simple snake_case of the entity name. Consulted BEFORE snakeCase().
// Example: the Base44 `User` entity is backed by the `user_profile` table.
const ENTITY_ALIASES = {
  User: "user_profile",
};

// Resolve a Base44 entity name to its Supabase table: alias first, else snake.
function tableFor(name) {
  return ENTITY_ALIASES[name] || snakeCase(name);
}

// Tables that actually exist in Supabase today. Keep table names (snake_case).
const KNOWN_TABLES = new Set([
  "accounting_customer",
  "accounting_invoice",
  "accounting_payment",
  "app_config",
  "user_profile",
  "assignment",
  "bed",
  "billing_contact",
  "billing_entity",
  "billing_profile",
  "facility",
  "invoice_line_item",
  "invoice_sequence",
  "llc",
  "payer_alias",
  "resident",
  "resident_hold_event",
  "room",
  "lead",
  "bank_account",
  "bank_transaction",
  "bank_payment_match",
  "expense_category",
  "vendor",
  "vendor_rule",
  "collection_case",
  "collection_effort",
  "staff",
  "staff_role_assignment",
  "timecard",
  "disbursement_batch",
  "disbursement_entry",
]);

// Base44 field names that differ from the Supabase column names. Applied to
// both sort fields and equality-query keys before hitting Supabase.
const FIELD_ALIASES = {
  created_date: "created_at",
  updated_date: "updated_at",
};

function aliasField(field) {
  return FIELD_ALIASES[field] || field;
}

// Map every key of a plain equality-match object through FIELD_ALIASES.
function aliasQuery(query) {
  const out = {};
  for (const [key, value] of Object.entries(query || {})) {
    out[aliasField(key)] = value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Per-entity field mapping (distinct from the global FIELD_ALIASES above).
// Some Supabase tables use column names that differ from the Base44 entity
// shape the React app expects. Each entry may define:
//   - mapWrite(payload) : transform an OUTBOUND record before insert/update —
//                         rename columns and DROP keys that aren't real columns
//                         so the write doesn't error.
//   - mapRead(row)      : transform an INBOUND row into the Base44 shape.
// Entities with no entry pass through untouched. Keyed by TABLE name
// (post-ENTITY_ALIASES) so both this entity adapter and the auth shim in
// base44Client.js share one mapping.
// ---------------------------------------------------------------------------
const ENTITY_FIELD_MAP = {
  user_profile: {
    mapWrite(data) {
      const out = { ...(data || {}) };
      // Base44 calls it profile_picture_url; the column is profile_photo_url.
      if ("profile_picture_url" in out) {
        out.profile_photo_url = out.profile_picture_url;
        delete out.profile_picture_url;
      }
      // These arrive from the profile UI / Base44-User shape but are NOT
      // user_profile columns — drop them so the write doesn't error.
      delete out.full_name;
      delete out.profile_completed;
      delete out.is_admin;
      return out;
    },
    mapRead(row) {
      if (!row) return row;
      const first = (row.first_name || "").trim();
      const last = (row.last_name || "").trim();
      const fullName = `${first} ${last}`.trim() || row.email || "";
      return {
        ...row,
        // Expose the Base44-shaped fields the app reads.
        profile_picture_url: row.profile_photo_url ?? null,
        full_name: fullName,
      };
    },
  },
};

// Apply a table's outbound write mapping (identity if none defined).
export function mapEntityWrite(table, data) {
  const m = ENTITY_FIELD_MAP[table];
  return m && m.mapWrite ? m.mapWrite(data) : data;
}

// Apply a table's inbound read mapping to a single row (identity if none).
export function mapEntityRead(table, row) {
  const m = ENTITY_FIELD_MAP[table];
  return m && m.mapRead ? m.mapRead(row) : row;
}

// Apply a table's inbound read mapping across an array of rows.
function mapReadList(table, rows) {
  const m = ENTITY_FIELD_MAP[table];
  if (!m || !m.mapRead) return rows || [];
  return (rows || []).map((r) => m.mapRead(r));
}

// sort is a string; a leading "-" means descending (Base44 convention).
function applySort(builder, sort) {
  if (!sort || typeof sort !== "string") return builder;
  const descending = sort.startsWith("-");
  const field = aliasField(descending ? sort.slice(1) : sort);
  return builder.order(field, { ascending: !descending });
}

function applyLimit(builder, limit) {
  if (typeof limit === "number") return builder.limit(limit);
  return builder;
}

function makeEntity(supabase, name) {
  const table = tableFor(name);
  const isMigrated = KNOWN_TABLES.has(table);

  const refuseWrite = () => {
    throw new Error(`[Supabase adapter] Entity '${name}' not yet migrated`);
  };

  return {
    // -> Array
    async list(sort, limit) {
      if (!isMigrated) return [];
      let query = supabase.from(table).select("*");
      query = applySort(query, sort);
      query = applyLimit(query, limit);
      const { data, error } = await query;
      if (error) throw error;
      return mapReadList(table, data);
    },

    // query is a plain equality-match object -> .match(query). -> Array
    async filter(query, sort, limit) {
      if (!isMigrated) return [];
      let q = supabase.from(table).select("*").match(aliasQuery(query));
      q = applySort(q, sort);
      q = applyLimit(q, limit);
      const { data, error } = await q;
      if (error) throw error;
      return mapReadList(table, data);
    },

    // -> single record object or null
    async get(id) {
      if (!isMigrated) return null;
      const { data, error } = await supabase
        .from(table)
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error) throw error;
      return data ? mapEntityRead(table, data) : null;
    },

    // -> created record object
    async create(data) {
      if (!isMigrated) refuseWrite();
      const { data: created, error } = await supabase
        .from(table)
        .insert(mapEntityWrite(table, data))
        .select()
        .single();
      if (error) throw error;
      return mapEntityRead(table, created);
    },

    // -> updated record object
    async update(id, data) {
      if (!isMigrated) refuseWrite();
      const { data: updated, error } = await supabase
        .from(table)
        .update(mapEntityWrite(table, data))
        .eq("id", id)
        .select()
        .single();
      if (error) throw error;
      return mapEntityRead(table, updated);
    },

    // -> { success: true }
    async delete(id) {
      if (!isMigrated) refuseWrite();
      const { error } = await supabase.from(table).delete().eq("id", id);
      if (error) throw error;
      return { success: true };
    },

    // -> Array of created records
    async bulkCreate(rows) {
      if (!isMigrated) refuseWrite();
      const mapped = (rows || []).map((r) => mapEntityWrite(table, r));
      const { data: created, error } = await supabase
        .from(table)
        .insert(mapped)
        .select();
      if (error) throw error;
      return mapReadList(table, created);
    },

    schema() {
      throw new Error("schema() not supported by Supabase adapter");
    },

    subscribe() {
      // Real-time isn't implemented in the Supabase adapter yet; return a no-op unsubscribe.
      const unsubscribe = () => {};
      unsubscribe.unsubscribe = () => {};
      return unsubscribe;
    },

    unsubscribe() {},
  };
}

// Returns a Proxy keyed by entity name: `entities.Resident`, `entities.LLC`,
// etc. Each distinct entity object is created once and cached.
export function makeSupabaseEntities(supabase) {
  const cache = new Map();
  return new Proxy(
    {},
    {
      get(_target, prop) {
        // Ignore symbol access (e.g. thenable probes) — adapter is not a promise.
        if (typeof prop !== "string") return undefined;
        if (!cache.has(prop)) {
          cache.set(prop, makeEntity(supabase, prop));
        }
        return cache.get(prop);
      },
    },
  );
}

export default makeSupabaseEntities;
