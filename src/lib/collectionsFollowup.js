/**
 * collectionsFollowup — reading back the follow-up date the DATABASE chose.
 *
 * THE CADENCE IS NOT A FORM FIELD ANY MORE.
 * `collections_followup_rule` holds the policy — outcome, contact method and
 * payer kind in, days until the next touch out — and the AFTER INSERT trigger
 * `apply_collection_effort_followup()` applies it to
 * `collection_case.next_follow_up_date` the moment an effort lands. Nobody has
 * to remember that a voicemail comes back in 3 days, that an emailed family
 * contact comes back in 2 and an emailed organisation in 5, or that a promise
 * surfaces the day BEFORE the promised date. Asking the operator to type a date
 * is asking them to re-derive a rule the database already ran, and every typed
 * date that disagrees with the rule is the cadence quietly drifting.
 *
 * SO THIS MODULE NEVER DECIDES ANYTHING. It reads.
 * The date shown after a save is the one fetched back off the case. These
 * helpers only put words around it: which rule produced it, and how many days
 * away it actually is — computed from the two dates, never from the rule, so
 * the sentence cannot disagree with the date beside it.
 *
 * WHY THE RULE STILL HAS TO BE MATCHED CLIENT-SIDE
 * The trigger picks its rule with (outcome, contact_method, payer_kind), and
 * `payer_kind` comes from `collections_payer_kind(case_id)` — a server-side
 * lookup through the payer alias and the billing org domain that the dialog has
 * no cheap way to reproduce. Rather than guess it, candidates are narrowed by
 * outcome and method and then settled by the OBSERVED gap: where a family rule
 * (2 days) and an organisation rule (5 days) both fit, the date that actually
 * came back says which one fired. That keeps the label honest without a second
 * round trip, and where nothing matches, the DB's own specificity order decides.
 */

import { format, parseISO } from "date-fns";
import { diffDaysISO } from "@/lib/collectionsCadence";

const iso = (v) => (v ? String(v).slice(0, 10) : null);

/** "Sep 5" — the way an operator says a date out loud. */
export function fmtFollowUpDate(value) {
  const d = iso(value);
  if (!d) return null;
  try {
    return format(parseISO(d), "MMM d");
  } catch {
    return d;
  }
}

/**
 * The rules that could have produced this effort, in the trigger's own order.
 *
 * Mirrors `apply_collection_effort_followup()`:
 *   where outcome = <outcome>
 *     and (contact_method is null or contact_method = <method>)
 *     and (payer_kind = 'any' or payer_kind = <kind>)
 *   order by (contact_method is not null) desc, (payer_kind <> 'any') desc
 *
 * `payer_kind` is not known here, so both kinds stay in the list and the caller
 * settles it on the observed gap.
 */
export function candidateFollowupRules(rules = [], { outcome, contactMethod } = {}) {
  const wanted = outcome || "other";
  return (rules || [])
    .filter((r) => r.outcome === wanted)
    .filter((r) => !r.contact_method || r.contact_method === contactMethod)
    .slice()
    .sort(
      (a, b) =>
        Number(!!b.contact_method) - Number(!!a.contact_method) ||
        Number(b.payer_kind !== "any") - Number(a.payer_kind !== "any") ||
        (a.sort_order ?? 0) - (b.sort_order ?? 0)
    );
}

/**
 * The rule the trigger most likely used.
 *
 * `observedDays` is the real gap between the contact date and the date the
 * database wrote. When it identifies exactly one candidate, that candidate wins
 * — it is evidence, not inference. Otherwise the DB's specificity order decides,
 * and where the outcome matches nothing at all the catch-all `other` rule stands
 * in, exactly as the trigger's own fallback does.
 */
export function resolveFollowupRule(rules = [], { outcome, contactMethod, observedDays } = {}) {
  const candidates = candidateFollowupRules(rules, { outcome, contactMethod });
  if (Number.isFinite(observedDays)) {
    const exact = candidates.filter((r) => r.days_until_next === observedDays);
    if (exact.length > 0) return exact[0];
  }
  if (candidates.length > 0) return candidates[0];
  return (
    (rules || []).find(
      (r) => r.outcome === "other" && !r.contact_method && r.payer_kind === "any"
    ) || null
  );
}

/**
 * What to tell the operator the system decided.
 *
 * @param {object} args
 * @param {string|null} args.nextDate     collection_case.next_follow_up_date, as read back
 * @param {string|null} args.contactDate  the date the effort was logged
 * @param {Array}       args.rules        collections_followup_rule rows
 * @param {string|null} args.outcome      the effort's outcome
 * @param {string|null} args.contactMethod the effort's contact method
 * @param {boolean}     args.caseClosed   the trigger closed the case outright
 * @returns {{ headline: string, detail: string|null, rule: object|null,
 *             days: number|null, date: string|null }}
 */
export function describeFollowup({
  nextDate,
  contactDate,
  rules = [],
  outcome,
  contactMethod,
  caseClosed = false,
} = {}) {
  const date = iso(nextDate);
  const from = iso(contactDate);
  // diffDaysISO(later, earlier) — how many days forward the next touch sits.
  const days = date && from ? diffDaysISO(date, from) : null;
  const rule = resolveFollowupRule(rules, {
    outcome,
    contactMethod,
    observedDays: Number.isFinite(days) ? days : undefined,
  });
  // The rules are written in Title case for a settings grid; here the label sits
  // mid-sentence, so only the first letter changes.
  const label = rule?.label ? rule.label.charAt(0).toLowerCase() + rule.label.slice(1) : null;

  if (caseClosed) {
    return {
      headline: "Case closed — payment received.",
      detail: "Nothing further is scheduled, and the case has left the worklist.",
      rule,
      days: null,
      date: null,
    };
  }

  if (!date) {
    return {
      headline: label
        ? `No follow-up date set — ${label}.`
        : "No follow-up date set.",
      detail: rule?.notes || "This one needs a date chosen by hand.",
      rule,
      days: null,
      date: null,
    };
  }

  const parts = [];
  if (Number.isFinite(days)) {
    parts.push(days === 0 ? "today" : days === 1 ? "1 day" : `${days} days`);
  }
  if (label) parts.push(label);

  return {
    headline: `Next follow-up: ${fmtFollowUpDate(date)}${
      parts.length > 0 ? ` (${parts.join(" — ")})` : ""
    }`,
    detail: rule?.notes || null,
    rule,
    days: Number.isFinite(days) ? days : null,
    date,
  };
}
