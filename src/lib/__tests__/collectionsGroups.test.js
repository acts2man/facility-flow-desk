import { describe, it, expect } from "vitest";
import {
  claimOrder,
  buildRecipientGroups,
  rendersAsGroup,
  summariseGroups,
  openRowIdsInGroup,
  selectableIdsInGroup,
  indexGroupsByItem,
} from "@/lib/collectionsGroups";

/** A built worklist item, as `buildWorklistItem` shapes one. */
const item = (over = {}) => ({
  id: "i1",
  rowId: "i1",
  caseId: "case-1",
  invoiceId: null,
  status: "open",
  amount: 100,
  track: "private_pay",
  trackLabel: "Private Pay",
  payerName: "Private Pay",
  residentName: "Ada Lovelace",
  llcId: "LLC-0011",
  lastAttemptDate: "2026-08-19",
  collectionCase: { oldest_due_date: "2026-08-01" },
  invoice: null,
  isBatch: false,
  ...over,
});

/** A `get_collections_worklist_groups()` row. */
const rpc = (over = {}) => ({
  group_key: "email:ada@example.com",
  group_label: "ada@example.com",
  recipient_email: "ada@example.com",
  has_email: true,
  contact_channel: "email",
  portal_url: null,
  portal_label: null,
  org_key: null,
  org_name: null,
  org_type: null,
  payer_names: ["Private Pay"],
  llc_names: ["Abounding Peace LLC"],
  residents: ["Ada Lovelace"],
  recipient_emails: ["ada@example.com"],
  item_count: 1,
  total_amount: 100,
  sections: ["overdue"],
  tracks: ["private_pay"],
  worklist_item_ids: ["i1"],
  invoice_ids: [],
  case_ids: ["case-1"],
  never_contacted: 0,
  oldest_due_date: "2026-08-01",
  ...over,
});

describe("claimOrder", () => {
  it("puts email groups ahead of no-email groups", () => {
    const rows = [
      rpc({ group_key: "payer:x", has_email: false, contact_channel: "none" }),
      rpc({ group_key: "email:a" }),
    ];
    expect(claimOrder(rows).map((r) => r.group_key)).toEqual(["email:a", "payer:x"]);
  });

  it("puts a portal group ahead of a no-email group — a portal IS a channel", () => {
    const rows = [
      rpc({ group_key: "payer:none", has_email: false, contact_channel: "none" }),
      rpc({ group_key: "payer:portal", has_email: false, contact_channel: "portal" }),
    ];
    expect(claimOrder(rows).map((r) => r.group_key)).toEqual(["payer:portal", "payer:none"]);
  });

  it("breaks ties on size then key, so the outcome does not depend on row order", () => {
    const a = rpc({ group_key: "email:b", worklist_item_ids: ["i1", "i2"] });
    const b = rpc({ group_key: "email:a", worklist_item_ids: ["i3", "i4"] });
    const c = rpc({ group_key: "email:c", worklist_item_ids: ["i5"] });
    expect(claimOrder([c, a, b]).map((r) => r.group_key)).toEqual(["email:a", "email:b", "email:c"]);
    expect(claimOrder([b, c, a]).map((r) => r.group_key)).toEqual(["email:a", "email:b", "email:c"]);
  });
});

describe("buildRecipientGroups — the RPC fan-out", () => {
  // The live defect this exists for: `billing_profile` is joined on
  // (resident_id, payer_alias_id) and a resident with two live profiles for one
  // payer fans the item into an email group AND a "no email on file" group.
  const items = [item({ id: "i1", amount: 8251 })];
  const rows = [
    rpc({ group_key: "email:fid@example.com", worklist_item_ids: ["i1"], total_amount: 8251 }),
    rpc({
      group_key: "payer:4c99",
      group_label: "Private Pay (Full) - no email on file",
      has_email: false,
      contact_channel: "none",
      recipient_email: null,
      recipient_emails: [],
      worklist_item_ids: ["i1"],
      total_amount: 8251,
    }),
  ];

  it("claims the duplicated item for exactly one group", () => {
    const { groups } = buildRecipientGroups(rows, items);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe("email:fid@example.com");
    expect(groups[0].itemCount).toBe(1);
  });

  it("does not count the money twice", () => {
    const { groups } = buildRecipientGroups(rows, items);
    expect(summariseGroups(groups, []).totalAmount).toBe(8251);
  });

  it("reports the group it collapsed rather than silently dropping it", () => {
    const { mergedAwayCount, duplicateClaimCount } = buildRecipientGroups(rows, items);
    expect(mergedAwayCount).toBe(1);
    expect(duplicateClaimCount).toBe(1);
  });

  it("prefers the email group even when the no-email row is listed first", () => {
    const { groups } = buildRecipientGroups([rows[1], rows[0]], items);
    expect(groups[0].key).toBe("email:fid@example.com");
  });
});

describe("buildRecipientGroups — shaping", () => {
  const items = [
    item({ id: "i1", caseId: "c1", amount: 100, residentName: "Ada Lovelace", lastAttemptDate: null,
      collectionCase: { oldest_due_date: "2026-08-01" } }),
    item({ id: "i2", caseId: "c2", amount: 250.5, residentName: "Grace Hopper", payerName: "ILS",
      collectionCase: { oldest_due_date: "2026-07-15" } }),
  ];
  const rows = [rpc({ worklist_item_ids: ["i1", "i2"], item_count: 2, total_amount: 999 })];

  it("recomputes the total from the members actually rendered", () => {
    const { groups } = buildRecipientGroups(rows, items);
    // NOT the RPC's 999 — the group renders two items worth 350.50.
    expect(groups[0].totalAmount).toBe(350.5);
    expect(groups[0].itemCount).toBe(2);
  });

  it("keeps the database's identity verbatim", () => {
    const { groups } = buildRecipientGroups(rows, items);
    expect(groups[0].key).toBe("email:ada@example.com");
    expect(groups[0].label).toBe("ada@example.com");
    expect(groups[0].hasEmail).toBe(true);
    expect(groups[0].llcNames).toEqual(["Abounding Peace LLC"]);
  });

  it("recomputes never-contacted and the oldest due date from members", () => {
    const { groups } = buildRecipientGroups(rows, items);
    expect(groups[0].neverContacted).toBe(1);
    expect(groups[0].oldestDueDate).toBe("2026-07-15");
  });

  it("collects the distinct payers, residents and tracks in the group", () => {
    const { groups } = buildRecipientGroups(rows, items);
    expect(groups[0].payerNames).toEqual(["ILS", "Private Pay"]);
    expect(groups[0].residents).toEqual(["Ada Lovelace", "Grace Hopper"]);
    expect(groups[0].caseIds).toEqual(["c1", "c2"]);
  });

  it("preserves the order the caller passed items in", () => {
    const { groups } = buildRecipientGroups([rpc({ worklist_item_ids: ["i2", "i1"] })], items);
    expect(groups[0].items.map((i) => i.id)).toEqual(["i1", "i2"]);
  });
});

describe("buildRecipientGroups — status", () => {
  it("reads a group as done only when every member is done", () => {
    const items = [item({ id: "i1", status: "done" }), item({ id: "i2", status: "open" })];
    const rows = [rpc({ worklist_item_ids: ["i1", "i2"] })];
    const { groups } = buildRecipientGroups(rows, items);
    expect(groups[0].doneCount).toBe(1);
    expect(groups[0].openCount).toBe(1);
    expect(groups[0].allDone).toBe(false);
  });

  it("keeps a fully-worked group visible and marked done", () => {
    const items = [item({ id: "i1", status: "done" }), item({ id: "i2", status: "done" })];
    const { groups } = buildRecipientGroups([rpc({ worklist_item_ids: ["i1", "i2"] })], items);
    expect(groups).toHaveLength(1);
    expect(groups[0].allDone).toBe(true);
    expect(groups[0].openAmount).toBe(0);
    expect(groups[0].totalAmount).toBe(200);
  });

  it("counts only open members for a mark-all-done write", () => {
    const items = [item({ id: "i1", rowId: "r1", status: "done" }), item({ id: "i2", rowId: "r2" })];
    const { groups } = buildRecipientGroups([rpc({ worklist_item_ids: ["i1", "i2"] })], items);
    expect(openRowIdsInGroup(groups[0])).toEqual(["r2"]);
  });
});

describe("buildRecipientGroups — what no group holds", () => {
  it("returns open items the RPC could not place, and only the open ones", () => {
    const items = [
      item({ id: "i1" }),
      item({ id: "i2", caseId: null, invoiceId: null, isBatch: true }),
      item({ id: "i3", caseId: null, invoiceId: "inv-9" }),
      item({ id: "i4", caseId: null, status: "done" }),
    ];
    const { ungrouped } = buildRecipientGroups([rpc({ worklist_item_ids: ["i1"] })], items);
    expect(ungrouped.map((i) => i.id)).toEqual(["i2", "i3"]);
  });

  it("drops an id the rows query does not carry without calling it a merge", () => {
    const { groups, mergedAwayCount } = buildRecipientGroups(
      [rpc({ worklist_item_ids: ["i1", "ghost"] })],
      [item({ id: "i1" })]
    );
    expect(groups[0].itemCount).toBe(1);
    expect(mergedAwayCount).toBe(0);
  });

  it("survives an empty RPC response", () => {
    const items = [item({ id: "i1" })];
    const { groups, ungrouped } = buildRecipientGroups([], items);
    expect(groups).toEqual([]);
    expect(ungrouped.map((i) => i.id)).toEqual(["i1"]);
  });
});

describe("rendersAsGroup", () => {
  it("is false for a one-item group with an email — it is just a row", () => {
    const { groups } = buildRecipientGroups([rpc()], [item({ id: "i1" })]);
    expect(rendersAsGroup(groups[0])).toBe(false);
  });

  it("is true for a one-item group with NO email — the warning is the point", () => {
    const { groups } = buildRecipientGroups(
      [rpc({ has_email: false, contact_channel: "none" })],
      [item({ id: "i1" })]
    );
    expect(rendersAsGroup(groups[0])).toBe(true);
  });

  it("is true for any group holding more than one item", () => {
    const { groups } = buildRecipientGroups(
      [rpc({ worklist_item_ids: ["i1", "i2"] })],
      [item({ id: "i1" }), item({ id: "i2" })]
    );
    expect(rendersAsGroup(groups[0])).toBe(true);
  });
});

describe("selection helpers", () => {
  it("offers only rows carrying a case for selection", () => {
    const items = [item({ id: "i1", caseId: "c1" }), item({ id: "i2", caseId: null, invoiceId: "inv-1" })];
    const { groups } = buildRecipientGroups([rpc({ worklist_item_ids: ["i1", "i2"] })], items);
    expect(selectableIdsInGroup(groups[0])).toEqual(["i1"]);
  });

  it("indexes every member back to its group", () => {
    const items = [item({ id: "i1" }), item({ id: "i2" })];
    const { groups } = buildRecipientGroups([rpc({ worklist_item_ids: ["i1", "i2"] })], items);
    const index = indexGroupsByItem(groups);
    expect(index.get("i2").key).toBe("email:ada@example.com");
    expect(index.get("nope")).toBeUndefined();
  });
});

describe("summariseGroups", () => {
  it("counts grouped and loose work together", () => {
    const items = [item({ id: "i1", amount: 100 }), item({ id: "i2", amount: 50 })];
    const { groups, ungrouped } = buildRecipientGroups([rpc({ worklist_item_ids: ["i1"] })], [
      ...items,
      item({ id: "i3", caseId: null, invoiceId: null, isBatch: true, amount: 25 }),
    ]);
    const summary = summariseGroups(groups, ungrouped);
    expect(summary.groupCount).toBe(1);
    expect(summary.itemCount).toBe(3);
    expect(summary.ungroupedCount).toBe(2);
    expect(summary.totalAmount).toBe(175);
  });
});
