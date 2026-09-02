import { describe, it, expect } from "vitest";
import {
  VIEW_GROUPED, VIEW_FLAT, HAS_EMAIL_ANY, HAS_EMAIL_YES, HAS_EMAIL_NO,
  EMPTY_FILTERS, PARAM,
  readViewState, writeViewState, hasActiveFilters, filterChips, removeFilter,
  filterOptions, groupMatchesFilters, itemMatchesFilters, filterSections,
} from "@/lib/collectionsFilters";

const DEFAULT_SORT = "item_count";

const LLC_BY_CODE = {
  "LLC-0007": { llc_id: "LLC-0007", name: "Abounding Peace LLC" },
  "LLC-0011": { llc_id: "LLC-0011", name: "Golden Heritage Senior Care LLC" },
};

const group = (over = {}) => ({
  key: "email:ap@example.org",
  label: "ap@example.org",
  hasEmail: true,
  payerNames: ["ASC"],
  llcNames: ["Abounding Peace LLC"],
  trackLabels: ["Program payers - fast"],
  residentNames: ["Ada Lovelace", "Grace Hopper"],
  totalAmount: 1000,
  ...over,
});

const item = (over = {}) => ({
  id: "i1",
  payerName: "ASC",
  llcId: "LLC-0007",
  trackLabel: "Program payers - fast",
  residentName: "Ada Lovelace",
  amount: 1000,
  status: "open",
  ...over,
});

const params = (str) => new URLSearchParams(str);

describe("URL round trip", () => {
  it("defaults to grouped, the default sort and no filters", () => {
    const state = readViewState(params(""), DEFAULT_SORT);
    expect(state.view).toBe(VIEW_GROUPED);
    expect(state.sort).toBe(DEFAULT_SORT);
    expect(state.filters).toEqual(EMPTY_FILTERS);
  });

  it("keeps a plain worklist URL clean — defaults write nothing", () => {
    const out = writeViewState(
      params(""),
      { view: VIEW_GROUPED, sort: DEFAULT_SORT, filters: EMPTY_FILTERS },
      DEFAULT_SORT
    );
    expect(out.toString()).toBe("");
  });

  it("survives a refresh: write then read gives the same state back", () => {
    const state = {
      view: VIEW_FLAT,
      sort: "total_amount",
      filters: {
        payers: ["ASC", "Kaiser"],
        llcs: ["Abounding Peace LLC"],
        tracks: ["MasterCare"],
        min: "100",
        max: "5000",
        resident: "hopper",
        hasEmail: HAS_EMAIL_NO,
      },
    };
    const out = writeViewState(params(""), state, DEFAULT_SORT);
    expect(readViewState(out, DEFAULT_SORT)).toEqual(state);
  });

  it("carries multi-selects as repeated params, so a comma in a name is safe", () => {
    // "Diana Garcia (Sole Proprietor)" is a live LLC name; any single-character
    // delimiter is a bug waiting for the name that contains it.
    const withComma = {
      view: VIEW_GROUPED,
      sort: DEFAULT_SORT,
      filters: { ...EMPTY_FILTERS, llcs: ["Diana Garcia, Sole Proprietor", "Legacy Lane LLC"] },
    };
    const out = writeViewState(params(""), withComma, DEFAULT_SORT);
    expect(out.getAll(PARAM.llc)).toEqual(["Diana Garcia, Sole Proprietor", "Legacy Lane LLC"]);
    expect(readViewState(out, DEFAULT_SORT).filters.llcs).toEqual([
      "Diana Garcia, Sole Proprietor",
      "Legacy Lane LLC",
    ]);
  });

  it("leaves unrelated params (the tab, the legacy grid) alone", () => {
    const out = writeViewState(
      params("tab=remittance&view=all"),
      { view: VIEW_FLAT, sort: DEFAULT_SORT, filters: EMPTY_FILTERS },
      DEFAULT_SORT
    );
    expect(out.get("tab")).toBe("remittance");
    expect(out.get("view")).toBe("all");
    expect(out.get(PARAM.group)).toBe(VIEW_FLAT);
  });

  it("replaces a previous multi-select rather than appending to it", () => {
    const first = writeViewState(
      params(""),
      { view: VIEW_GROUPED, sort: DEFAULT_SORT, filters: { ...EMPTY_FILTERS, payers: ["ASC", "ILS"] } },
      DEFAULT_SORT
    );
    const second = writeViewState(
      first,
      { view: VIEW_GROUPED, sort: DEFAULT_SORT, filters: { ...EMPTY_FILTERS, payers: ["Kaiser"] } },
      DEFAULT_SORT
    );
    expect(second.getAll(PARAM.payer)).toEqual(["Kaiser"]);
  });

  it("ignores a junk email filter rather than filtering on nonsense", () => {
    expect(readViewState(params("email=maybe"), DEFAULT_SORT).filters.hasEmail).toBe(HAS_EMAIL_ANY);
  });
});

describe("chips", () => {
  it("is inactive with no filters", () => {
    expect(hasActiveFilters(EMPTY_FILTERS)).toBe(false);
    expect(filterChips(EMPTY_FILTERS)).toEqual([]);
  });

  it("makes one removable chip per active filter", () => {
    const filters = {
      payers: ["ASC", "ILS"],
      llcs: ["Abounding Peace LLC"],
      tracks: [],
      min: "100",
      max: "",
      resident: " hopper ",
      hasEmail: HAS_EMAIL_NO,
    };
    expect(hasActiveFilters(filters)).toBe(true);
    expect(filterChips(filters).map((c) => c.label)).toEqual([
      "Payer: ASC",
      "Payer: ILS",
      "LLC: Abounding Peace LLC",
      "Min $100",
      'Resident: "hopper"',
      "No billing email",
    ]);
  });

  it("does not count whitespace as a resident filter", () => {
    expect(hasActiveFilters({ ...EMPTY_FILTERS, resident: "   " })).toBe(false);
  });

  it("removes exactly the chip asked for", () => {
    const filters = { ...EMPTY_FILTERS, payers: ["ASC", "ILS"], hasEmail: HAS_EMAIL_YES };
    expect(removeFilter(filters, "payers", "ASC").payers).toEqual(["ILS"]);
    expect(removeFilter(filters, "hasEmail").hasEmail).toBe(HAS_EMAIL_ANY);
    expect(removeFilter({ ...filters, min: "50" }, "min").min).toBe("");
  });
});

describe("filterOptions", () => {
  it("offers only values present in today's work, LLCs as names", () => {
    const options = filterOptions({
      groups: [group(), group({ payerNames: ["Kaiser"], llcNames: ["Zed LLC"], trackLabels: ["MasterCare"] })],
      items: [item({ payerName: "Alta", llcId: "LLC-0011", trackLabel: "Private Pay" })],
      llcByCode: LLC_BY_CODE,
    });
    expect(options.payers.map((o) => o.value)).toEqual(["Alta", "ASC", "Kaiser"]);
    expect(options.llcs.map((o) => o.value)).toEqual([
      "Abounding Peace LLC",
      "Golden Heritage Senior Care LLC",
      "Zed LLC",
    ]);
    expect(options.tracks.map((o) => o.value)).toEqual([
      "MasterCare", "Private Pay", "Program payers - fast",
    ]);
  });
});

describe("groupMatchesFilters", () => {
  it("passes everything when no filter is set", () => {
    expect(groupMatchesFilters(group(), EMPTY_FILTERS)).toBe(true);
  });

  it("matches a multi-select if ANY of the group's values is selected", () => {
    expect(groupMatchesFilters(group(), { ...EMPTY_FILTERS, payers: ["ASC", "Kaiser"] })).toBe(true);
    expect(groupMatchesFilters(group(), { ...EMPTY_FILTERS, payers: ["Kaiser"] })).toBe(false);
  });

  it("matches an LLC filter on a group that spans several LLCs", () => {
    const g = group({ llcNames: ["Abounding Peace LLC", "Golden Heritage Senior Care LLC"] });
    expect(groupMatchesFilters(g, { ...EMPTY_FILTERS, llcs: ["Golden Heritage Senior Care LLC"] })).toBe(true);
  });

  it("applies min/max to the group's TOTAL", () => {
    expect(groupMatchesFilters(group({ totalAmount: 1000 }), { ...EMPTY_FILTERS, min: "1500" })).toBe(false);
    expect(groupMatchesFilters(group({ totalAmount: 1000 }), { ...EMPTY_FILTERS, max: "1500" })).toBe(true);
    expect(
      groupMatchesFilters(group({ totalAmount: 1000 }), { ...EMPTY_FILTERS, min: "500", max: "1500" })
    ).toBe(true);
  });

  it("matches the resident text against ANY resident in the group", () => {
    expect(groupMatchesFilters(group(), { ...EMPTY_FILTERS, resident: "hopper" })).toBe(true);
    expect(groupMatchesFilters(group(), { ...EMPTY_FILTERS, resident: "HOPPER" })).toBe(true);
    expect(groupMatchesFilters(group(), { ...EMPTY_FILTERS, resident: "turing" })).toBe(false);
  });

  it("splits on has-email", () => {
    expect(groupMatchesFilters(group({ hasEmail: false }), { ...EMPTY_FILTERS, hasEmail: HAS_EMAIL_NO })).toBe(true);
    expect(groupMatchesFilters(group({ hasEmail: false }), { ...EMPTY_FILTERS, hasEmail: HAS_EMAIL_YES })).toBe(false);
  });
});

describe("itemMatchesFilters", () => {
  const ctx = {
    llcByCode: LLC_BY_CODE,
    groupByItemId: { i1: { hasEmail: true }, i2: { hasEmail: false } },
  };

  it("resolves the item's LLC to a name before matching", () => {
    expect(itemMatchesFilters(item(), { ...EMPTY_FILTERS, llcs: ["Abounding Peace LLC"] }, ctx)).toBe(true);
    expect(itemMatchesFilters(item(), { ...EMPTY_FILTERS, llcs: ["LLC-0007"] }, ctx)).toBe(false);
  });

  it("reads has-email from the item's recipient group", () => {
    expect(itemMatchesFilters(item({ id: "i1" }), { ...EMPTY_FILTERS, hasEmail: HAS_EMAIL_YES }, ctx)).toBe(true);
    expect(itemMatchesFilters(item({ id: "i2" }), { ...EMPTY_FILTERS, hasEmail: HAS_EMAIL_YES }, ctx)).toBe(false);
    expect(itemMatchesFilters(item({ id: "i2" }), { ...EMPTY_FILTERS, hasEmail: HAS_EMAIL_NO }, ctx)).toBe(true);
  });

  it("excludes an item in NO group from either email answer, rather than guessing", () => {
    // A batch action or an invoice with no open case belongs to no recipient,
    // so it has no email either way. The filter bar says how many that hides.
    const orphan = item({ id: "ghost" });
    expect(itemMatchesFilters(orphan, { ...EMPTY_FILTERS, hasEmail: HAS_EMAIL_YES }, ctx)).toBe(false);
    expect(itemMatchesFilters(orphan, { ...EMPTY_FILTERS, hasEmail: HAS_EMAIL_NO }, ctx)).toBe(false);
    expect(itemMatchesFilters(orphan, EMPTY_FILTERS, ctx)).toBe(true);
  });

  it("applies min/max to the ITEM's own amount", () => {
    expect(itemMatchesFilters(item({ amount: 50 }), { ...EMPTY_FILTERS, min: "100" }, ctx)).toBe(false);
    expect(itemMatchesFilters(item({ amount: 50 }), { ...EMPTY_FILTERS, max: "100" }, ctx)).toBe(true);
  });

  it("ignores a non-numeric bound rather than hiding everything", () => {
    expect(itemMatchesFilters(item({ amount: 50 }), { ...EMPTY_FILTERS, min: "abc" }, ctx)).toBe(true);
  });
});

describe("filterSections", () => {
  it("filters each section and keeps the shape", () => {
    const sections = {
      overdue: [item({ id: "i1", payerName: "ASC" }), item({ id: "i2", payerName: "Kaiser" })],
      due_soon: [item({ id: "i3", payerName: "Kaiser" })],
      mastercare: [],
      remittance: [],
    };
    const out = filterSections(sections, { ...EMPTY_FILTERS, payers: ["Kaiser"] }, {
      llcByCode: LLC_BY_CODE,
      groupByItemId: {},
    });
    expect(Object.keys(out)).toEqual(["overdue", "due_soon", "mastercare", "remittance"]);
    expect(out.overdue.map((i) => i.id)).toEqual(["i2"]);
    expect(out.due_soon.map((i) => i.id)).toEqual(["i3"]);
  });
});
