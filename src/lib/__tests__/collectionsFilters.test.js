import { describe, it, expect } from "vitest";
import {
  DEFAULT_FILTERS,
  VIEW_FLAT,
  VIEW_GROUPED,
  HAS_EMAIL_YES,
  HAS_EMAIL_NO,
  HAS_EMAIL_ANY,
  parseFilterState,
  writeFilterState,
  isFilterActive,
  clearFilters,
  groupSubject,
  itemSubject,
  matchesFilters,
  filterGroups,
  filterItems,
  filterUngrouped,
  sortGroups,
  filterOptions,
  filterChips,
  removeChip,
} from "@/lib/collectionsFilters";

const group = (over = {}) => ({
  key: "email:a@example.com",
  label: "a@example.com",
  hasEmail: true,
  payerNames: ["Private Pay"],
  llcNames: ["Abounding Peace LLC"],
  tracks: ["private_pay"],
  residents: ["Ada Lovelace"],
  totalAmount: 500,
  itemCount: 2,
  oldestDueDate: "2026-08-01",
  items: [],
  ...over,
});

const item = (over = {}) => ({
  id: "i1",
  caseId: "c1",
  amount: 100,
  track: "private_pay",
  trackLabel: "Private Pay",
  payerName: "Private Pay",
  residentName: "Ada Lovelace",
  llcId: "LLC-0011",
  ...over,
});

const LLCS = { "LLC-0011": { llc_id: "LLC-0011", name: "Abounding Peace LLC" } };

describe("parseFilterState", () => {
  it("defaults to the grouped view with nothing filtered", () => {
    expect(parseFilterState(new URLSearchParams())).toEqual(DEFAULT_FILTERS);
  });

  it("reads a multi-select from REPEATED params, not a delimited string", () => {
    // A live LLC is named "Diana Garcia (Sole Proprietor)"; payer names carry
    // commas. Any single-character delimiter is a bug waiting for that name.
    const sp = new URLSearchParams();
    sp.append("llc", "Garcia, Diana (Sole Proprietor)");
    sp.append("llc", "Abounding Peace LLC");
    expect(parseFilterState(sp).llcs).toEqual([
      "Garcia, Diana (Sole Proprietor)",
      "Abounding Peace LLC",
    ]);
  });

  it("reads the flat view off ?group=flat", () => {
    expect(parseFilterState("group=flat").view).toBe(VIEW_FLAT);
    expect(parseFilterState("group=anythingelse").view).toBe(VIEW_GROUPED);
  });

  it("strips currency formatting off the amount bounds", () => {
    const s = parseFilterState("min=$1,000&max=2500");
    expect(s.minAmount).toBe(1000);
    expect(s.maxAmount).toBe(2500);
  });

  it("falls back rather than throwing on a hand-edited link", () => {
    const s = parseFilterState("sort=nonsense&email=maybe&min=abc");
    expect(s.sort).toBe(DEFAULT_FILTERS.sort);
    expect(s.hasEmail).toBe(HAS_EMAIL_ANY);
    expect(s.minAmount).toBeNull();
  });
});

describe("writeFilterState", () => {
  it("round-trips a filter with a comma in its value", () => {
    const state = { ...DEFAULT_FILTERS, llcs: ["Garcia, Diana (Sole Proprietor)"] };
    expect(parseFilterState(writeFilterState(state, new URLSearchParams())).llcs).toEqual(
      state.llcs
    );
  });

  it("writes nothing for a state that is entirely default", () => {
    expect(writeFilterState(DEFAULT_FILTERS, new URLSearchParams()).toString()).toBe("");
  });

  it("preserves params this module does not own", () => {
    const sp = writeFilterState({ ...DEFAULT_FILTERS, view: VIEW_FLAT }, "tab=remittance&view=all");
    expect(sp.get("tab")).toBe("remittance");
    expect(sp.get("view")).toBe("all");
    expect(sp.get("group")).toBe("flat");
  });

  it("drops a filter that has been cleared instead of writing an empty value", () => {
    const sp = writeFilterState({ ...DEFAULT_FILTERS, payers: [], resident: "   " }, "payer=Old&q=x");
    expect(sp.getAll("payer")).toEqual([]);
    expect(sp.get("q")).toBeNull();
  });

  it("emits one param per selected value", () => {
    const sp = writeFilterState({ ...DEFAULT_FILTERS, payers: ["A", "B"] }, new URLSearchParams());
    expect(sp.getAll("payer")).toEqual(["A", "B"]);
  });
});

describe("isFilterActive / clearFilters", () => {
  it("does not treat the view or the sort as a filter — neither hides anything", () => {
    expect(isFilterActive({ ...DEFAULT_FILTERS, view: VIEW_FLAT, sort: "amount" })).toBe(false);
  });

  it("is true for each filter in turn", () => {
    expect(isFilterActive({ ...DEFAULT_FILTERS, payers: ["A"] })).toBe(true);
    expect(isFilterActive({ ...DEFAULT_FILTERS, hasEmail: HAS_EMAIL_NO })).toBe(true);
    expect(isFilterActive({ ...DEFAULT_FILTERS, minAmount: 0 })).toBe(true);
    expect(isFilterActive({ ...DEFAULT_FILTERS, resident: "ada" })).toBe(true);
  });

  it("keeps the view and the sort when clearing", () => {
    const cleared = clearFilters({ ...DEFAULT_FILTERS, view: VIEW_FLAT, sort: "name", payers: ["A"] });
    expect(cleared.view).toBe(VIEW_FLAT);
    expect(cleared.sort).toBe("name");
    expect(cleared.payers).toEqual([]);
  });
});

describe("matchesFilters", () => {
  it("passes everything when nothing is set", () => {
    expect(matchesFilters(groupSubject(group()), DEFAULT_FILTERS)).toBe(true);
  });

  it("matches a group if ANY of its payers is selected", () => {
    const g = group({ payerNames: ["Private Pay", "ILS"] });
    expect(matchesFilters(groupSubject(g), { ...DEFAULT_FILTERS, payers: ["ILS"] })).toBe(true);
    expect(matchesFilters(groupSubject(g), { ...DEFAULT_FILTERS, payers: ["Kaiser"] })).toBe(false);
  });

  it("matches a group if ANY resident in it matches the text", () => {
    const g = group({ residents: ["Ada Lovelace", "Grace Hopper"] });
    expect(matchesFilters(groupSubject(g), { ...DEFAULT_FILTERS, resident: "hopp" })).toBe(true);
    expect(matchesFilters(groupSubject(g), { ...DEFAULT_FILTERS, resident: "turing" })).toBe(false);
  });

  it("treats the amount bounds as inclusive", () => {
    const g = group({ totalAmount: 500 });
    expect(matchesFilters(groupSubject(g), { ...DEFAULT_FILTERS, minAmount: 500 })).toBe(true);
    expect(matchesFilters(groupSubject(g), { ...DEFAULT_FILTERS, maxAmount: 500 })).toBe(true);
    expect(matchesFilters(groupSubject(g), { ...DEFAULT_FILTERS, minAmount: 501 })).toBe(false);
  });

  it("splits groups on has-email", () => {
    const withEmail = groupSubject(group({ hasEmail: true }));
    const without = groupSubject(group({ hasEmail: false }));
    expect(matchesFilters(withEmail, { ...DEFAULT_FILTERS, hasEmail: HAS_EMAIL_YES })).toBe(true);
    expect(matchesFilters(without, { ...DEFAULT_FILTERS, hasEmail: HAS_EMAIL_YES })).toBe(false);
    expect(matchesFilters(without, { ...DEFAULT_FILTERS, hasEmail: HAS_EMAIL_NO })).toBe(true);
  });

  it("excludes an UNKNOWN contact method from either explicit email filter", () => {
    // A loose item belongs to no recipient, so it has no address either way.
    const loose = itemSubject(item(), LLCS);
    expect(loose.hasEmail).toBeNull();
    expect(matchesFilters(loose, { ...DEFAULT_FILTERS, hasEmail: HAS_EMAIL_YES })).toBe(false);
    expect(matchesFilters(loose, { ...DEFAULT_FILTERS, hasEmail: HAS_EMAIL_NO })).toBe(false);
    expect(matchesFilters(loose, DEFAULT_FILTERS)).toBe(true);
  });

  it("takes an item's contact method from its group when it has one", () => {
    expect(itemSubject(item(), LLCS, group({ hasEmail: true })).hasEmail).toBe(true);
    expect(itemSubject(item(), LLCS, group({ hasEmail: false })).hasEmail).toBe(false);
  });

  it("resolves an item's LLC NAME from its code — never shows LLC-00NN", () => {
    expect(itemSubject(item(), LLCS).llcNames).toEqual(["Abounding Peace LLC"]);
    expect(itemSubject(item({ llcId: "LLC-9999" }), LLCS).llcNames).toEqual([]);
  });
});

describe("filterGroups / filterItems / filterUngrouped", () => {
  it("keeps only the groups that match", () => {
    const groups = [group({ key: "a" }), group({ key: "b", payerNames: ["Kaiser"] })];
    expect(filterGroups(groups, { ...DEFAULT_FILTERS, payers: ["Kaiser"] }).map((g) => g.key)).toEqual(["b"]);
  });

  it("runs the same predicate over flat rows, reading contact method via the group index", () => {
    const g = group({ hasEmail: false });
    const index = new Map([["i1", g]]);
    const items = [item({ id: "i1" }), item({ id: "i2" })];
    const kept = filterItems(items, { ...DEFAULT_FILTERS, hasEmail: HAS_EMAIL_NO }, LLCS, index);
    expect(kept.map((i) => i.id)).toEqual(["i1"]);
  });

  it("uses the recipient's LLC names for a grouped row, not the bare code", () => {
    const g = group({ llcNames: ["Sunset Manor LLC"] });
    const index = new Map([["i1", g]]);
    const kept = filterItems([item({ id: "i1" })], { ...DEFAULT_FILTERS, llcs: ["Sunset Manor LLC"] }, LLCS, index);
    expect(kept).toHaveLength(1);
  });

  it("reports how many loose items an explicit contact-method filter hid", () => {
    const items = [item({ id: "i1" }), item({ id: "i2", payerName: "Kaiser" })];
    const res = filterUngrouped(items, { ...DEFAULT_FILTERS, hasEmail: HAS_EMAIL_YES }, LLCS);
    expect(res.items).toEqual([]);
    expect(res.hiddenByEmailFilter).toBe(2);
  });

  it("counts as hidden only what would otherwise have shown", () => {
    const items = [item({ id: "i1" }), item({ id: "i2", payerName: "Kaiser" })];
    const res = filterUngrouped(
      items,
      { ...DEFAULT_FILTERS, hasEmail: HAS_EMAIL_YES, payers: ["Kaiser"] },
      LLCS
    );
    expect(res.hiddenByEmailFilter).toBe(1);
  });

  it("hides nothing when the contact-method filter is off", () => {
    const res = filterUngrouped([item()], DEFAULT_FILTERS, LLCS);
    expect(res.items).toHaveLength(1);
    expect(res.hiddenByEmailFilter).toBe(0);
  });
});

describe("sortGroups", () => {
  const a = group({ key: "a", label: "zeta@x.com", itemCount: 1, totalAmount: 900, oldestDueDate: "2026-08-10" });
  const b = group({ key: "b", label: "alpha@x.com", itemCount: 4, totalAmount: 100, oldestDueDate: "2026-07-01" });
  const c = group({ key: "c", label: "mid@x.com", itemCount: 4, totalAmount: 500, oldestDueDate: null });

  it("defaults to item count, breaking ties on money", () => {
    expect(sortGroups([a, b, c], "count").map((g) => g.key)).toEqual(["c", "b", "a"]);
  });

  it("sorts by amount", () => {
    expect(sortGroups([b, a, c], "amount").map((g) => g.key)).toEqual(["a", "c", "b"]);
  });

  it("sorts by recipient name, case-insensitively", () => {
    expect(sortGroups([a, b, c], "name").map((g) => g.key)).toEqual(["b", "c", "a"]);
  });

  it("puts a group with NO due date LAST — unknown is not urgent", () => {
    expect(sortGroups([a, b, c], "oldest").map((g) => g.key)).toEqual(["b", "a", "c"]);
  });

  it("does not mutate the array it was given", () => {
    const input = [a, b, c];
    sortGroups(input, "amount");
    expect(input.map((g) => g.key)).toEqual(["a", "b", "c"]);
  });
});

describe("filterOptions", () => {
  it("builds payer, LLC and track menus from groups and loose items alike", () => {
    const groups = [
      group({ payerNames: ["Private Pay"], llcNames: ["Abounding Peace LLC"], items: [item()] }),
    ];
    const loose = [item({ id: "i9", payerName: "Kaiser", track: "program_fast", trackLabel: "Program (fast)" })];
    const opts = filterOptions(groups, loose, LLCS);
    expect(opts.payers.map((o) => o.value)).toEqual(["Kaiser", "Private Pay"]);
    expect(opts.llcs.map((o) => o.value)).toEqual(["Abounding Peace LLC"]);
    // Tracks are ordered by their LABEL, which is what the menu shows.
    expect(opts.tracks).toEqual([
      { value: "private_pay", label: "Private Pay" },
      { value: "program_fast", label: "Program (fast)" },
    ]);
  });

  it("carries the track's raw KEY as the value so a relabel does not break a link", () => {
    const opts = filterOptions([], [item()], LLCS);
    expect(opts.tracks[0]).toEqual({ value: "private_pay", label: "Private Pay" });
  });
});

describe("chips", () => {
  const TRACKS = [{ value: "private_pay", label: "Private Pay" }];

  it("is one chip per value, not one per filter", () => {
    const chips = filterChips({ ...DEFAULT_FILTERS, payers: ["A", "B"] }, TRACKS);
    expect(chips).toHaveLength(2);
    expect(chips.map((c) => c.label)).toEqual(["Payer: A", "Payer: B"]);
  });

  it("labels a track chip with the cadence label, not the key", () => {
    const [chip] = filterChips({ ...DEFAULT_FILTERS, tracks: ["private_pay"] }, TRACKS);
    expect(chip.label).toBe("Track: Private Pay");
  });

  it("has no chips when nothing is filtered", () => {
    expect(filterChips(DEFAULT_FILTERS, TRACKS)).toEqual([]);
  });

  it("removes one value without disturbing the others", () => {
    const state = { ...DEFAULT_FILTERS, payers: ["A", "B"], llcs: ["L"] };
    const chip = filterChips(state, TRACKS).find((c) => c.label === "Payer: A");
    const next = removeChip(state, chip);
    expect(next.payers).toEqual(["B"]);
    expect(next.llcs).toEqual(["L"]);
  });

  it("resets the scalar filters it owns", () => {
    const state = { ...DEFAULT_FILTERS, hasEmail: HAS_EMAIL_NO, minAmount: 5, resident: "ada" };
    expect(removeChip(state, { field: "hasEmail" }).hasEmail).toBe(HAS_EMAIL_ANY);
    expect(removeChip(state, { field: "minAmount" }).minAmount).toBeNull();
    expect(removeChip(state, { field: "resident" }).resident).toBe("");
  });

  it("is a no-op for a chip it does not recognise", () => {
    const state = { ...DEFAULT_FILTERS, payers: ["A"] };
    expect(removeChip(state, { field: "nope" }).payers).toEqual(["A"]);
  });
});
