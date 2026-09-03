/**
 * collectionsGroups — recipient grouping for the daily worklist.
 *
 * WHY GROUP AT ALL
 * Collections work is done per RECIPIENT, not per resident. ASC has four
 * residents across four different LLCs and gets ONE conversation. Several
 * private-pay contacts receive up to six separate invoices in a single morning.
 * A flat per-resident list makes the accountant either spam a payer or hand-copy
 * the same message six times.
 *
 * THE GROUPING RULE IS THE DATABASE'S. THIS MIRRORS IT.
 * `get_collections_worklist_groups(p_work_date)` decides membership:
 *   - when a recipient email resolves, group by that email — deliberately
 *     ACROSS LLC boundaries, because one inbox is one conversation;
 *   - when no email resolves, group by PAYER, never by LLC;
 *   - email matching is case-insensitive, server-side.
 * Nothing here re-derives any of that. A group's members are exactly the
 * `worklist_item_ids` the RPC returned for it.
 *
 * WHAT IT DOES DO: RECONCILE, BECAUSE THE RPC CAN DOUBLE-COUNT
 * The RPC's `items` CTE left-joins `billing_profile` on (resident_id,
 * payer_alias_id). Where a resident has TWO live billing_profile rows for one
 * payer — one carrying an email, one not — the join fans the item out into two
 * rows, and it lands in BOTH an `email:` group and a `payer:… - no email on
 * file` group. Verified live on 2026-09-01: 46 groupable items, groups summing
 * to 47, with worklist item e4bfaca1 in two groups at once.
 *
 * Left alone that would double-count the money, break "showing 12 of 54", and
 * let one case be emailed twice. So every item is claimed by exactly ONE group,
 * email groups first — a payer that HAS an email on file is the truthful
 * placement, and the "no email" group is the artefact. A group left with no
 * members is dropped and counted in `duplicatesDropped` so the screen can say so
 * rather than quietly showing different numbers from the database.
 *
 * Group totals are then recomputed from the claimed members, so what is counted
 * is exactly what is rendered. Identity — group_key, group_label,
 * recipient_email, has_email, contact_channel — is always the RPC's.
 *
 * HOW A RECIPIENT IS REACHED IS A THREE-WAY FACT, NOT A BOOLEAN.
 * `contact_channel` is the RPC's own verdict: 'email' (an address resolved),
 * 'portal' (the payer alias is flagged `requires_manual_portal_upload` — Kaiser,
 * ILS, ASC, CalAIM submit through a portal and have no billing email BY
 * DESIGN), or 'none' (nobody knows how to reach them, which is a real problem).
 * `has_email` alone cannot tell 'portal' from 'none', and treating the two the
 * same is what put an amber "no billing email" warning on four payers that are
 * working exactly as configured.
 */

import { llcDisplayName } from "@/lib/llcLabel";

// ── Sorting ─────────────────────────────────────────────────────────────────

export const GROUP_SORTS = [
  { value: "item_count", label: "Most items" },
  { value: "total_amount", label: "Largest balance" },
  { value: "oldest_due_date", label: "Oldest due" },
  { value: "group_label", label: "Recipient A–Z" },
];

export const DEFAULT_GROUP_SORT = "item_count";

// ── Contact channel ─────────────────────────────────────────────────────────

/** An address resolved — the recipient can be emailed. */
export const CHANNEL_EMAIL = "email";
/** Submitted through a payer portal. No billing email, and none is wanted. */
export const CHANNEL_PORTAL = "portal";
/** Nothing resolved at all. This one IS a problem worth warning about. */
export const CHANNEL_NONE = "none";

/**
 * The RPC's `contact_channel`, defended against an older build of the function.
 * Where the column is absent, `has_email` still tells email from not-email; a
 * portal payer then reads as 'none', which is the pre-existing behaviour and no
 * worse than it was.
 */
export function contactChannelOf(row) {
  const raw = String(row?.contact_channel || "").trim().toLowerCase();
  if (raw === CHANNEL_EMAIL || raw === CHANNEL_PORTAL || raw === CHANNEL_NONE) return raw;
  return row?.has_email ? CHANNEL_EMAIL : CHANNEL_NONE;
}

/** Uniq, non-empty, sorted — for the display arrays on a group. */
function uniqSorted(values) {
  return Array.from(new Set((values || []).filter((v) => v && String(v).trim()))).sort((a, b) =>
    String(a).localeCompare(String(b))
  );
}

/**
 * Turn RPC rows plus the day's worklist items into rendered groups.
 *
 * @param {Array} rpcRows  rows from get_collections_worklist_groups
 * @param {Array} items    every worklist item for the day (all statuses)
 * @param {{ llcByCode?: object }} [ctx]
 * @returns {{ groups: Array, groupedItemIds: Set<string>,
 *             itemGroupKey: Record<string,string>, duplicatesDropped: number,
 *             duplicateItemIds: string[] }}
 */
export function buildRecipientGroups(rpcRows = [], items = [], ctx = {}) {
  const { llcByCode = {} } = ctx;
  const itemById = new Map(items.map((i) => [i.id, i]));

  // Email groups first: see the header comment. Within each half the RPC's own
  // order (most items, then most money) is preserved.
  const ordered = [
    ...rpcRows.filter((r) => r.has_email),
    ...rpcRows.filter((r) => !r.has_email),
  ];

  const claimed = new Set();
  const duplicateItemIds = [];
  const groups = [];
  let duplicatesDropped = 0;

  for (const row of ordered) {
    const ids = Array.isArray(row.worklist_item_ids) ? row.worklist_item_ids : [];
    const members = [];
    for (const id of ids) {
      if (claimed.has(id)) {
        duplicateItemIds.push(id);
        continue;
      }
      const item = itemById.get(id);
      // An id with no item is a row the worklist query has not caught up with
      // (the RPC and the table are two reads). Claim it so it cannot land in a
      // second group, but do not invent a row for it.
      claimed.add(id);
      if (item) members.push(item);
    }
    if (members.length === 0) {
      duplicatesDropped += 1;
      continue;
    }

    const openMembers = members.filter((m) => m.status === "open");
    const doneMembers = members.filter((m) => m.status === "done");

    groups.push({
      // Identity — the database's, never recomputed.
      key: row.group_key,
      // The RPC groups by (recipient, payer_alias_id), so two payer aliases
      // sharing one inbox produce two rows carrying the SAME group_key. React
      // needs a key that is actually unique.
      id: `${row.group_key}#${members[0].id}`,
      label: row.group_label,
      recipientEmail: row.recipient_email || null,
      hasEmail: !!row.has_email,
      // 'email' | 'portal' | 'none' — see contactChannelOf above.
      contactChannel: contactChannelOf(row),
      portalUrl: row.portal_url || null,
      portalLabel: row.portal_label || null,

      // Membership — the RPC's ids, minus anything already claimed.
      items: members,
      openItems: openMembers,
      itemIds: members.map((m) => m.id),
      caseIds: uniqSorted(members.map((m) => m.caseId)),
      invoiceIds: members.map((m) => m.invoiceId).filter(Boolean),

      // Totals recomputed from the claimed members, so the numbers on screen
      // are the numbers being rendered.
      itemCount: members.length,
      openCount: openMembers.length,
      doneCount: doneMembers.length,
      allDone: members.length > 0 && doneMembers.length === members.length,
      totalAmount:
        Math.round(members.reduce((s, m) => s + (Number(m.amount) || 0), 0) * 100) / 100,
      neverContacted: members.filter((m) => m.caseId && !m.lastAttemptDate).length,
      // Carried work inside the group. In the default (grouped) view the member
      // rows are collapsed, so without this the fact that a recipient is sitting
      // on three-day-old work is invisible until somebody expands them.
      carriedCount: members.filter((m) => m.isCarried).length,
      staleCount: members.filter((m) => m.isStale).length,
      maxCarriedDays: members.reduce((n, m) => Math.max(n, m.carriedDays || 0), 0),
      // Broken promises inside the group. In the default (grouped) view the
      // section headings are not rendered, so without this the hardest news on
      // the page would be hidden until somebody expanded the right group.
      brokenPromiseCount: members.filter((m) => m.section === "broken_promise").length,
      oldestDueDate: members
        .map((m) => m.collectionCase?.oldest_due_date || m.invoice?.due_date || null)
        .filter(Boolean)
        .map((d) => String(d).slice(0, 10))
        .sort()[0] || null,

      // Display arrays. LLCs come from the item's own llc_id resolved through
      // llcDisplayName — a name, never a bare code.
      payerNames: uniqSorted(members.map((m) => m.payerName)),
      llcNames: uniqSorted(
        members.map((m) => (m.llcId ? llcDisplayName(m.llcId, llcByCode) : null))
      ),
      residentNames: uniqSorted(members.map((m) => m.residentName)),
      sections: uniqSorted(members.map((m) => m.section)),
      tracks: uniqSorted(members.map((m) => m.track)),
      trackLabels: uniqSorted(members.map((m) => m.trackLabel)),

      // What the RPC itself said, kept for the mismatch check below.
      rpcItemCount: Number(row.item_count) || 0,
      rpcTotalAmount: Number(row.total_amount) || 0,
    });
  }

  const itemGroupKey = {};
  for (const g of groups) for (const id of g.itemIds) itemGroupKey[id] = g.key;

  return {
    groups,
    groupedItemIds: claimed,
    itemGroupKey,
    duplicatesDropped,
    duplicateItemIds: Array.from(new Set(duplicateItemIds)),
  };
}

/**
 * Items the RPC put in no group at all.
 *
 * The RPC only groups rows with `collection_case_id is not null` and
 * `status = 'open'`, so batch actions (both ids null) and hand-delivered
 * pre-due rows with no open case never appear in it. They are still today's
 * work and must never vanish just because the view is grouped.
 */
export function ungroupedOpenItems(items = [], groupedItemIds = new Set()) {
  return items.filter((i) => i.status === "open" && !groupedItemIds.has(i.id));
}

export function sortGroups(groups = [], sort = DEFAULT_GROUP_SORT) {
  const out = [...groups];
  const byLabel = (a, b) => String(a.label || "").localeCompare(String(b.label || ""));
  out.sort((a, b) => {
    switch (sort) {
      case "total_amount":
        return (b.totalAmount || 0) - (a.totalAmount || 0) || byLabel(a, b);
      case "oldest_due_date": {
        // No due date sorts last, never between two dated groups.
        if (!a.oldestDueDate && !b.oldestDueDate) return byLabel(a, b);
        if (!a.oldestDueDate) return 1;
        if (!b.oldestDueDate) return -1;
        if (a.oldestDueDate !== b.oldestDueDate) return a.oldestDueDate < b.oldestDueDate ? -1 : 1;
        return byLabel(a, b);
      }
      case "group_label":
        return byLabel(a, b);
      case "item_count":
      default:
        return (
          (b.itemCount || 0) - (a.itemCount || 0) ||
          (b.totalAmount || 0) - (a.totalAmount || 0) ||
          byLabel(a, b)
        );
    }
  });
  return out;
}

/** Groups whose totals disagree with the RPC's own — the fan-out, made visible. */
export function groupsWithTotalMismatch(groups = []) {
  return groups.filter((g) => g.rpcItemCount && g.rpcItemCount !== g.itemCount);
}
