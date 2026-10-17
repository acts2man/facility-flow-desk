// Cash-envelope pickup tasks — client flow, tests (a)–(k) and (n).
//
// Runs the REAL posting helper (applyDepositAcrossInvoices) and the REAL task
// module (cashEnvelopePickup.js) against an in-memory stand-in for the data
// layer. createTaskAlert is stubbed and the email module is replaced with a spy
// that must never be called — no alert, email or notification leaves the test.
//
// The posting / edit glue below mirrors the dialogs line for line:
//   post → PostPaymentSplitDialog runManualPost + submitMutation
//   edit → EditPaymentDialog editMutation + pickupAfterEdit
// The database half (unique index atomicity, sibling-close trigger, RLS for a
// non-exec poster) is proven separately in
// supabase/tests/cash_envelope_pickup/ (scripts/verify-cash-envelope-pickup-sql.sh).
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const db = vi.hoisted(() => {
  let seq = 0;
  const state = { tables: {}, fail: {}, alertCalls: [], emailCalls: [] };
  const table = (name) => (state.tables[name] ||= []);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const matches = (row, q) => Object.entries(q || {}).every(([k, v]) => row[k] === v);
  const nextId = (prefix) => `${prefix}-${String(++seq).padStart(4, "0")}`;
  const PICKUP = "cash_envelope_pickup";

  const entity = (name) => ({
    async filter(q) { return clone(table(name).filter((r) => matches(r, q))); },
    async list() { return clone(table(name)); },
    async create(data) {
      if (state.fail.paymentCreateAt && name === "AccountingPayment") {
        state.fail.paymentCreateCount = (state.fail.paymentCreateCount || 0) + 1;
        if (state.fail.paymentCreateCount === state.fail.paymentCreateAt) {
          throw new Error("simulated network failure writing payment row");
        }
      }
      const row = { id: nextId(name), created_at: `2026-10-08T17:00:${String(seq % 60).padStart(2, "0")}Z`, ...clone(data) };
      for (const k of Object.keys(row)) if (row[k] === undefined) delete row[k];
      table(name).push(row);
      return clone(row);
    },
    async bulkCreate(rows) {
      // ONE statement in the real adapter (supabase .insert([...])), so it is
      // all-or-nothing: validate every row first, write only if all pass.
      if (name === "Task") {
        if (state.fail.taskInsert) throw new Error(state.fail.taskInsert);
        const existing = table("Task");
        const seen = new Set();
        for (const r of rows) {
          if (r.task_type !== PICKUP) continue;
          const k = `${r.source_entity_id}|${r.assigned_to}`;
          if (seen.has(k) || existing.some((t) => t.task_type === PICKUP && `${t.source_entity_id}|${t.assigned_to}` === k)) {
            throw { code: "23505", message: 'duplicate key value violates unique constraint "uq_task_cash_envelope_pickup_once"' };
          }
          seen.add(k);
        }
      }
      const out = [];
      for (const r of rows) {
        const row = { id: nextId(name), created_at: "2026-10-08T17:30:00Z", ...clone(r) };
        table(name).push(row);
        out.push(clone(row));
      }
      return out;
    },
    async update(id, patch) {
      const row = table(name).find((r) => r.id === id);
      if (!row) throw new Error(`${name} ${id} not found`);
      Object.assign(row, clone(patch));
      return clone(row);
    },
    async delete(id) {
      state.tables[name] = table(name).filter((r) => r.id !== id);
      return { success: true };
    },
  });
  const base44 = { entities: new Proxy({}, { get: (_, n) => entity(n) }) };
  return { state, table, base44, clone, nextId };
});

vi.mock("@/api/base44Client", () => ({ base44: db.base44, default: db.base44 }));
vi.mock("@/lib/taskAlertEmails", () => ({
  sendTaskAlertEmail: (...a) => { db.state.emailCalls.push(a); },
}));
vi.mock("@/lib/taskAlerts", async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    // Stubbed: records the call, writes nothing, sends nothing.
    createTaskAlert: async (_b, args) => { db.state.alertCalls.push(args); return null; },
  };
});

const { applyDepositAcrossInvoices } = await import("@/lib/applyDepositAcrossInvoices");
const {
  CASHED_BY_OPTIONS, PNI_CASHED_BY_OPTIONS, ENVELOPE_CASH_TAKEN_BY,
  cashCustodyFromChoice, deriveCashedByChoice,
} = await import("@/lib/cashNotDeposited");
const {
  createEnvelopePickupTasks, shouldCreatePickupTasks, writeThenPickup, buildPickupTaskText,
  CASH_ENVELOPE_TASK_TYPE,
} = await import("@/lib/cashEnvelopePickup");

// ── Fixture ──────────────────────────────────────────────────────────────────
const MARK = { id: "u-mark", first_name: "Mark", last_name: "Labella", email: "mark@example.com", is_active: true };
const JAVIER = { id: "u-javier", first_name: "Javier", last_name: "Castro", email: "javier@example.com", is_active: true };
const DESIREE = { id: "u-desiree", first_name: "Desiree", last_name: "Morales", email: "desiree@example.com", is_active: true };
const ESTHER = { id: "u-esther", first_name: "Esther", last_name: "Waqalala", email: "esther@example.com", is_active: true };

function seed() {
  db.state.tables = {
    User: [MARK, JAVIER, DESIREE, ESTHER].map(db.clone),
    Resident: [
      { id: "r-jane", first_name: "Jane", last_name: "Doe" },
      { id: "r-john", first_name: "John", last_name: "Roe" },
    ],
    LLC: [
      { id: "l1", llc_id: "LLC-0001", name: "Sunrise Care LLC" },
      { id: "l2", llc_id: "LLC-0002", name: "Harbor Homes LLC" },
    ],
    PayerAlias: [{ id: "pa-ppf", alias: "Private Pay (Full)" }],
    AccountingInvoice: [
      { id: "inv-1", number: "LLC01-INV-2026-0101", resident_id: "r-jane", llc_id: "LLC-0001", facility_id: "f1", payer_alias_id: "pa-ppf", total: 1600, amount_paid: 0, balance: 1600, credits_applied: 0, write_offs_applied: 0, status: "open" },
      { id: "inv-2", number: "LLC01-INV-2026-0102", resident_id: "r-john", llc_id: "LLC-0001", facility_id: "f1", payer_alias_id: "pa-ppf", total: 1000, amount_paid: 0, balance: 1000, credits_applied: 0, write_offs_applied: 0, status: "open" },
      { id: "inv-3", number: "LLC02-INV-2026-0201", resident_id: "r-john", llc_id: "LLC-0002", facility_id: "f2", payer_alias_id: "pa-ppf", total: 600, amount_paid: 0, balance: 600, credits_applied: 0, write_offs_applied: 0, status: "open" },
    ],
  };
  db.state.fail = {};
  db.state.alertCalls = [];
  db.state.emailCalls = [];
}
beforeEach(seed);

const inv = (id) => db.table("AccountingInvoice").find((i) => i.id === id);
const tasks = () => db.table("Task").filter((t) => t.task_type === CASH_ENVELOPE_TASK_TYPE);

// ── Post glue (PostPaymentSplitDialog) ──────────────────────────────────────
// cashChoice: null (box unchecked) | "mark" | "javier" | "envelope" | "other"
async function post({ actor = DESIREE, lines, cashChoice, otherText = "", ref = "1042" }) {
  const cashNotDeposited = cashChoice != null;
  const { cashTakenBy, cashDisposition } = cashCustodyFromChoice(cashNotDeposited, cashChoice, otherText);
  const runManualPost = async () => {
    const checkGroupId = lines.length > 1 ? `grp-${db.nextId("g")}` : null;
    const byLlc = {};
    for (const l of lines) (byLlc[inv(l.invoiceId).llc_id] ||= []).push(l);
    const paymentIds = [];
    for (const llcLines of Object.values(byLlc)) {
      const { payments } = await applyDepositAcrossInvoices({
        deposit: null,
        lines: llcLines.map((l) => ({ invoice: db.clone(inv(l.invoiceId)), amount: l.amount })),
        method: "cash", reference: ref, paymentDate: "2026-10-08", user: actor, notes: "",
        attachmentUrls: [], reconcileDeposit: false, checkGroupId,
        cashNotDeposited, cashTakenBy, cashDisposition, facilityNameById: { f1: "Sunrise", f2: "Harbor" },
      });
      paymentIds.push(...payments.map((p) => p.id));
    }
    return { checkGroupId, paymentIds };
  };
  return writeThenPickup(runManualPost, async (res) => {
    if (!shouldCreatePickupTasks(null, { cash_not_deposited: cashNotDeposited, cash_taken_by: cashTakenBy })) return;
    await createEnvelopePickupTasks(db.base44, { checkGroupId: res.checkGroupId, paymentId: res.paymentIds[0], actor });
  });
}

// ── Edit glue (EditPaymentDialog) ───────────────────────────────────────────
// cashChoice undefined = leave the stored tag exactly as it reopens.
async function edit(paymentId, { actor = ESTHER, cashChoice, otherText = "", notes, newAmount } = {}) {
  const payment = db.clone(db.table("AccountingPayment").find((p) => p.id === paymentId));
  const reopened = deriveCashedByChoice(payment);
  const choice = cashChoice === undefined ? (payment.cash_not_deposited ? reopened.choice : null) : cashChoice;
  const other = cashChoice === undefined ? reopened.other : otherText;
  const cashNotDeposited = choice != null;
  const { cashTakenBy, cashDisposition } = cashCustodyFromChoice(cashNotDeposited, choice, other);
  const cashFieldsChanged =
    !!cashNotDeposited !== !!payment.cash_not_deposited ||
    (cashNotDeposited && ((cashTakenBy || "") !== (payment.cash_taken_by || "") ||
      (cashDisposition || "") !== (payment.cash_disposition || "")));

  const performEdit = async () => {
    let finalNotes = notes ?? payment.notes ?? "";
    if (cashNotDeposited && !/CASH NOT DEPOSITED/i.test(finalNotes)) {
      const stamp = `CASH NOT DEPOSITED — cashed by ${cashTakenBy || "unknown"} — ${cashDisposition === "owner_draw" ? "owner draw" : "1099"} — Home Sunrise — ${payment.payment_date}`;
      finalNotes = finalNotes ? `${stamp} — ${finalNotes}` : stamp;
    }
    const cashUpdate = {
      cash_not_deposited: cashNotDeposited,
      cash_taken_by: cashNotDeposited ? (cashTakenBy || null) : null,
      cash_disposition: cashNotDeposited ? (cashDisposition || null) : null,
    };
    const writeCash = cashNotDeposited || cashFieldsChanged;
    const nonAmountChanged = (payment.notes || "") !== (finalNotes || "");
    if (nonAmountChanged || cashFieldsChanged) {
      await db.base44.entities.AccountingPayment.update(payment.id, { notes: finalNotes || null, ...(writeCash ? cashUpdate : {}) });
    }
    if (newAmount != null && newAmount !== payment.amount) {
      // edit_payment_amount, as live: void old, insert new WITHOUT
      // check_group_id / cash fields, recompute the invoice from SUM.
      const old = db.table("AccountingPayment").find((p) => p.id === payment.id);
      Object.assign(old, { is_soft_deleted: true, status: "reversed" });
      const fresh = await db.base44.entities.AccountingPayment.create({
        llc_id: old.llc_id, facility_id: old.facility_id, invoice_id: old.invoice_id, resident_id: old.resident_id,
        payer_alias_id: old.payer_alias_id, amount: newAmount, payment_date: old.payment_date, method: old.method,
        reference_number: old.reference_number, status: "completed", notes: `${old.notes || ""} [amount-edited from ${old.amount}]`,
        posted_by_email: old.posted_by_email,
      });
      const i = inv(old.invoice_id);
      const paid = db.table("AccountingPayment").filter((p) => p.invoice_id === i.id && !p.is_soft_deleted).reduce((s, p) => s + p.amount, 0);
      Object.assign(i, { amount_paid: paid, balance: Math.max(0, i.total - paid), status: i.total - paid > 0 ? "open" : "paid" });
      await db.base44.entities.AccountingPayment.update(fresh.id, { ...(writeCash ? cashUpdate : {}) });
      return { amountChanged: true, newPaymentId: fresh.id };
    }
    return { amountChanged: false };
  };
  const pickupAfterEdit = async (res) => {
    if (!shouldCreatePickupTasks(payment, { cash_not_deposited: cashNotDeposited, cash_taken_by: cashTakenBy })) return;
    await createEnvelopePickupTasks(db.base44, {
      checkGroupId: payment.check_group_id || null, paymentId: res?.newPaymentId || payment.id, actor, edited: true,
    });
  };
  return writeThenPickup(performEdit, pickupAfterEdit);
}

// Money columns only — what must never differ.
const MONEY_COLS = ["invoice_id", "resident_id", "llc_id", "facility_id", "payer_alias_id", "amount", "payment_date", "method", "reference_number", "status", "is_soft_deleted"];
const moneyView = (rows) => rows.map((r) => Object.fromEntries(MONEY_COLS.map((k) => [k, r[k] ?? null])));
const invoiceView = () => db.table("AccountingInvoice").map(({ id, amount_paid, balance, status }) => ({ id, amount_paid, balance, status }));
const show = (label, rows) => console.log(`\n── ${label} ──\n${JSON.stringify(rows, null, 1)}`);

// ─────────────────────────────────────────────────────────────────────────────

describe("(a) post as envelope", () => {
  it("creates exactly one task per person, every row listed, alert stubbed, no email", async () => {
    const res = await post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }, { invoiceId: "inv-2", amount: 1000 }, { invoiceId: "inv-3", amount: 600 }] });
    expect(res.pickupWarning).toBeNull();
    const t = tasks();
    expect(t.map((x) => x.assigned_to).sort()).toEqual(["u-javier", "u-mark"]);
    expect(new Set(t.map((x) => x.source_entity_id)).size).toBe(1);
    expect(t[0].source_entity_type).toBe("check_group");
    expect(t.every((x) => x.reviewer_id === x.assigned_to && x.assigned_by === "u-desiree" && x.source === "auto")).toBe(true);
    expect(t[0].description).toContain("Check total: $3,200.00");
    expect(t[0].description).toContain("Payment rows (3):");
    expect(t[0].description).toContain("• Jane Doe — Sunrise Care LLC — $1,600.00");
    expect(t[0].description).toContain("• John Roe — Harbor Homes LLC — $600.00");
    expect(t[0].description).toContain("Payer: Private Pay (Full)");
    expect(t[0].description).toContain("Posted by: Desiree Morales on");
    expect(t[0].description).not.toMatch(/https?:|\/payments|\/residents/);
    expect(db.state.alertCalls.map((a) => a.assignedToUserId).sort()).toEqual(["u-javier", "u-mark"]);
    expect(db.state.emailCalls).toHaveLength(0);
    show("(a) payment rows", moneyView(db.table("AccountingPayment")));
    show("(a) task rows", t.map(({ id, title, assigned_to, assigned_by, reviewer_id, source_entity_type, source_entity_id, status, due_date }) => ({ id, title, assigned_to, assigned_by, reviewer_id, source_entity_type, source_entity_id, status, due_date })));
    show("(a) task text (as rendered)", t[0].description);
  });

  it("post as envelope writes the SAME money and custody rows as an 'Other…' post of the same text", async () => {
    await post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    const envRows = db.table("AccountingPayment").map(({ id, created_at, ...r }) => r);
    const envInv = invoiceView();
    seed();
    await post({ cashChoice: "other", otherText: ENVELOPE_CASH_TAKEN_BY, lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    const otherRows = db.table("AccountingPayment").map(({ id, created_at, ...r }) => r);
    expect(otherRows).toEqual(envRows);
    expect(invoiceView()).toEqual(envInv);
    show("(a) envelope post row (=== Other… post row)", envRows);
  });
});

describe("(b) post normally, then edit to envelope", () => {
  it("creates one task per person, money rows unchanged", async () => {
    await post({ cashChoice: null, lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    expect(tasks()).toHaveLength(0);
    const before = moneyView(db.table("AccountingPayment"));
    const invBefore = invoiceView();
    const pid = db.table("AccountingPayment")[0].id;
    const res = await edit(pid, { cashChoice: "envelope" });
    expect(res.pickupWarning).toBeNull();
    expect(tasks().map((x) => x.assigned_to).sort()).toEqual(["u-javier", "u-mark"]);
    expect(tasks()[0].source_entity_type).toBe("accounting_payment");
    expect(tasks()[0].source_entity_id).toBe(pid);
    expect(tasks()[0].description).toContain("Changed to envelope by Esther Waqalala on");
    expect(tasks()[0].description).toContain("(originally posted by Desiree Morales on");
    expect(moneyView(db.table("AccountingPayment"))).toEqual(before);
    expect(invoiceView()).toEqual(invBefore);
    const row = db.table("AccountingPayment")[0];
    show("(b) before vs after (money cols)", { before, after: moneyView([row]) });
    show("(b) after (custody cols)", { cash_not_deposited: row.cash_not_deposited, cash_taken_by: row.cash_taken_by, cash_disposition: row.cash_disposition, notes: row.notes });
    show("(b) task text (as rendered)", tasks()[0].description);
  });

  it("an edit to envelope writes exactly what an edit to 'Other…' with that text writes", async () => {
    await post({ cashChoice: null, lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    const pid = db.table("AccountingPayment")[0].id;
    await edit(pid, { cashChoice: "envelope" });
    const env = db.table("AccountingPayment").map(({ id, created_at, ...r }) => r);
    seed();
    await post({ cashChoice: null, lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    await edit(db.table("AccountingPayment")[0].id, { cashChoice: "other", otherText: ENVELOPE_CASH_TAKEN_BY });
    const other = db.table("AccountingPayment").map(({ id, created_at, ...r }) => r);
    expect(other).toEqual(env);
  });
});

describe("(c) post as envelope, then edit notes only", () => {
  it("creates no new task", async () => {
    await post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    const pid = db.table("AccountingPayment")[0].id;
    const before = db.clone(db.table("AccountingPayment")[0]);
    await edit(pid, { notes: `${before.notes} — envelope is in the top drawer` });
    expect(tasks()).toHaveLength(2);
    const after = db.table("AccountingPayment")[0];
    expect(after.cash_taken_by).toBe(before.cash_taken_by);
    expect(after.cash_disposition).toBe(before.cash_disposition);
    expect(moneyView([after])).toEqual(moneyView([before]));
  });
});

describe("(d) envelope -> Other -> envelope", () => {
  it("creates no new task (the unique key holds)", async () => {
    await post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    const pid = db.table("AccountingPayment")[0].id;
    await edit(pid, { cashChoice: "other", otherText: "Nina" });
    const r1 = await edit(pid, { cashChoice: "envelope" });
    expect(r1.pickupWarning).toBeNull();
    expect(tasks()).toHaveLength(2);
  });

  it("also when the first tasks were already closed", async () => {
    await post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    for (const t of tasks()) t.status = "approved";
    const pid = db.table("AccountingPayment")[0].id;
    await edit(pid, { cashChoice: "mark" });
    await edit(pid, { cashChoice: "envelope" });
    expect(tasks()).toHaveLength(2);
    expect(tasks().every((t) => t.status === "approved")).toBe(true);
  });
});

describe("(e) Mark / Javier / Other", () => {
  for (const choice of ["mark", "javier", "other"]) {
    it(`post as ${choice} = no task; edit to ${choice} = no task`, async () => {
      await post({ cashChoice: choice, otherText: "Nina", lines: [{ invoiceId: "inv-1", amount: 1600 }] });
      await post({ cashChoice: null, lines: [{ invoiceId: "inv-2", amount: 1000 }] });
      const pid = db.table("AccountingPayment").find((p) => p.invoice_id === "inv-2").id;
      await edit(pid, { cashChoice: choice, otherText: "Nina" });
      expect(tasks()).toHaveLength(0);
      expect(db.state.alertCalls).toHaveLength(0);
    });
  }
});

describe("(f) box unchecked", () => {
  it("creates no task", async () => {
    await post({ cashChoice: null, lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    expect(tasks()).toHaveLength(0);
  });
});

describe("(g) multi-row check", () => {
  it("posted as envelope then edited: no duplicates", async () => {
    await post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }, { invoiceId: "inv-2", amount: 1000 }, { invoiceId: "inv-3", amount: 600 }] });
    const rows = db.table("AccountingPayment");
    await edit(rows[1].id, { notes: "re-saved" });
    await edit(rows[2].id, { cashChoice: "other", otherText: "Nina" });
    await edit(rows[2].id, { cashChoice: "envelope" });
    expect(tasks()).toHaveLength(2);
  });

  it("posted normally, rows edited to envelope one at a time: one task per person, partial tags + In envelope line", async () => {
    await post({ cashChoice: null, lines: [{ invoiceId: "inv-1", amount: 1600 }, { invoiceId: "inv-2", amount: 1000 }, { invoiceId: "inv-3", amount: 600 }] });
    const rows = db.table("AccountingPayment");
    const moneyBefore = moneyView(rows);
    await edit(rows[0].id, { cashChoice: "envelope" });
    expect(tasks()).toHaveLength(2);
    const d = tasks()[0].description;
    expect(d).toContain("In envelope: $1,600.00 of $3,200.00");
    expect(d).toContain("• Jane Doe — Sunrise Care LLC — $1,600.00 (envelope)");
    expect(d).toContain("• John Roe — Sunrise Care LLC — $1,000.00 (not envelope)");
    expect(d).toContain("• John Roe — Harbor Homes LLC — $600.00 (not envelope)");
    await edit(rows[1].id, { cashChoice: "envelope" });
    expect(tasks()).toHaveLength(2);
    expect(moneyView(db.table("AccountingPayment"))).toEqual(moneyBefore);
    show("(g) partly-envelope task text (as rendered)", d);
  });
});

describe("(h) old 'Placed in MJ envelope' row re-saved with the new option", () => {
  it("creates no task", async () => {
    await post({ cashChoice: "other", otherText: "Placed in MJ envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    const pid = db.table("AccountingPayment")[0].id;
    const before = db.clone(db.table("AccountingPayment")[0]);
    expect(deriveCashedByChoice(before)).toEqual({ choice: "other", other: "Placed in MJ envelope" });
    await edit(pid, { cashChoice: "envelope" });
    expect(tasks()).toHaveLength(0);
    expect(moneyView(db.table("AccountingPayment"))).toEqual(moneyView([before]));
  });

  it("a stored row with the new text reopens on the envelope option and saves back unchanged", async () => {
    await post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    const stored = db.clone(db.table("AccountingPayment")[0]);
    const { choice, other } = deriveCashedByChoice(stored);
    expect(choice).toBe("envelope");
    expect(cashCustodyFromChoice(true, choice, other)).toEqual({ cashTakenBy: stored.cash_taken_by, cashDisposition: stored.cash_disposition });
    await edit(stored.id, {});
    const after = db.table("AccountingPayment")[0];
    expect([after.cash_taken_by, after.cash_disposition]).toEqual([ENVELOPE_CASH_TAKEN_BY, "1099"]);
    expect(tasks()).toHaveLength(2);
  });
});

describe("(i) amount-only edit after an envelope post — MEASUREMENT", () => {
  it("counts tasks before and after", async () => {
    await post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    const before = tasks().length;
    const pid = db.table("AccountingPayment")[0].id;
    const res = await edit(pid, { newAmount: 1500 });
    const after = tasks().length;
    show("(i) measurement", { tasksBefore: before, tasksAfter: after, newPaymentId: res.newPaymentId, rows: db.table("AccountingPayment").map(({ id, amount, status, is_soft_deleted, cash_taken_by, check_group_id }) => ({ id, amount, status, is_soft_deleted: !!is_soft_deleted, cash_taken_by, check_group_id: check_group_id ?? null })) });
    expect(before).toBe(2);
    expect(after).toBe(2);
  });
});

describe("(j) task creation fails", () => {
  it("payment still posts; the warning is returned", async () => {
    db.state.fail.taskInsert = "simulated task insert failure";
    const res = await post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    expect(db.table("AccountingPayment")).toHaveLength(1);
    expect(inv("inv-1").balance).toBe(0);
    expect(tasks()).toHaveLength(0);
    expect(res.pickupWarning).toMatch(/payment was saved, but the envelope pickup task could not be created: simulated task insert failure/);
    show("(j) warning text", res.pickupWarning);
  });

  it("a missing assignee profile also only warns — and creates neither task", async () => {
    db.state.tables.User = db.state.tables.User.filter((u) => u.id !== "u-javier");
    const res = await post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }] });
    expect(db.table("AccountingPayment")).toHaveLength(1);
    expect(tasks()).toHaveLength(0);
    expect(res.pickupWarning).toMatch(/No active user profile found for Javier Castro/);
  });
});

describe("(k) payment posting fails partway", () => {
  it("creates no task", async () => {
    db.state.fail.paymentCreateAt = 2;
    await expect(post({ cashChoice: "envelope", lines: [{ invoiceId: "inv-1", amount: 1600 }, { invoiceId: "inv-2", amount: 1000 }] }))
      .rejects.toThrow(/simulated network failure/);
    expect(tasks()).toHaveLength(0);
    expect(db.state.alertCalls).toHaveLength(0);
  });
});

describe("(n) envelope option is absent from the PNI dialog", () => {
  it("the PNI list has no envelope; payment lists do, above Other…", () => {
    expect(PNI_CASHED_BY_OPTIONS.map((o) => o.value)).toEqual(["mark", "javier", "other"]);
    expect(CASHED_BY_OPTIONS.map((o) => o.value)).toEqual(["mark", "javier", "envelope", "other"]);
    expect(CASHED_BY_OPTIONS.find((o) => o.value === "envelope")).toMatchObject({ label: ENVELOPE_CASH_TAKEN_BY, disposition: "1099" });
  });

  it("PniTransactionDialog renders and resolves from the PNI list only", () => {
    const src = fs.readFileSync(path.resolve("src/components/billing/PniTransactionDialog.jsx"), "utf8");
    expect(src).toMatch(/PNI_CASHED_BY_OPTIONS\.map\(/);
    expect(src).not.toMatch(/[^_]CASHED_BY_OPTIONS\.(map|find)\(/);
    // A PNI row that somehow carries the text reopens as "Other…" with that text.
    expect(deriveCashedByChoice({ cash_not_deposited: true, cash_taken_by: ENVELOPE_CASH_TAKEN_BY }, PNI_CASHED_BY_OPTIONS))
      .toEqual({ choice: "other", other: ENVELOPE_CASH_TAKEN_BY });
  });

  it("Post Payment and Edit Payment render the full list", () => {
    for (const f of ["PostPaymentSplitDialog.jsx", "EditPaymentDialog.jsx"]) {
      const src = fs.readFileSync(path.resolve("src/components/billing", f), "utf8");
      expect(src).toMatch(/\{CASHED_BY_OPTIONS\.map\(/);
    }
  });
});

describe("transition rule (pure)", () => {
  const ENV = { cash_not_deposited: true, cash_taken_by: ENVELOPE_CASH_TAKEN_BY };
  it.each([
    ["original post as envelope", null, ENV, true],
    ["not cash -> envelope", { cash_not_deposited: false, cash_taken_by: null }, ENV, true],
    ["Mark -> envelope", { cash_not_deposited: true, cash_taken_by: "Mark LaBella" }, ENV, true],
    ["envelope -> envelope", ENV, ENV, false],
    ["legacy 'Placed in MJ envelope' -> envelope", { cash_not_deposited: true, cash_taken_by: "Placed in MJ envelope" }, ENV, false],
    ["legacy 'In the MJ ENVELOPE' -> envelope", { cash_not_deposited: true, cash_taken_by: "In the MJ ENVELOPE" }, ENV, false],
    ["envelope text but box unchecked", null, { cash_not_deposited: false, cash_taken_by: ENVELOPE_CASH_TAKEN_BY }, false],
    ["-> Mark", null, { cash_not_deposited: true, cash_taken_by: "Mark LaBella" }, false],
  ])("%s", (_l, before, after, want) => {
    expect(shouldCreatePickupTasks(before, after)).toBe(want);
  });

  it("custody for every choice equals the old inline formula", () => {
    for (const o of CASHED_BY_OPTIONS) {
      for (const other of ["", "  Nina  "]) {
        const oldTakenBy = o.value === "other" ? (other.trim() || null) : (o.name || null);
        expect(cashCustodyFromChoice(true, o.value, other)).toEqual({ cashTakenBy: oldTakenBy, cashDisposition: o.disposition });
      }
    }
    expect(cashCustodyFromChoice(false, "envelope", "")).toEqual({ cashTakenBy: null, cashDisposition: null });
  });

  it("text builder: single fully-envelope row has no tags", () => {
    const { description } = buildPickupTaskText({
      rows: [{ id: "p1", amount: 700, resident_id: "r", llc_id: "L", payment_date: "2026-10-08", cash_not_deposited: true, cash_taken_by: ENVELOPE_CASH_TAKEN_BY }],
      residentNameById: { r: "Jane Doe" }, llcNameById: { L: "Sunrise Care LLC" }, payerNames: ["Private Pay (Full)"],
      postedByName: "Desiree Morales", postedOn: "2026-10-08",
    });
    expect(description).not.toMatch(/\(envelope\)|In envelope:/);
  });
});
