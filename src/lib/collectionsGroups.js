/**
 * collectionsGroups — shaping `get_collections_worklist_groups()` into the
 * recipient rows the worklist renders.
 *
 * THE GROUPING RULE IS THE DATABASE'S. THIS MIRRORS IT, IT DOES NOT REDO IT.
 * The RPC decides who a worklist item's recipient is (delivery email → billing
 * profile → payer alias), decides whether a known `billing_org` domain merges
 * several addresses into one organisation, and hands back the membership as
 * `worklist_item_ids`. Every group's IDENTITY here — `group_key`, `group_label`,
 * `recipient_email`, `has_email`, `contact_channel`, the org fields — is the
 * database's value, verbatim. Nothing in this module re-derives a recipient.
 *
 * WHAT IS RECOMPUTED, AND WHY IT HAS TO BE
 * The AGGREGATES (item count, money, "never contacted", oldest due date) are
 * recomputed from the members actually rendered, because of a live defect in
 * the RPC that this module has to survive:
 *
 *   The RPC's `items` CTE left-joins `billing_profile` on
 *   `(resident_id, payer_alias_id)`. A resident carrying TWO live billing
 *   profiles for one payer — one with an email, one without — fans that item
 *   out into two CTE rows with different `recipient` values, so the SAME
 *   worklist item lands in an `email:…` group AND in a
 *   `payer:… - no email on file` group. Verified against `2026-09-02`:
 *   44 open items with a case, but the RPC's `worklist_item_ids` unnest to 45
 *   rows over 44 distinct ids — item `2d81e2ea…` ($8,251.00) appears in both
 *   `email:fiduciaryservicesofca@gmail.com` and
 *   `payer:4c9964f7… - no email on file`.
 *
 * Left alone that double-counts the money, breaks "showing 12 of 44", and lets
 * one case be emailed from two different rows. So each item is CLAIMED by
 * exactly one group (see `claimOrder`), a group left with no members is
 * dropped and counted, and every total is summed over the members that survived
 * the claim. The screen reports when this happened rather than quietly
 * disagreeing with the database.
 *
 * TWO FOLLOW-UPS THIS DOES NOT DO (both are server-side, neither is in scope):
 * dedupe the duplicate `billing_profile` rows, and fix the RPC's join so it
 * cannot fan out (resolve the recipient in a `lateral` that picks one profile).
 */

/**
 * Claim precedence — LOWER SORTS FIRST AND WINS THE ITEM.
 *
 * An email group beats a "no email on file" group for the same item because a
 * payer that HAS an address on file is the truthful placement; the no-email row
 * is the join artefact. Portal sits between the two: it is a real, deliberate
 * delivery channel (`payer_alias.requires_manual_portal_upload`), just not an
 * address.
 */
const CHANNEL_RANK = { email: 0, portal: 1, none: 2 };

function channelRank(row) {
  if (row?.has_email) return CHANNEL_RANK.email;
  return CHANNEL_RANK[row?.contact_channel] ?? CHANNEL_RANK.none;
}

const asArray = (v) => (Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined) : []);
const asISODate = (v) => (v ? String(v).slice(0, 10) : null);

/**
 * Order the RPC's rows for claiming: truthful channel first, then the biggest
 * group, then the group key — so the outcome is deterministic for a given
 * response and does not depend on Postgres row order.
 */
export function claimOrder(rows = []) {
  return [...rows].sort((a, b) => {
    const ra = channelRank(a);
    const rb = channelRank(b);
    if (ra !== rb) return ra - rb;
    const ca = asArray(a?.worklist_item_ids).length;
    const cb = asArray(b?.worklist_item_ids).length;
    if (ca !== cb) return cb - ca;
    return String(a?.group_key || "").localeCompare(String(b?.group_key || ""));
  });
}

/** The due date a member contributes to the group's "oldest due" — the same
 *  coalesce the RPC uses, read off the records already loaded for the row. */
function itemDueDate(item) {
  return (
    asISODate(item?.collectionCase?.oldest_due_date) ||
    asISODate(item?.invoice?.due_date) ||
    null
  );
}

const uniqSorted = (values) =>
  Array.from(new Set(values.filter((v) => v !== null && v !== undefined && v !== ""))).sort((a, b) =>
    String(a).localeCompare(String(b))
  );

/**
 * One rendered recipient group.
 *
 * `items` is the members in the flat list's own order (the caller passes items
 * already sorted), so expanding a group shows the same rows in the same order
 * the flat list would.
 */
function shapeGroup(row, items) {
  const openItems = items.filter((i) => i.status === "open");
  const doneItems = items.filter((i) => i.status === "done");
  const dueDates = items.map(itemDueDate).filter(Boolean).sort();

  return {
    // ── Identity: the database's, verbatim ────────────────────────────────
    key: row.group_key,
    label: row.group_label,
    recipientEmail: row.recipient_email || null,
    recipientEmails: asArray(row.recipient_emails),
    hasEmail: !!row.has_email,
    contactChannel: row.contact_channel || (row.has_email ? "email" : "none"),
    portalUrl: row.portal_url || null,
    portalLabel: row.portal_label || null,
    orgKey: row.org_key || null,
    orgName: row.org_name || null,
    orgType: row.org_type || null,
    isOrg: !!row.org_name,

    // ── Aggregates: recomputed from the members actually rendered ─────────
    items,
    itemCount: items.length,
    openCount: openItems.length,
    doneCount: doneItems.length,
    allDone: items.length > 0 && doneItems.length === items.length,
    totalAmount:
      Math.round(items.reduce((s, i) => s + (Number(i.amount) || 0), 0) * 100) / 100,
    openAmount:
      Math.round(openItems.reduce((s, i) => s + (Number(i.amount) || 0), 0) * 100) / 100,
    neverContacted: items.filter((i) => i.caseId && !i.lastAttemptDate).length,
    oldestDueDate: dueDates[0] || null,
    payerNames: uniqSorted(items.map((i) => i.payerName)),
    residents: uniqSorted(items.map((i) => i.residentName)),
    tracks: uniqSorted(items.map((i) => i.track)),
    trackLabels: uniqSorted(items.map((i) => i.trackLabel)),
    caseIds: uniqSorted(items.map((i) => i.caseId)),
    rowIds: items.map((i) => i.rowId),

    // LLC names stay the RPC's — an item does not carry the LLC's display name,
    // only its `llc_id` code, and inventing "LLC-0007" as a label is exactly
    // what the group header must not show.
    llcNames: asArray(row.llc_names),
  };
}

/**
 * Turn the RPC's rows into rendered groups, claiming each worklist item once.
 *
 * @param {Array} rows   `get_collections_worklist_groups()` rows.
 * @param {Array} items  Built worklist items for the day, EVERY status. Order
 *                       is preserved inside each group.
 * @returns {{groups: Array, ungrouped: Array, mergedAwayCount: number,
 *            claimedIds: Set<string>, duplicateClaimCount: number}}
 *   `ungrouped` is the OPEN items no group claimed — batch rows and
 *   invoice-only rows, which the RPC excludes by design (`collection_case_id
 *   is not null`). They are rendered under their own heading rather than
 *   disappearing when the view is grouped.
 */
export function buildRecipientGroups(rows = [], items = []) {
  const itemById = new Map(items.map((i) => [i.id, i]));
  // Where each item sits in the caller's order. `worklist_item_ids` comes back
  // in whatever order Postgres aggregated it, which is not the order the flat
  // list renders — members are re-sorted by this so expanding a group shows the
  // same rows in the same order the ungrouped view would.
  const orderOf = new Map(items.map((i, idx) => [i.id, idx]));
  const claimed = new Set();
  const groups = [];
  let mergedAwayCount = 0;
  let duplicateClaimCount = 0;

  for (const row of claimOrder(rows)) {
    const members = [];
    for (const id of asArray(row?.worklist_item_ids)) {
      if (claimed.has(id)) {
        duplicateClaimCount += 1;
        continue;
      }
      const item = itemById.get(id);
      // An id the rows query does not carry is not renderable. Dropping it is
      // the only honest option — but it must not be counted as a merge, which
      // means something different (a whole group lost to the fan-out).
      if (!item) continue;
      claimed.add(id);
      members.push(item);
    }
    if (members.length === 0) {
      mergedAwayCount += 1;
      continue;
    }
    members.sort((a, b) => (orderOf.get(a.id) ?? 0) - (orderOf.get(b.id) ?? 0));
    groups.push(shapeGroup(row, members));
  }

  const ungrouped = items.filter((i) => i.status === "open" && !claimed.has(i.id));

  return { groups, ungrouped, mergedAwayCount, claimedIds: claimed, duplicateClaimCount };
}

/**
 * A one-item group is NOT a group. It renders as the plain case row it already
 * is, because wrapping one child in a collapsible header adds a click and says
 * nothing. The exception is a recipient we cannot reach: the amber "no billing
 * email on file" warning belongs on the row whether it holds one invoice or six.
 */
export function rendersAsGroup(group) {
  return !!group && (group.itemCount > 1 || !group.hasEmail);
}

/** Group totals, for the "showing X of Y" line and the grouped-view header. */
export function summariseGroups(groups = [], ungrouped = []) {
  const groupedItems = groups.reduce((s, g) => s + g.itemCount, 0);
  const amount =
    groups.reduce((s, g) => s + (Number(g.totalAmount) || 0), 0) +
    ungrouped.reduce((s, i) => s + (Number(i.amount) || 0), 0);
  return {
    groupCount: groups.length,
    itemCount: groupedItems + ungrouped.length,
    ungroupedCount: ungrouped.length,
    totalAmount: Math.round(amount * 100) / 100,
  };
}

/** itemId → the group that claimed it. The flat list reads a row's recipient
 *  (and therefore its contact method) through this. */
export function indexGroupsByItem(groups = []) {
  const map = new Map();
  for (const g of groups) for (const i of g.items || []) map.set(i.id, g);
  return map;
}

/** The open worklist row ids inside a group — what "Mark all done" writes to. */
export function openRowIdsInGroup(group) {
  return (group?.items || []).filter((i) => i.status === "open").map((i) => i.rowId);
}

/** The selectable ids in a group: only rows carrying a case can be bulk-updated. */
export function selectableIdsInGroup(group) {
  return (group?.items || []).filter((i) => i.caseId).map((i) => i.id);
}
