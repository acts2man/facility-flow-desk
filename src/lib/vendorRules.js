/**
 * Vendor-rule shared helpers — creation, application, and origin detection.
 *
 * BACKGROUND: the vendor-rule feature used to be write-only. The inline
 * "Create Rule?" popup on /expense-coding saved `match_pattern + category_id`
 * and nothing else — in particular it never saved `vendor_id` — and no screen
 * ever *applied* the saved rules to transactions already sitting in the queue.
 * So the coding modal kept asking for the vendor on every transaction even
 * after the bookkeeper said "yes, create a rule".
 *
 * The database side is deployed and verified (do not change it here):
 *   - `vendor_rule.match_pattern` is trimmed, enforced by a CHECK constraint.
 *   - `uq_vendor_rule_pattern` is a UNIQUE index on
 *     `(lower(btrim(match_pattern)), match_type) WHERE active` — creating a
 *     duplicate active rule raises SQLSTATE 23505.
 *   - `public.apply_vendor_rules(p_transaction_ids uuid[], p_dry_run boolean)`
 *     returns jsonb `{dry_run, examined, vendor_filled, fully_coded,
 *     needs_facility, ran_at}`. Pass NULL ids to sweep every pending_coding
 *     transaction. It defaults to a dry run.
 *
 * This module is the single client-side entry point for all of that, so the
 * import wizard, the coding page button, and the inline rule popup can never
 * drift apart.
 */
import { supabase } from "@/lib/supabaseClient";

// ── match_type ────────────────────────────────────────────────────────────
// Every live vendor_rule row is "contains", which is also the column's own
// Postgres default AND the semantics apply_vendor_rules implements (a plain
// `ILIKE '%' || match_pattern || '%'`). New rules created from the coding
// screen therefore use "contains" so they (a) behave the way the server
// actually matches and (b) collide with existing rows under
// uq_vendor_rule_pattern instead of silently creating a near-duplicate under a
// different match_type.
export const DEFAULT_MATCH_TYPE = "contains";

/** Trim a pattern exactly the way the DB CHECK constraint expects (btrim). */
export function normalizeRulePattern(value) {
  return String(value ?? "").trim();
}

/**
 * Find an existing rule for a pattern, using the SAME key as
 * uq_vendor_rule_pattern: lower(btrim(match_pattern)) — optionally pinned to a
 * match_type. Inactive rules are ignored because the unique index is partial
 * (`WHERE active`), so only active rows can actually collide.
 *
 * Leave `matchType` undefined to match on the pattern alone — that's what the
 * "should I even offer to create a rule?" check wants, so a pattern that
 * already has a rule under any match_type doesn't re-prompt the bookkeeper.
 */
export function findRuleForPattern(rules, pattern, matchType) {
  const key = normalizeRulePattern(pattern).toLowerCase();
  if (!key) return null;
  const list = Array.isArray(rules) ? rules : [];
  return (
    list.find(
      (r) =>
        r?.active !== false &&
        normalizeRulePattern(r?.match_pattern).toLowerCase() === key &&
        (matchType === undefined ||
          (r?.match_type || DEFAULT_MATCH_TYPE) === matchType),
    ) || null
  );
}

/** User-facing copy for a uq_vendor_rule_pattern collision. */
export const DUPLICATE_RULE_MESSAGE = "A rule already exists for this payee";

/**
 * True when an error is the unique-index violation from uq_vendor_rule_pattern
 * (or any 23505 on vendor_rule). The Supabase adapter rethrows the raw
 * PostgrestError, so `code` is normally present; the text fallbacks cover the
 * cases where the error has been wrapped into a plain Error along the way.
 */
export function isDuplicateRuleError(err) {
  if (!err) return false;
  if (err.code === "23505") return true;
  const text = [err.message, err.details, err.hint].filter(Boolean).join(" ").toLowerCase();
  return (
    text.includes("uq_vendor_rule_pattern") ||
    (text.includes("duplicate key") && text.includes("vendor_rule"))
  );
}

// ── apply_vendor_rules ────────────────────────────────────────────────────

/** Coerce the RPC's jsonb payload into stable camelCase counters. */
export function normalizeApplyResult(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    dryRun: r.dry_run !== false,
    examined: n(r.examined),
    vendorFilled: n(r.vendor_filled),
    fullyCoded: n(r.fully_coded),
    needsFacility: n(r.needs_facility),
    // Pending rows of a manual-only bank account (e.g. Chase 1053 Bed Lease): skipped, never coded.
    manualOnlySkipped: n(r.manual_only_skipped),
    ranAt: r.ran_at || null,
  };
}

/**
 * Run the deployed apply_vendor_rules RPC.
 *
 * @param {object}   opts
 * @param {string[]} [opts.transactionIds] specific bank_transaction ids, or
 *   null/omitted to sweep every pending_coding transaction.
 * @param {boolean}  [opts.dryRun=true] mirrors the RPC's own safe default —
 *   nothing is written unless the caller explicitly passes false.
 */
export async function applyVendorRules({ transactionIds = null, dryRun = true } = {}) {
  const { data, error } = await supabase.rpc("apply_vendor_rules", {
    p_transaction_ids: transactionIds && transactionIds.length ? transactionIds : null,
    p_dry_run: dryRun,
  });
  if (error) throw new Error(error.message || "Could not apply vendor rules");
  return normalizeApplyResult(data);
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * One-line human summary of an apply run, e.g.
 *   "87 vendors matched, 12 fully coded, 75 need a home"
 * "Need a home" = a rule matched but no single facility could be resolved for
 * the transaction's LLC, so it stays in the coding queue for a human.
 */
export function describeApplyResult(counts) {
  const c = counts || {};
  if (!c.examined) return "no transactions matched a vendor rule";
  const parts = [
    `${plural(c.vendorFilled || 0, "vendor")} matched`,
    `${c.fullyCoded || 0} fully coded`,
    `${c.needsFacility || 0} need a home`,
  ];
  // A skipped manual-only row is NOT "need a home": say what actually happened.
  if (c.manualOnlySkipped > 0) parts.push(`${c.manualOnlySkipped} skipped: ${MANUAL_ONLY_SKIP_REASON}`);
  return parts.join(", ");
}

/** Plain wording for rows left alone because their bank account is manual-only. */
export const MANUAL_ONLY_SKIP_REASON = "Bed Lease account is manual only";

// ── Rule origin (auto vs hand coding) ─────────────────────────────────────

/**
 * apply_vendor_rules stamps every allocation it writes with this note prefix
 * (followed by the rule's match_pattern). It is the ONLY marker distinguishing
 * machine coding from hand coding — transaction_allocation has no origin
 * column — so keep this string byte-identical to the RPC's INSERT.
 */
export const AUTO_CODED_NOTE_PREFIX = "Auto-coded by vendor rule: ";

/** True when this allocation was written by apply_vendor_rules. */
export function isAutoCodedAllocation(alloc) {
  return typeof alloc?.notes === "string" && alloc.notes.startsWith(AUTO_CODED_NOTE_PREFIX);
}

/** The match_pattern that auto-coded this allocation, or null. */
export function autoCodedRulePattern(alloc) {
  if (!isAutoCodedAllocation(alloc)) return null;
  return alloc.notes.slice(AUTO_CODED_NOTE_PREFIX.length).trim() || null;
}

/**
 * Set of bank_transaction_ids that have at least one auto-coded allocation.
 * Built once per allocations fetch so table rows are an O(1) lookup.
 */
export function autoCodedTransactionIds(allocations) {
  const ids = new Set();
  (Array.isArray(allocations) ? allocations : []).forEach((a) => {
    if (a?.bank_transaction_id && isAutoCodedAllocation(a)) ids.add(a.bank_transaction_id);
  });
  return ids;
}
