// @vitest-environment jsdom
//
// Real mount + real keyboard events for the type-to-jump category picker.
//
// The repo's default vitest environment is `node` (vitest.config.js), which is
// why the rest of the suite tests pure logic only — and why `src/lib/utils.js`
// touching `window` at module scope breaks any node-env test that imports a
// @/components/ui/* file. This file opts into jsdom so the component itself can
// be driven the way the accountant drives it.
//
// NOT covered here: the actual pixel scrolling. jsdom does not implement
// Element.prototype.scrollIntoView, so these tests assert the HIGHLIGHT moves
// to the right row (the thing that decides what Enter takes). Whether the row
// is scrolled into view has to be confirmed on the live screen.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import CategoryPicker from "@/components/common/CategoryPicker";

// React 18 prints "testing environment is not configured to support act(...)"
// for every render unless this flag is set. Set it so this file adds no noise
// to the suite's output.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const LIVE = [
  ["100", "Food & Groceries"], ["110", "Resident Supplies"], ["120", "Activities & Recreation"],
  ["150", "Worker Advances (Repayable)"], ["200", "Utilities"], ["210", "Maintenance & Repairs"],
  ["220", "Cleaning & Janitorial"], ["225", "Small Equipment & Furnishings"], ["226", "Capital Equipment"],
  ["230", "Laundry & Linen"], ["240", "Transportation"], ["245", "Travel & Lodging"],
  ["250", "Landscaping & Grounds"], ["260", "Bed Lease Facility Payouts"], ["320", "Contract Labor"],
  ["330", "Staff Training & Continuing Education"], ["400", "Office Supplies"], ["410", "Software & Subscriptions"],
  ["420", "Marketing & Advertising"], ["430", "Professional Services"], ["500", "Insurance"],
  ["510", "Rent / Lease"], ["520", "Licensing & Fees"], ["530", "Taxes & Government"],
  ["540", "Bad Debt Expense"], ["550", "Bank & Merchant Fees"], ["560", "Consulting Fees"],
  ["600", "MasterCare Recup Rev"], ["610", "MC Long-Term Rev"], ["620", "Private Pay Rev"],
  ["630", "Alta/CalAIM/ASC Rev"], ["640", "ILS/Kaiser/Sutter Rev"], ["650", "Bed Lease Rev"],
  ["660", "Placement Fee Income"], ["670", "Consulting Fee Income"], ["900", "Intercompany Transfers"],
  ["910", "Intercompany Loans"], ["920", "Owner Draw / Owner Contribution"], ["950", "Reimbursable - Employee"],
  ["960", "Reimbursable - Resident"], ["970", "Customer Refunds & Allowances"], ["999", "Uncategorized / Unknown"],
  ["3700", "Contractor Welfare - Meals"], ["3710", "Contractor Welfare - Gifts (non-cash)"],
  ["3720", "Contractor Welfare - Gift Cards/Cash (1099 reportable)"],
].map(([code, name]) => ({ id: `cat-${code}`, code, name, active: true }));

// The server sorts `code` as TEXT, so hand the component the wrong order on
// purpose — the picker is responsible for the numeric order.
const SERVER_ORDER = [...LIVE].sort((a, b) => a.code.localeCompare(b.code));

let container;
let root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  // jsdom has no scrollIntoView; the component guards on it, but stub it so we
  // can at least assert it is asked for the right row.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function mount(props = {}) {
  const onChange = props.onChange || vi.fn();
  act(() => {
    root.render(
      React.createElement(CategoryPicker, {
        value: "",
        categories: SERVER_ORDER,
        ...props,
        onChange,
      }),
    );
  });
  return { onChange };
}

const trigger = () => container.querySelector('button[aria-haspopup="listbox"]');
const openIt = () => act(() => { trigger().dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const search = () => container.querySelector("input");
const options = () => Array.from(container.querySelectorAll('[role="option"]'));
const labels = () => options().map((o) => o.textContent.trim());
// The highlighted row == the one aria-activedescendant names. Resolve it by
// attribute selector (jsdom here has no CSS.escape and the ids contain no
// selector-safe guarantee).
const byId = (id) => container.querySelector(`[id="${id}"]`);
const activeDescendantLabel = () => {
  const id = search().getAttribute("aria-activedescendant");
  if (!id) return null;
  return byId(id)?.textContent.trim() ?? null;
};
// Independent check: the row carrying the highlight styling.
const highlightedLabel = () => {
  const row = options().find((o) => / bg-accent /.test(` ${o.className} `));
  return row ? row.textContent.trim() : null;
};

// Type into the search box the way a browser does: set the value through the
// native setter, then fire `input` so React's onChange runs.
function type(text) {
  const el = search();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  act(() => {
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function key(name) {
  act(() => {
    search().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });
}

describe("opening the picker", () => {
  it("renders nothing until it is opened", () => {
    mount();
    expect(options()).toHaveLength(0);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("shows ALL 45 rows, in numeric code order, as 'CODE - Name'", () => {
    mount();
    openIt();
    const got = labels();
    expect(got).toHaveLength(45);
    expect(got[0]).toBe("100 - Food & Groceries");
    expect(got[4]).toBe("200 - Utilities");
    expect(got[16]).toBe("400 - Office Supplies");
    // Four-digit codes land at the END, not between 330 and 400.
    expect(got.slice(-4)).toEqual([
      "999 - Uncategorized / Unknown",
      "3700 - Contractor Welfare - Meals",
      "3710 - Contractor Welfare - Gifts (non-cash)",
      "3720 - Contractor Welfare - Gift Cards/Cash (1099 reportable)",
    ]);
  });

  it("is ready for typing right away — the search box is focused", () => {
    mount();
    openIt();
    expect(document.activeElement).toBe(search());
  });

  it("starts with the already-selected row highlighted, so arrows move from there", () => {
    mount({ value: "cat-200" });
    openIt();
    expect(activeDescendantLabel()).toBe("200 - Utilities");
  });

  it("starts with an empty search box each time it opens", () => {
    mount();
    openIt();
    type("office");
    expect(search().value).toBe("office");
    act(() => { trigger().dispatchEvent(new MouseEvent("click", { bubbles: true })); }); // close
    openIt();
    expect(search().value).toBe("");
  });
});

describe('typing "200"', () => {
  it("jumps the highlight to 200 - Utilities and keeps all 45 rows visible", () => {
    mount();
    openIt();
    type("200");
    expect(activeDescendantLabel()).toBe("200 - Utilities");
    expect(highlightedLabel()).toBe("200 - Utilities");
    expect(options()).toHaveLength(45); // nothing hidden
  });

  it("scrolls that row into view", () => {
    mount();
    openIt();
    Element.prototype.scrollIntoView.mockClear();
    type("200");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    const row = Element.prototype.scrollIntoView.mock.instances.at(-1);
    expect(row.textContent.trim()).toBe("200 - Utilities");
  });

  it("Enter then saves exactly that category id", () => {
    const { onChange } = mount();
    openIt();
    type("200");
    key("Enter");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("cat-200");
    expect(options()).toHaveLength(0); // closed
  });
});

describe('typing "office"', () => {
  it("jumps to 400 - Office Supplies, full list still there", () => {
    mount();
    openIt();
    type("office");
    expect(activeDescendantLabel()).toBe("400 - Office Supplies");
    expect(options()).toHaveLength(45);
  });

  it("is case-insensitive", () => {
    mount();
    openIt();
    type("OFFICE");
    expect(activeDescendantLabel()).toBe("400 - Office Supplies");
  });

  it("Enter saves the Office Supplies id", () => {
    const { onChange } = mount();
    openIt();
    type("office");
    key("Enter");
    expect(onChange).toHaveBeenCalledWith("cat-400");
  });
});

describe("arrow keys", () => {
  it("move down and up from the highlighted row", () => {
    mount();
    openIt();
    type("200");
    key("ArrowDown");
    expect(activeDescendantLabel()).toBe("210 - Maintenance & Repairs");
    key("ArrowDown");
    expect(activeDescendantLabel()).toBe("220 - Cleaning & Janitorial");
    key("ArrowUp");
    expect(activeDescendantLabel()).toBe("210 - Maintenance & Repairs");
  });

  it("Enter takes the row the arrows landed on, not the typed match", () => {
    const { onChange } = mount();
    openIt();
    type("200");
    key("ArrowDown");
    key("Enter");
    expect(onChange).toHaveBeenCalledWith("cat-210");
  });

  it("do not wrap past the ends", () => {
    mount();
    openIt();
    type("100"); // first row
    key("ArrowUp");
    expect(activeDescendantLabel()).toBe("100 - Food & Groceries");
    type("3720"); // last row
    key("ArrowDown");
    expect(activeDescendantLabel()).toBe("3720 - Contractor Welfare - Gift Cards/Cash (1099 reportable)");
  });

  it("start at the first row when nothing is highlighted yet", () => {
    mount();
    openIt();
    key("ArrowDown");
    expect(activeDescendantLabel()).toBe("100 - Food & Groceries");
  });
});

describe("Esc", () => {
  it("closes without changing anything", () => {
    const { onChange } = mount({ value: "cat-200" });
    openIt();
    type("office");
    key("Escape");
    expect(options()).toHaveLength(0);
    expect(onChange).not.toHaveBeenCalled();
    // The selection on the trigger is untouched.
    expect(trigger().textContent.trim()).toBe("200 - Utilities");
  });

  it("does not let the Escape reach the surrounding coding modal", () => {
    mount();
    openIt();
    const seen = [];
    const spy = (e) => seen.push(e.key);
    document.addEventListener("keydown", spy);
    key("Escape");
    document.removeEventListener("keydown", spy);
    expect(seen).not.toContain("Escape");
  });
});

describe("no match", () => {
  it('shows a "No match" hint, keeps the list, and changes nothing', () => {
    const { onChange } = mount({ value: "cat-200" });
    openIt();
    type("zzzzz");
    expect(container.textContent).toContain("No match");
    expect(options()).toHaveLength(45);
    // Her current selection is still highlighted and still selected.
    expect(activeDescendantLabel()).toBe("200 - Utilities");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaves the highlight where the last good match put it", () => {
    mount();
    openIt();
    type("office");
    expect(activeDescendantLabel()).toBe("400 - Office Supplies");
    type("officezzz");
    expect(container.textContent).toContain("No match");
    expect(activeDescendantLabel()).toBe("400 - Office Supplies");
  });

  it("does not scroll on a miss", () => {
    mount();
    openIt();
    type("office");
    Element.prototype.scrollIntoView.mockClear();
    type("officezzz");
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it("shows no hint for an empty box", () => {
    mount();
    openIt();
    expect(container.textContent).not.toContain("No match");
  });
});

describe("clicking a row", () => {
  it("saves that category id", () => {
    const { onChange } = mount();
    openIt();
    const row = options().find((o) => o.textContent.includes("520 - Licensing & Fees"));
    act(() => row.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onChange).toHaveBeenCalledWith("cat-520");
  });
});

describe("disabled", () => {
  it("cannot be opened (bulk coding disables it while 'use the rule' is on)", () => {
    mount({ disabled: true });
    expect(trigger().disabled).toBe(true);
    openIt();
    expect(options()).toHaveLength(0);
  });
});

describe("the saved value is the same id the old <Select> produced", () => {
  it("every row, clicked, reports its own unmodified id", () => {
    const { onChange } = mount();
    SERVER_ORDER.forEach((cat) => {
      openIt();
      const row = byId(`category-option-${cat.id}`);
      expect(row, cat.id).toBeTruthy();
      act(() => row.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    });
    expect(onChange.mock.calls.map(([id]) => id).sort()).toEqual(
      SERVER_ORDER.map((c) => c.id).sort(),
    );
  });
});
