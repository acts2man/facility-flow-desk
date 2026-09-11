import { base44 } from "@/api/base44Client";

// Supabase (via PostgREST) caps EVERY request at 1,000 rows, silently — no
// error, no truncation flag, just fewer rows than asked for. A bare
// `.list(sort, 5000)` or `.filter(query, sort, 10000)` looks like "give me
// everything" but actually returns at most 1,000 rows, and which 1,000
// depends on sort order. This has already caused two production bugs (see
// CLAUDE.md): Deposit Matching silently dropped 266 of 475 deposits, and the
// Profitability Report silently dropped ~1,900 of 2,913 invoices — in both
// cases invisibly, with no error and a plausible-looking (wrong) number on
// screen.
//
// paginate() is the ONE place the offset-loop is written. listAll() /
// filterAll() are convenience wrappers over it for the common case (an entity
// resolved by name). A caller that already holds a resolved entity object, or
// that needs a bounded page count with a "did we hit the bound" signal (e.g.
// a UI truncation banner), should call paginate() directly instead of writing
// its own loop — see DepositMatching.jsx / ExpenseCoding.jsx / HealthCheck.jsx
// for the pattern. Never write a manual offset-loop at a call site.
const PAGE_SIZE = 1000;

/**
 * Page through `entity[method](...argsBeforeLimit, pageSize, offset)` until a
 * page comes back short of `pageSize`, or `maxPages` is reached. `method` is
 * "list" or "filter" — the adapter methods that accept a trailing
 * (limit, offset) pair. Returns `{ rows, cappedOut }`: `cappedOut` is true
 * only when `maxPages` was hit with a full last page, meaning there may be
 * more rows this fetch did NOT read — the signal a "some rows may be missing"
 * banner should key off, as opposed to a plain empty/complete result.
 */
export async function paginate(entity, method, argsBeforeLimit = [], { pageSize = PAGE_SIZE, maxPages = Infinity } = {}) {
  const rows = [];
  for (let page = 0; page < maxPages; page++) {
    const offset = page * pageSize;
    const batch = await entity[method](...argsBeforeLimit, pageSize, offset);
    rows.push(...batch);
    if (batch.length < pageSize) return { rows, cappedOut: false };
  }
  return { rows, cappedOut: true };
}

/**
 * Fetch every row of an entity via base44.entities[entityName].list(),
 * paginating past the 1,000-row PostgREST cap. `sort` is a Base44-style sort
 * string ("-created_date"), or "" for the adapter's default stable order.
 * Returns [] if the entity name doesn't resolve (mirrors the `?.list() ?? []`
 * pattern this replaces) instead of throwing.
 */
export async function listAll(entityName, sort = "") {
  const entity = base44.entities?.[entityName];
  if (!entity) return [];
  return (await paginate(entity, "list", [sort])).rows;
}

/**
 * Fetch every row matching a Base44-style filter query via
 * base44.entities[entityName].filter(), paginating past the 1,000-row
 * PostgREST cap the same way listAll() does.
 */
export async function filterAll(entityName, query, sort = "") {
  const entity = base44.entities?.[entityName];
  if (!entity) return [];
  return (await paginate(entity, "filter", [query, sort])).rows;
}
