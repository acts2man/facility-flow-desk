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

// Tables that actually exist in Supabase today. Keep table names (snake_case).
const KNOWN_TABLES = new Set([
  "accounting_customer",
  "accounting_invoice",
  "accounting_payment",
  "app_config",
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
  const table = snakeCase(name);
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
      return data || [];
    },

    // query is a plain equality-match object -> .match(query). -> Array
    async filter(query, sort, limit) {
      if (!isMigrated) return [];
      let q = supabase.from(table).select("*").match(aliasQuery(query));
      q = applySort(q, sort);
      q = applyLimit(q, limit);
      const { data, error } = await q;
      if (error) throw error;
      return data || [];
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
      return data || null;
    },

    // -> created record object
    async create(data) {
      if (!isMigrated) refuseWrite();
      const { data: created, error } = await supabase
        .from(table)
        .insert(data)
        .select()
        .single();
      if (error) throw error;
      return created;
    },

    // -> updated record object
    async update(id, data) {
      if (!isMigrated) refuseWrite();
      const { data: updated, error } = await supabase
        .from(table)
        .update(data)
        .eq("id", id)
        .select()
        .single();
      if (error) throw error;
      return updated;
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
      const { data: created, error } = await supabase
        .from(table)
        .insert(rows)
        .select();
      if (error) throw error;
      return created || [];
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
