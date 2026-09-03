import { describe, it, expect } from "vitest";
import {
  buildRecipientGroups,
  ungroupedOpenItems,
  sortGroups,
  groupsWithTotalMismatch,
  GROUP_SORTS,
  DEFAULT_GROUP_SORT,
  contactChannelOf,
  CHANNEL_EMAIL,
  CHANNEL_PORTAL,
  CHANNEL_NONE,
} from "@/lib/collectionsGroups";

const LLC_BY_CODE = {
  "LLC-0007": { llc_id: "LLC-0007", name: "Abounding Peace LLC" },
  "LLC-0011": { llc_id: "LLC-0011", name: "Golden Heritage Senior Care LLC" },
  "LLC-0014": { llc_id: "LLC-0014", name: "Legacy Lane Senior Living LLC" },
};

/** A worklist item as lib/collectionsWorklist builds one. */
const item = (over = {}) => ({
  id: "i1",
  rowId: "i1",
  caseId: "c1",
  invoiceId: null,
  residentId: "r1",
  residentName: "Ada Lovelace",
  payerName: "ASC",
  llcId: "LLC-0007",
  trackLabel: "Program payers - fast",
  track: "program_fast",
  section: "overdue",
  status: "open",
  isDone: false,
  amount: 1000,
  lastAttemptDate: "2026-08-20",
  collectionCase: { oldest_due_date: "2026-06-01" },
  invoice: null,
  isBatch: false,
  ...over,
});

/** A row as get_collections_worklist_groups returns one. */
const rpcRow = (over = {}) => ({
  group_key: "email:ap@example.org",
  group_label: "ap@example.org",
  recipient_email: "ap@example.org",
  has_email: true,
  contact_channel: "email",
  portal_url: null,
  portal_label: null,
  payer_names: ["ASC"],
  llc_names: ["Abounding Peace LLC"],
  residents: ["Ada Lovelace"],
  item_count: 1,
  total_amount: "1000",
  sections: ["overdue"],
  tracks: ["program_fast"],
  worklist_item_ids: ["i1"],
  invoice_ids: [],
  case_ids: ["c1"],
  never_contacted: 0,
  oldest_due_date: "2026-06-01",
  ...over,
});

const build = (rows, items) => buildRecipientGroups(rows, items, { llcByCode: LLC_BY_CODE });

describe("buildRecipientGroups — membership is the RPC's", () => {
  it("keeps the database's identity and takes members from worklist_item_ids", () => {
    const items = [item({ id: "i1" }), item({ id: "i2", caseId: "c2", residentName: "Grace Hopper" })];
    const { groups } = build(
      [rpcRow({ worklist_item_ids: ["i1", "i2"], item_count: 2, total_amount: "2000" })],
      items
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe("email:ap@example.org");
    expect(groups[0].label).toBe("ap@example.org");
    expect(groups[0].recipientEmail).toBe("ap@example.org");
    expect(groups[0].hasEmail).toBe(true);
    expect(groups[0].itemIds).toEqual(["i1", "i2"]);
  });

  it("groups an email recipient ACROSS LLCs — one inbox is one conversation", () => {
    const items = [
      item({ id: "i1", llcId: "LLC-0007" }),
      item({ id: "i2", caseId: "c2", llcId: "LLC-0011" }),
      item({ id: "i3", caseId: "c3", llcId: "LLC-0014" }),
    ];
    const { groups } = build([rpcRow({ worklist_item_ids: ["i1", "i2", "i3"], item_count: 3 })], items);
    expect(groups).toHaveLength(1);
    expect(groups[0].llcNames).toEqual([
      "Abounding Peace LLC",
      "Golden Heritage Senior Care LLC",
      "Legacy Lane Senior Living LLC",
    ]);
  });

  it("renders LLCs as names, never bare codes — even for an unknown code", () => {
    const { groups } = build(
      [rpcRow({ worklist_item_ids: ["i1", "i2"], item_count: 2 })],
      [item({ id: "i1", llcId: "LLC-0007" }), item({ id: "i2", caseId: "c2", llcId: "LLC-9999" })]
    );
    // A code with no LLC row falls back to itself — the one case where a bare
    // code is better than an empty cell.
    expect(groups[0].llcNames).toEqual(["Abounding Peace LLC", "LLC-9999"]);
  });

  it("gives each group a React-unique id even when two rows share a group_key", () => {
    // The RPC groups by (recipient, payer_alias_id), so one inbox serving two
    // payer aliases returns TWO rows carrying the same group_key.
    const { groups } = build(
      [
        rpcRow({ worklist_item_ids: ["i1"] }),
        rpcRow({ worklist_item_ids: ["i2"], payer_names: ["Alta"] }),
      ],
      [item({ id: "i1" }), item({ id: "i2", caseId: "c2" })]
    );
    expect(groups).toHaveLength(2);
    expect(groups[0].key).toBe(groups[1].key);
    expect(groups[0].id).not.toBe(groups[1].id);
  });
});

describe("buildRecipientGroups — the RPC's double-count is reconciled", () => {
  // Verified live on 2026-09-01: 46 groupable items, groups summing to 47, with
  // worklist item e4bfaca1 in both an email group and a "no email" payer group.
  // Cause: the RPC left-joins billing_profile on (resident_id, payer_alias_id)
  // and the resident has TWO live profiles for that payer, one with an email.
  const rows = [
    rpcRow({
      group_key: "payer:pa-1",
      group_label: "Private Pay (Full) - no email on file",
      recipient_email: null,
      has_email: false,
      worklist_item_ids: ["dup"],
      item_count: 1,
    }),
    rpcRow({
      group_key: "email:fid@example.com",
      group_label: "fid@example.com",
      recipient_email: "fid@example.com",
      has_email: true,
      worklist_item_ids: ["dup"],
      item_count: 1,
    }),
  ];

  it("claims a duplicated item for the group that HAS an email", () => {
    const { groups, duplicateItemIds } = build(rows, [item({ id: "dup", amount: 8251 })]);
    expect(groups).toHaveLength(1);
    expect(groups[0].hasEmail).toBe(true);
    expect(groups[0].itemIds).toEqual(["dup"]);
    expect(duplicateItemIds).toEqual(["dup"]);
  });

  it("drops the emptied group and counts it, rather than showing an empty one", () => {
    const { groups, duplicatesDropped } = build(rows, [item({ id: "dup" })]);
    expect(duplicatesDropped).toBe(1);
    expect(groups.find((g) => g.key === "payer:pa-1")).toBeUndefined();
  });

  it("never counts one item twice across all groups", () => {
    const { groups } = build(rows, [item({ id: "dup", amount: 8251 })]);
    const total = groups.reduce((s, g) => s + g.itemCount, 0);
    expect(total).toBe(1);
    expect(groups.reduce((s, g) => s + g.totalAmount, 0)).toBe(8251);
  });
});

describe("buildRecipientGroups — totals come from the members actually rendered", () => {
  const items = [
    item({ id: "i1", amount: 100, lastAttemptDate: null }),
    item({ id: "i2", caseId: "c2", amount: 250.5, lastAttemptDate: null }),
    item({ id: "i3", caseId: "c3", amount: 49.5, lastAttemptDate: "2026-08-01", status: "done", isDone: true }),
  ];
  const rows = [rpcRow({ worklist_item_ids: ["i1", "i2", "i3"], item_count: 3, total_amount: "400" })];

  it("sums money and counts never-contacted from the members", () => {
    const { groups } = build(rows, items);
    expect(groups[0].itemCount).toBe(3);
    expect(groups[0].totalAmount).toBe(400);
    expect(groups[0].neverContacted).toBe(2);
  });

  it("counts the group's broken promises, so the grouped view can say so", () => {
    // The grouped view renders no section headings, so a broken promise would
    // otherwise stay invisible until somebody expanded the right recipient.
    const withBroken = [
      item({ id: "b1", section: "broken_promise" }),
      item({ id: "b2", caseId: "c2", section: "overdue" }),
      item({ id: "b3", caseId: "c3", section: "broken_promise" }),
    ];
    const { groups } = build(
      [rpcRow({ worklist_item_ids: ["b1", "b2", "b3"], item_count: 3, total_amount: "3000" })],
      withBroken
    );
    expect(groups[0].brokenPromiseCount).toBe(2);
    // A group with nothing broken reads 0, not undefined — the badge is gated
    // on a number, and undefined > 0 would never render but also never fail.
    expect(build(rows, items).groups[0].brokenPromiseCount).toBe(0);
  });

  it("splits open from done, and only reads done when EVERY child is done", () => {
    const { groups } = build(rows, items);
    expect(groups[0].openCount).toBe(2);
    expect(groups[0].doneCount).toBe(1);
    expect(groups[0].allDone).toBe(false);

    const allDone = items.map((i) => ({ ...i, status: "done", isDone: true }));
    expect(build(rows, allDone).groups[0].allDone).toBe(true);
  });

  it("takes the earliest due date across the members", () => {
    const { groups } = build(
      [rpcRow({ worklist_item_ids: ["a", "b"] })],
      [
        item({ id: "a", collectionCase: { oldest_due_date: "2026-07-01" } }),
        item({ id: "b", caseId: "c2", collectionCase: { oldest_due_date: "2025-03-27" } }),
      ]
    );
    expect(groups[0].oldestDueDate).toBe("2025-03-27");
  });

  it("skips an id the worklist query has not caught up with, but still claims it", () => {
    // The RPC and the table are two reads; an id with no item must not be
    // invented, and must not be free to land in a second group either.
    const { groups, groupedItemIds } = build(
      [rpcRow({ worklist_item_ids: ["i1", "ghost"], item_count: 2 })],
      [item({ id: "i1" })]
    );
    expect(groups[0].itemCount).toBe(1);
    expect(groupedItemIds.has("ghost")).toBe(true);
  });
});

describe("ungroupedOpenItems", () => {
  it("returns the open work the RPC placed in no group", () => {
    // The RPC only groups rows with an open collection case, so batch actions
    // and invoice-only rows are absent by design.
    const items = [
      item({ id: "i1" }),
      item({ id: "batch", caseId: null, isBatch: true, residentName: null }),
      item({ id: "invonly", caseId: null, invoiceId: "inv-1" }),
      item({ id: "done", status: "done", isDone: true }),
    ];
    const { groupedItemIds } = build([rpcRow({ worklist_item_ids: ["i1"] })], items);
    expect(ungroupedOpenItems(items, groupedItemIds).map((i) => i.id)).toEqual(["batch", "invonly"]);
  });
});

describe("sortGroups", () => {
  const g = (over) => ({ label: "z", itemCount: 1, totalAmount: 0, oldestDueDate: null, ...over });
  const groups = [
    g({ label: "b", itemCount: 2, totalAmount: 500, oldestDueDate: "2026-01-01" }),
    g({ label: "a", itemCount: 17, totalAmount: 100, oldestDueDate: "2026-05-01" }),
    g({ label: "c", itemCount: 2, totalAmount: 900, oldestDueDate: null }),
  ];

  it("defaults to most items", () => {
    expect(DEFAULT_GROUP_SORT).toBe("item_count");
    expect(sortGroups(groups).map((x) => x.label)).toEqual(["a", "c", "b"]);
  });

  it("sorts by balance, then oldest due, then label", () => {
    expect(sortGroups(groups, "total_amount").map((x) => x.label)).toEqual(["c", "b", "a"]);
    expect(sortGroups(groups, "oldest_due_date").map((x) => x.label)).toEqual(["b", "a", "c"]);
    expect(sortGroups(groups, "group_label").map((x) => x.label)).toEqual(["a", "b", "c"]);
  });

  it("offers exactly the four documented sorts", () => {
    expect(GROUP_SORTS.map((s) => s.value)).toEqual([
      "item_count", "total_amount", "oldest_due_date", "group_label",
    ]);
  });

  it("does not mutate its input", () => {
    const before = groups.map((x) => x.label);
    sortGroups(groups, "group_label");
    expect(groups.map((x) => x.label)).toEqual(before);
  });
});

describe("groupsWithTotalMismatch", () => {
  it("names the groups whose totals no longer match the RPC's own", () => {
    const { groups } = build(
      [rpcRow({ worklist_item_ids: ["i1", "i2"], item_count: 2 })],
      [item({ id: "i1" })]
    );
    expect(groupsWithTotalMismatch(groups)).toHaveLength(1);
  });
});

describe("contactChannelOf — portal is not a missing email", () => {
  it("takes the RPC's verdict verbatim", () => {
    expect(contactChannelOf({ contact_channel: "email", has_email: true })).toBe(CHANNEL_EMAIL);
    expect(contactChannelOf({ contact_channel: "portal", has_email: false })).toBe(CHANNEL_PORTAL);
    expect(contactChannelOf({ contact_channel: "none", has_email: false })).toBe(CHANNEL_NONE);
  });

  it("normalises case and whitespace rather than falling through", () => {
    expect(contactChannelOf({ contact_channel: " Portal ", has_email: false })).toBe(CHANNEL_PORTAL);
  });

  // An older build of get_collections_worklist_groups has no contact_channel.
  // has_email still separates email from not-email; a portal payer then reads
  // as 'none', which is exactly the behaviour that existed before.
  it("falls back to has_email where the column is absent", () => {
    expect(contactChannelOf({ has_email: true })).toBe(CHANNEL_EMAIL);
    expect(contactChannelOf({ has_email: false })).toBe(CHANNEL_NONE);
    expect(contactChannelOf(undefined)).toBe(CHANNEL_NONE);
  });
});

describe("buildRecipientGroups — contact channel and carried work", () => {
  it("carries the channel and the portal details onto the group", () => {
    const { groups } = build(
      [
        rpcRow({
          group_key: "payer:kaiser",
          group_label: "Kaiser - portal submission",
          recipient_email: null,
          has_email: false,
          contact_channel: "portal",
          portal_url: "https://portal.example.org",
          portal_label: "Kaiser provider portal",
        }),
      ],
      [item({ id: "i1" })]
    );
    expect(groups[0]).toMatchObject({
      contactChannel: CHANNEL_PORTAL,
      hasEmail: false,
      portalUrl: "https://portal.example.org",
      portalLabel: "Kaiser provider portal",
    });
  });

  it("keeps 'none' distinct from 'portal' — only one of them is a problem", () => {
    const { groups } = build(
      [
        rpcRow({
          group_key: "payer:unknown",
          group_label: "Alta - no email on file",
          recipient_email: null,
          has_email: false,
          contact_channel: "none",
        }),
      ],
      [item({ id: "i1" })]
    );
    expect(groups[0].contactChannel).toBe(CHANNEL_NONE);
  });

  it("counts carried and stale members so a collapsed group can say so", () => {
    const { groups } = build(
      [rpcRow({ worklist_item_ids: ["i1", "i2", "i3"], item_count: 3 })],
      [
        item({ id: "i1", isCarried: false, isStale: false, carriedDays: 0 }),
        item({ id: "i2", caseId: "c2", isCarried: true, isStale: false, carriedDays: 1 }),
        item({ id: "i3", caseId: "c3", isCarried: true, isStale: true, carriedDays: 4 }),
      ]
    );
    expect(groups[0]).toMatchObject({ carriedCount: 2, staleCount: 1, maxCarriedDays: 4 });
  });
});
