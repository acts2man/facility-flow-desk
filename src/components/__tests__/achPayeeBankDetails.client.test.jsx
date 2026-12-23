/**
 * @vitest-environment jsdom
 *
 * ACH Payees — the account last 4 and the bank name, proved by a REAL CLIENT MOUNT.
 *
 * WHAT THIS FILE IS FOR, AND WHAT IT CANNOT COVER
 * achEnrollmentData.test.js already pins the confirmation SENTENCE as a pure
 * function, and supabase/tests/ach_payee_bank_details/01_rollback_test.sql pins
 * what the database does (52 checks, run on live inside a rolled-back
 * transaction). Neither can show that the screen actually puts that sentence in
 * front of the operator before writing, or that the browser sends what it is
 * supposed to send and nothing more. That is this file.
 *
 * THE ASSERTION THAT MATTERS MOST
 * The propagating save is addressed by WORKER ID ONLY. The browser never names
 * a company, never sends a column value, and never issues an UPDATE of its own
 * — if it did, the "one account per worker" rule and the audit history would
 * live in two places. So the test watches every supabase call and asserts the
 * save is exactly one rpc("save_ach_account_last4", {p_staff_id, p_last4,
 * p_dry_run: false}) with no fourth key, and that `.from(...).update(...)` is
 * never reached.
 *
 * The `@vitest-environment jsdom` docblock gives a DOM to THIS FILE ONLY.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const STAFF = "aaaaaaaa-1111-4111-8111-111111111111";

const state = vi.hoisted(() => ({
  rpc: [],
  from: [],
  updates: [],
  rows: [],
  rpcResult: null,
  rpcError: null,
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: (name, args) => {
      state.rpc.push({ name, args });
      if (state.rpcError) return Promise.resolve({ data: null, error: state.rpcError });
      return Promise.resolve({ data: state.rpcResult, error: null });
    },
    // fetchAchEnrollmentsForStaff: .from(t).select(cols).eq(c, v).order(c)
    from: (table) => {
      state.from.push(table);
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => Promise.resolve({ data: state.rows, error: null }),
        // If the component ever writes the table directly, this records it and
        // the test fails — the whole point is that it must not.
        update: (payload) => { state.updates.push(payload); return chain; },
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
      };
      return chain;
    },
  },
}));

// The company-name lookup. Real one reads llc through the entities layer.
vi.mock("@/lib/paymentsData", () => ({
  getLlcsForMatching: () => Promise.resolve([
    { llc_id: "LLC-0001", name: "Abounding Peace LLC" },
    { llc_id: "LLC-0002", name: "Abundant Peace LLC" },
    { llc_id: "LLC-0003", name: "Agape Senior Care LLC" },
  ]),
}));

import StaffAchPayeeCard from "@/components/payments/StaffAchPayeeCard";

const enrol = (llc, over = {}) => ({
  id: `id-${llc}`,
  staff_id: STAFF,
  llc_id: llc,
  status: "active",
  submitted_on: "2026-01-02",
  approved_on: "2026-01-07",
  bank_name: "Old Bank",
  account_last4: "1111",
  payee_name_at_bank: null,
  ...over,
});

let container;
let root;

/** One macrotask, flushed inside act() so React commits what it unblocks. */
async function tick() {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

/**
 * Mount and WAIT FOR THE CARD TO SETTLE. Two React Query reads have to resolve
 * (the enrollments and the company names) and a fixed number of flushes races
 * them — which is how the first run of this file produced "ACH Payees Loading…"
 * intermittently. So: tick until the loading branch is gone, bounded.
 */
async function mount() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffAchPayeeCard staffId={STAFF} staffName="Mereisi Tubetabua" akaNames={[]} />
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 40 && container.textContent.includes("Loading"); i++) await tick();
  if (container.textContent.includes("Loading")) throw new Error("the card never settled: " + container.textContent);
}

/** One row's input for a field, by the id the component gives it. */
const field = (id) => container.querySelector(`#${id}`);

/** Type into a controlled <input> the way React hears it, inside act(). */
async function type(input, value) {
  if (!input) throw new Error("no such field on screen");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await tick();
}

/** The button whose visible text contains `text`, searched in the whole document
 *  (a Radix dialog portals outside the container). */
function button(text) {
  return [...document.querySelectorAll("button")].find((b) => (b.textContent || "").includes(text));
}

/** The Save button that belongs to a given field — NOT merely the first "Save"
 *  on the card, which is a different company's and is disabled. */
function saveFor(input) {
  if (!input) throw new Error("no such field on screen");
  return input.parentElement.querySelector("button");
}

async function click(el) {
  if (!el) throw new Error("no such button on screen");
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await tick();
  await tick();
}

beforeEach(() => {
  state.rpc.length = 0;
  state.from.length = 0;
  state.updates.length = 0;
  state.rows = [enrol("LLC-0001"), enrol("LLC-0002"), enrol("LLC-0003", { account_last4: null, status: "pending", approved_on: null })];
  state.rpcResult = {
    dry_run: false, staff_id: STAFF, worker: "Mereisi Tubetabua",
    new_last4: "4321", company_count: 3, changed_count: 3, changed: [],
  };
  state.rpcError = null;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

describe("the fields are on every row", () => {
  it("renders an account last 4 and a bank name box per company", async () => {
    await mount();
    for (const llc of ["LLC-0001", "LLC-0002", "LLC-0003"]) {
      expect(field(`ach-last4-${llc}`)).toBeTruthy();
      expect(field(`ach-bank-${llc}`)).toBeTruthy();
    }
  });

  it("seeds each box from that company's own record", async () => {
    await mount();
    expect(field("ach-last4-LLC-0001").value).toBe("1111");
    expect(field("ach-bank-LLC-0001").value).toBe("Old Bank");
    // The record the inference trigger created carries no number yet.
    expect(field("ach-last4-LLC-0003").value).toBe("");
  });

  // Unlike the payee name, these two are NOT gated on status: /ach-setup already
  // captures them on a pending record, before the bank has approved anything.
  it("is editable on a PENDING record too, where the payee name is not", async () => {
    await mount();
    expect(field("ach-last4-LLC-0003").disabled).toBe(false);
    expect(field("ach-bank-LLC-0003").disabled).toBe(false);
    expect(field("payee-LLC-0003")).toBeNull();
    expect(field("payee-LLC-0001")).toBeTruthy();
  });

  it("says on the face of it that the last 4 is shared", async () => {
    await mount();
    expect(container.textContent).toContain("One account per worker");
    expect(container.textContent).toContain("all 3 companies below");
    expect(container.textContent).toContain("Saved at all 3 companies below.");
  });
});

describe("saving a last 4 asks first", () => {
  it("will not save until exactly four digits are typed", async () => {
    await mount();
    const input = field("ach-last4-LLC-0001");
    await type(input, "432");
    expect(container.textContent).toContain("Must be exactly four digits.");
    expect(saveFor(input).disabled).toBe(true);
    // Clicking it anyway opens no dialog and sends nothing.
    await click(saveFor(input));
    expect(button("Change it everywhere")).toBeUndefined();
    expect(state.rpc).toEqual([]);
  });

  it("strips anything that is not a digit as it is typed", async () => {
    await mount();
    const input = field("ach-last4-LLC-0001");
    await type(input, "4a3b2c1d9");
    expect(input.value).toBe("4321");
  });

  it("shows the confirmation naming the old value, the new one and the count — and writes nothing yet", async () => {
    await mount();
    await type(field("ach-last4-LLC-0001"), "4321");
    await click(saveFor(field("ach-last4-LLC-0001")));

    expect(document.body.textContent).toContain(
      "This will change the account ending in 1111 to 4321 at all 3 companies for Mereisi Tubetabua.",
    );
    // The blank third record is called out, because it is being filled in too.
    expect(document.body.textContent).toContain("1 of the 3 records has no account number yet");
    expect(document.body.textContent).toContain("Status, submission and approval dates are not changed");
    expect(state.rpc).toEqual([]);
  });

  it("Cancel writes nothing", async () => {
    await mount();
    await type(field("ach-last4-LLC-0001"), "4321");
    await click(saveFor(field("ach-last4-LLC-0001")));
    await click(button("Cancel"));
    expect(state.rpc).toEqual([]);
    expect(state.updates).toEqual([]);
  });

  it("lists every value on file when the companies disagree", async () => {
    state.rows = [enrol("LLC-0001", { account_last4: "1111" }), enrol("LLC-0002", { account_last4: "2222" })];
    await mount();
    await type(field("ach-last4-LLC-0001"), "4321");
    await click(saveFor(field("ach-last4-LLC-0001")));
    expect(document.body.textContent).toContain(
      "This will change the account ending in 1111 or 2222 to 4321 at all 2 companies for Mereisi Tubetabua.",
    );
    expect(document.body.textContent).toContain("do not currently agree");
  });
});

describe("what the browser actually sends", () => {
  it("confirming sends ONE rpc, addressed by worker id only, with dry_run false", async () => {
    await mount();
    await type(field("ach-last4-LLC-0001"), "4321");
    await click(saveFor(field("ach-last4-LLC-0001")));
    await click(button("Change it everywhere"));

    expect(state.rpc).toHaveLength(1);
    expect(state.rpc[0].name).toBe("save_ach_account_last4");
    // Exactly these three keys. No company, no old value, no row id, no count.
    expect(state.rpc[0].args).toEqual({ p_staff_id: STAFF, p_last4: "4321", p_dry_run: false });
    expect(Object.keys(state.rpc[0].args).sort()).toEqual(["p_dry_run", "p_last4", "p_staff_id"]);
  });

  it("never updates staff_llc_ach_enrollment from the browser", async () => {
    await mount();
    await type(field("ach-last4-LLC-0001"), "4321");
    await click(saveFor(field("ach-last4-LLC-0001")));
    await click(button("Change it everywhere"));
    expect(state.updates).toEqual([]);
  });

  it("saving the last 4 from ANY row proposes the same single change", async () => {
    await mount();
    await type(field("ach-last4-LLC-0003"), "4321");
    await click(saveFor(field("ach-last4-LLC-0003")));
    await click(button("Change it everywhere"));
    expect(state.rpc[0].args).toEqual({ p_staff_id: STAFF, p_last4: "4321", p_dry_run: false });
  });

  it("the bank name is addressed to the WORKER and saved at every company", async () => {
    state.rpcResult = {
      dry_run: false, staff_id: STAFF, worker: "Mereisi Tubetabua",
      new_bank_name: "Chase", company_count: 3, changed_count: 3, changed: [],
    };
    await mount();
    await type(field("ach-bank-LLC-0002"), "Chase");
    // The bank name saves straight away, nothing to confirm.
    await click(saveFor(field("ach-bank-LLC-0002")));

    expect(state.rpc).toHaveLength(1);
    expect(state.rpc[0].name).toBe("save_ach_bank_name");
    expect(state.rpc[0].args).toEqual({ p_staff_id: STAFF, p_bank_name: "Chase", p_dry_run: false });
    expect(state.updates).toEqual([]);
  });

  it("Save stays on when another company's record still differs", async () => {
    state.rows = [enrol("LLC-0001"), enrol("LLC-0002", { bank_name: "Chase" })];
    await mount();
    // LLC-0002 already reads Chase, but LLC-0001 does not, so saving still changes something.
    expect(saveFor(field("ach-bank-LLC-0002")).disabled).toBe(false);
  });
});

describe("a refused save", () => {
  it("shows the database's own message and leaves the field as typed", async () => {
    state.rpcError = {
      message: "Only the App Manager, the Executive Director or the Operations Supervisor can change a worker's bank account details.",
      code: "42501",
    };
    await mount();
    await type(field("ach-last4-LLC-0001"), "4321");
    await click(saveFor(field("ach-last4-LLC-0001")));
    await click(button("Change it everywhere"));

    expect(container.textContent).toContain("Only the App Manager, the Executive Director or the Operations Supervisor");
    expect(field("ach-last4-LLC-0001").value).toBe("4321");
  });
});
