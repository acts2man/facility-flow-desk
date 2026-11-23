/**
 * The ride-advance panel, end to end on the real proof case.
 *
 * THE CASE: the $12.72 Lyft charge of 2026-10-27 (bank_transaction
 * f5c3c023-…, still `pending_coding`) against Donnovan Williams Sr's
 * 2026-10-17..10-30 deduction of -$12.72 (staff_payroll_adjustment
 * 0eb04847-…, applied, unlinked). Both rows are real, read from production on
 * 2026-11-23.
 *
 * What this proves, in order:
 *   1. the suggestion is ON SCREEN for that charge, naming the worker, the
 *      amount, the pay period and both companies;
 *   2. clicking "Use this" hands back that deduction;
 *   3. the resulting allocation is category 150 with that worker on it;
 *   4. the link would then be written for exactly that pair — and is dropped
 *      if the accountant changes the worker or the category afterwards;
 *   5. once linked, the same charge renders the read-only "already linked"
 *      state and the deduction is not offered again.
 *
 * Rendered with renderToString under the `node` environment, the same way
 * mcLongTermCard.render.test.jsx and weeklyInsuranceCheckRow.render.test.jsx
 * do — the panel takes plain props precisely so every state is renderable
 * without a browser.
 */
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";

// src/lib/utils.js reads window.self / window.top at import time.
vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

import RideAdvanceSuggestion from "@/components/finance/RideAdvanceSuggestion";
import {
  WORKER_ADVANCE_CODE,
  TRANSPORTATION_CODE,
  NO_DEDUCTION_NOTE,
  advanceAllocation,
  advanceAllocationNoWorker,
  buildRideSuggestion,
  categoryIdByCode,
  rideLinkIsStillValid,
  transportationAllocation,
} from "@/lib/rideAdvanceMatch";

// ── The real rows ──────────────────────────────────────────────────────────
const CHARGE = {
  id: "f5c3c023-5408-441a-8f42-1e42858c3e9d",
  transaction_date: "2026-10-27",
  amount: 12.72,
  direction: "debit",
  status: "pending_coding",
  llc_id: "LLC-0009",
  card_last_four: "8086",
  description:
    "PURCHASE                                AUTHORIZED ON   10/25 LYFT   *STANDARD 1        LYFT.COM      CA  S306298523956414   CARD 8086",
};

const DEDUCTION = {
  id: "0eb04847-48ce-4e7d-a391-36848724dc66",
  staff_id: "20d8a7d6-fc57-4409-8efc-cca5d5e77404",
  adjustment_type: "deduction",
  period_start: "2026-10-17",
  period_end: "2026-10-30",
  amount: -12.72,
  applied: true,
  description: "Lyft/Uber ride",
  llc_id: "LLC-0012",
  ride_bank_transaction_id: null,
};

const WILLIAMS_SR = { id: DEDUCTION.staff_id, first_name: "Donnovan", last_name: "Williams Sr", status: "active" };
const WILLIAMS_JR = { id: "905ba8e4", first_name: "Donovan", last_name: "Williams Jr", status: "active" };
const STAFF = [WILLIAMS_SR, WILLIAMS_JR, { id: "x", full_name: "Torika Cowa", status: "active" }];

const LLC_BY_CODE = {
  "LLC-0009": { llc_id: "LLC-0009", name: "Loving Legacy Senior Care LLC" },
  "LLC-0012": { llc_id: "LLC-0012", name: "Vita Bella Elderly Care LLC" },
};

const CATEGORIES = [
  { id: "cat-150", code: "150", name: "Worker Advances (Repayable)" },
  { id: "cat-240", code: "240", name: "Transportation" },
];

const BLANK_ALLOCATION = {
  facility_id: "fac-1",
  expense_category_id: "",
  resident_id: null,
  staff_id: null,
  amount: 12.72,
  notes: "",
};

const noop = () => {};

function render(suggestion, overrides = {}) {
  return renderToString(
    <RideAdvanceSuggestion
      suggestion={suggestion}
      charge={CHARGE}
      staffList={STAFF}
      llcByCode={LLC_BY_CODE}
      onAcceptAdvance={noop}
      onChooseAdvanceNoDeduction={noop}
      onChooseCompanyPays={noop}
      onDismiss={noop}
      {...overrides}
    />
  );
}

describe("step 1 — the suggestion is on screen for the $12.72 charge", () => {
  const suggestion = buildRideSuggestion({ charge: CHARGE, deductions: [DEDUCTION], charges: [CHARGE] });

  it("is the confirmable single-match state", () => {
    expect(suggestion.kind).toBe("one");
    expect(suggestion.deduction.id).toBe(DEDUCTION.id);
  });

  it("says it is an advance rather than a transportation cost", () => {
    const html = render(suggestion);
    expect(html).toContain("This looks like a worker advance, not a transportation cost.");
  });

  it("names the worker, the amount and the pay period", () => {
    const html = render(suggestion);
    expect(html).toContain("Donnovan Williams Sr");
    expect(html).toContain("$12.72");
    expect(html).toContain("2026-10-17");
    expect(html).toContain("2026-10-30");
  });

  it("names BOTH companies and says no transfer is created between them", () => {
    const html = render(suggestion);
    expect(html).toContain("Loving Legacy"); // the card that paid
    expect(html).toContain("Vita Bella"); // the payroll that deducts
    expect(html).toContain("no transfer between them is created");
  });

  it("warns that another active worker has almost the same name, and shows the id", () => {
    const html = render(suggestion);
    expect(html).toContain("Another active worker has almost the same name");
    expect(html).toContain("Donovan Williams Jr");
    expect(html).toContain(DEDUCTION.staff_id);
  });

  it("states that nothing is saved until Save is clicked", () => {
    const html = render(suggestion);
    expect(html).toContain("150");
    expect(html).toContain("Nothing is saved until you click Save.");
  });

  it("offers a way to reject it", () => {
    expect(render(suggestion)).toContain("Not a match");
  });
});

describe("step 2 — clicking Use this hands back that deduction", () => {
  it("passes the deduction to onAcceptAdvance", () => {
    // The button's onClick is read off the element tree rather than clicked in
    // a browser: the panel is a pure function of its props, so the wiring is
    // the thing to prove.
    const suggestion = buildRideSuggestion({ charge: CHARGE, deductions: [DEDUCTION], charges: [CHARGE] });
    const accepted = [];
    const tree = (
      <RideAdvanceSuggestion
        suggestion={suggestion}
        charge={CHARGE}
        staffList={STAFF}
        llcByCode={LLC_BY_CODE}
        onAcceptAdvance={(d) => accepted.push(d)}
        onChooseAdvanceNoDeduction={noop}
        onChooseCompanyPays={noop}
        onDismiss={noop}
      />
    );
    // Walk the rendered element tree for the "Use this" button and fire it.
    const found = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      if (node.props?.children !== undefined) walk(node.props.children);
      if (node.props?.onClick && node.props?.children === "Use this") found.push(node);
    };
    walk(RideAdvanceSuggestion(tree.props));
    expect(found).toHaveLength(1);
    found[0].props.onClick();
    expect(accepted).toHaveLength(1);
    expect(accepted[0].id).toBe(DEDUCTION.id);
  });
});

describe("step 3 — confirming produces a 150 allocation with the worker on it", () => {
  it("codes 150 Worker Advances and names Donnovan Williams Sr", () => {
    const alloc = advanceAllocation(BLANK_ALLOCATION, {
      categoryId: categoryIdByCode(CATEGORIES, WORKER_ADVANCE_CODE),
      staffId: DEDUCTION.staff_id,
    });
    expect(alloc.expense_category_id).toBe("cat-150");
    expect(alloc.staff_id).toBe(DEDUCTION.staff_id);
    expect(alloc.resident_id).toBe(null);
    // The money and the home are untouched by the suggestion.
    expect(alloc.amount).toBe(12.72);
    expect(alloc.facility_id).toBe("fac-1");
  });
});

describe("step 4 — the link is written for that pair, and only while it still fits", () => {
  const advance = advanceAllocation(BLANK_ALLOCATION, {
    categoryId: "cat-150",
    staffId: DEDUCTION.staff_id,
  });

  it("is valid for the confirmed worker on the advance category", () => {
    expect(rideLinkIsStillValid({ deduction: DEDUCTION, allocations: [advance], categories: CATEGORIES })).toBe(true);
  });

  it("is dropped if the worker is changed afterwards", () => {
    const moved = { ...advance, staff_id: WILLIAMS_JR.id };
    expect(rideLinkIsStillValid({ deduction: DEDUCTION, allocations: [moved], categories: CATEGORIES })).toBe(false);
  });

  it("is dropped if the category is changed back to Transportation", () => {
    const recoded = { ...advance, expense_category_id: "cat-240" };
    expect(rideLinkIsStillValid({ deduction: DEDUCTION, allocations: [recoded], categories: CATEGORIES })).toBe(false);
  });

  it("is dropped if the charge is split across several rows", () => {
    expect(
      rideLinkIsStillValid({ deduction: DEDUCTION, allocations: [advance, advance], categories: CATEGORIES })
    ).toBe(false);
  });

  it("is never valid with no deduction confirmed", () => {
    expect(rideLinkIsStillValid({ deduction: null, allocations: [advance], categories: CATEGORIES })).toBe(false);
  });
});

describe("step 5 — once linked, it is not offered again", () => {
  const linked = { ...DEDUCTION, ride_bank_transaction_id: CHARGE.id };

  it("renders the read-only already-linked state for this charge", () => {
    const suggestion = buildRideSuggestion({ charge: CHARGE, deductions: [linked], charges: [CHARGE] });
    expect(suggestion.kind).toBe("linked");
    const html = render(suggestion);
    expect(html).toContain("already linked to a payroll deduction");
    expect(html).toContain("cannot be charged for this ride twice");
    // No confirm button in this state.
    expect(html).not.toContain("Use this");
  });

  it("offers nothing against a second, identical charge", () => {
    const twin = { ...CHARGE, id: "second-charge", transaction_date: "2026-10-28" };
    const suggestion = buildRideSuggestion({ charge: twin, deductions: [linked], charges: [CHARGE, twin] });
    expect(suggestion.kind).toBe("none");
    expect(suggestion.candidates).toHaveLength(0);
    expect(suggestion.linkedElsewhere.map((d) => d.id)).toEqual([DEDUCTION.id]);
  });
});

describe("the no-deduction fallback", () => {
  const suggestion = buildRideSuggestion({ charge: CHARGE, deductions: [], charges: [CHARGE] });

  it("defaults to Transportation and says why, in those words", () => {
    expect(suggestion.kind).toBe("none");
    const html = render(suggestion);
    expect(html).toContain("No matching ride deduction found yet.");
    expect(html).toContain(String(TRANSPORTATION_CODE));
    expect(html).toContain(NO_DEDUCTION_NOTE);
  });

  it("offers both choices: advance to a worker, or company pays", () => {
    const html = render(suggestion);
    expect(html).toContain("Advance to a worker");
    expect(html).toContain("Company pays");
  });

  it('"Company pays" writes 240 with the note and no worker', () => {
    const alloc = transportationAllocation(BLANK_ALLOCATION, { categoryId: "cat-240" });
    expect(alloc.expense_category_id).toBe("cat-240");
    expect(alloc.staff_id).toBe(null);
    expect(alloc.notes).toBe(NO_DEDUCTION_NOTE);
  });

  it("keeps a note the accountant already typed, and never doubles the reason", () => {
    const typed = transportationAllocation({ ...BLANK_ALLOCATION, notes: "ride for Nina Johnson" }, { categoryId: "cat-240" });
    expect(typed.notes).toBe(`ride for Nina Johnson — ${NO_DEDUCTION_NOTE}`);
    expect(transportationAllocation(typed, { categoryId: "cat-240" }).notes).toBe(typed.notes);
  });

  it('"Advance to a worker" sets 150 and leaves the worker to be picked', () => {
    const alloc = advanceAllocationNoWorker(BLANK_ALLOCATION, { categoryId: "cat-150" });
    expect(alloc.expense_category_id).toBe("cat-150");
    expect(alloc.staff_id).toBe(null);
  });

  it("names an unapplied match instead of silently reporting none", () => {
    const unapplied = { ...DEDUCTION, id: "unapplied", applied: false };
    const s = buildRideSuggestion({ charge: CHARGE, deductions: [unapplied], charges: [CHARGE] });
    expect(s.kind).toBe("none");
    expect(s.waiting).toHaveLength(1);
    const html = render(s);
    expect(html).toContain("not been applied to a payout yet");
  });
});

describe("the contested state never pre-fills", () => {
  it("shows a pick-list and names the other charge it could belong to", () => {
    const twin = { ...CHARGE, id: "twin", transaction_date: "2026-10-24" };
    const s = buildRideSuggestion({ charge: CHARGE, deductions: [DEDUCTION], charges: [CHARGE, twin] });
    expect(s.kind).toBe("contested");
    const html = render(s);
    expect(html).toContain("it also matches another ride charge");
    expect(html).toContain("2026-10-24");
    expect(html).toContain("None of these");
  });
});

describe("a non-ride row renders nothing at all", () => {
  it("returns null for a Walmart debit", () => {
    const walmart = { ...CHARGE, description: "PURCHASE WALMART #1234" };
    const s = buildRideSuggestion({ charge: walmart, deductions: [DEDUCTION], charges: [walmart] });
    expect(s.kind).toBe("not_a_ride");
    expect(render(s)).toBe("");
  });
});
