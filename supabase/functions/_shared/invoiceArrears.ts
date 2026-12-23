// invoiceArrears — the past-due block that every invoice has to carry.
//
// THE PROBLEM THIS SOLVES
// A resident with an old balance was sent an invoice for the current month and
// nothing else. The payer read $600, paid $600, and the $15,200 behind it was
// invisible on the one document they actually look at. The same shape shows up
// for CEPS: income takes roughly 90 days to establish, three months get
// invoiced at once, and the payer needs ONE document that says what is current,
// what is behind, and what is expected now.
//
// ⚠️ THIS IS PRESENTATION, NOT ACCOUNTING.
// The block never adds a line item, never changes `subtotal` / `total` /
// `balance`, and never creates a second receivable for money already owed on
// another invoice. The instalment figure it prints is COLLECTED by
// `cascade_payment_to_oldest()` — a payment that exceeds this invoice is applied
// to the oldest open invoice automatically — not by inventing a charge here.
// The invoice's own totals block is untouched and stays the authority on what
// this invoice is for.
//
// WHY THE ARREARS SET IS DEFINED THE WAY IT IS
// `selectArrearsInvoices` picks exactly the invoices `cascade_payment_to_oldest`
// would credit, in the order it would credit them: same resident, same payer
// alias, same company (llc_id, since 2026-12-16), unpaid, ordered `period_start nulls first, due_date nulls first,
// created_at`. Anything wider would print arrears the cascade cannot collect;
// anything narrower would hide money the payer is about to be chased for.
//
// The payer scope is deliberate. `payment_plan_period_status()` sums a plan's
// receipts and balance by (resident_id, payer_alias_id), so an arrangement is
// already payer-scoped in the database. Showing a Kaiser balance on a Private
// Pay invoice would name money this payer neither owes nor can settle.

export interface ArrearsInvoice {
  id: string;
  number: string | null;
  period_start: string | null;
  period_end: string | null;
  due_date: string | null;
  created_at: string | null;
  balance: number | null;
  status?: string | null;
  is_soft_deleted?: boolean | null;
  voided_at?: string | null;
  llc_id?: string | null;
}

export interface ArrearsPlan {
  kind: string;
  expected_amount: number | null;
  expected_day: number | null;
  expect_full_by_day: number | null;
  installments_per_period: number | null;
  status: string;
}

export interface ArrearsRow {
  label: string;
  /** null where a figure deliberately cannot be named ("whatever they can"). */
  amount: number | null;
  emphasis?: boolean;
}

export interface ArrearsBlock {
  heading: string;
  rows: ArrearsRow[];
  /** The single figure being asked for, or null when none can be named. */
  totalRow: ArrearsRow | null;
  /** One sentence saying what the block means. Always present. */
  note: string;
  /** The invoices behind the past-due figure, oldest first. */
  invoices: Array<{
    number: string;
    period: string;
    balance: number;
  }>;
  pastDueTotal: number;
  currentAmount: number;
}

export const money = (n: number | null | undefined): string =>
  "$" + Number(n ?? 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/** "1st" / "22nd" / "31st", or null when the day is not 1–31. */
export function ordinalDay(day: number | null | undefined): string | null {
  const n = Number(day);
  if (!Number.isInteger(n) || n < 1 || n > 31) return null;
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

/**
 * The cascade's ordering, as a comparator. Nulls sort FIRST on both date keys —
 * an invoice with no period is treated as the oldest, exactly as
 * `order by period_start nulls first, due_date nulls first, created_at` does,
 * so the client never disagrees with which invoice the money lands on.
 */
export function compareCascadeOrder(a: ArrearsInvoice, b: ArrearsInvoice): number {
  const key = (v: string | null | undefined) => (v == null || v === "" ? null : String(v));
  const nullsFirst = (x: string | null, y: string | null) => {
    if (x === y) return 0;
    if (x === null) return -1;
    if (y === null) return 1;
    return x < y ? -1 : 1;
  };
  const byPeriod = nullsFirst(key(a.period_start), key(b.period_start));
  if (byPeriod !== 0) return byPeriod;
  const byDue = nullsFirst(key(a.due_date), key(b.due_date));
  if (byDue !== 0) return byDue;
  const ac = key(a.created_at) ?? "";
  const bc = key(b.created_at) ?? "";
  return ac < bc ? -1 : ac > bc ? 1 : 0;
}

/** An invoice still carrying money, by the same test the cascade applies. */
export function isCollectible(inv: ArrearsInvoice): boolean {
  if (!inv) return false;
  if (inv.is_soft_deleted === true) return false;
  if (inv.voided_at) return false;
  const status = String(inv.status ?? "");
  if (status === "paid" || status === "void" || status === "write_off" || status === "credit_memo") return false;
  return (Number(inv.balance) || 0) > 0;
}

/**
 * Same company as `current`, the cascade's company rule (2026-12-16): an
 * overpayment only reaches invoices of the paid invoice's own company
 * (`llc_id`). A row that was read without `llc_id` (undefined) is not judged.
 */
export function sameCompany(inv: ArrearsInvoice, current: ArrearsInvoice): boolean {
  if (!inv || !current) return false;
  if (inv.llc_id === undefined || current.llc_id === undefined) return true;
  return (inv.llc_id ?? null) === (current.llc_id ?? null);
}

/**
 * The unpaid invoices that sit BEHIND `current`, oldest first.
 *
 * "Behind" is strictly-older in the cascade's own order, not "past its due
 * date": three months invoiced at once for a CEPS resident are all behind the
 * newest one whether or not the middle two have technically aged, and they are
 * exactly what an extra payment would land on.
 */
export function selectArrearsInvoices(
  current: ArrearsInvoice,
  candidates: ArrearsInvoice[],
): ArrearsInvoice[] {
  if (!current) return [];
  return (candidates || [])
    .filter((inv) => inv && inv.id !== current.id && isCollectible(inv) && sameCompany(inv, current))
    .filter((inv) => compareCascadeOrder(inv, current) < 0)
    .sort(compareCascadeOrder);
}

/** "Apr 2026 – Apr 2026" style period label; falls back to the due date. */
function periodLabel(inv: ArrearsInvoice): string {
  const s = inv.period_start ? String(inv.period_start).slice(0, 10) : null;
  const e = inv.period_end ? String(inv.period_end).slice(0, 10) : null;
  if (s && e) return `${s} to ${e}`;
  if (s) return `from ${s}`;
  if (inv.due_date) return `due ${String(inv.due_date).slice(0, 10)}`;
  return "period not recorded";
}

/**
 * Build the block, or null when there is nothing behind this invoice.
 *
 * Four shapes, and the difference between them matters:
 *
 *   pay-down with an instalment  — the one case where a figure larger than the
 *     invoice is asked for. "Total due this month" = this period + the
 *     instalment. The extra is collected by the cascade.
 *   pay-down with no instalment  — "whatever they can". The arrears are printed
 *     and a payment is asked for WITHOUT naming a figure, because naming one
 *     would invent a commitment nobody made.
 *   split-payment / agreed-date  — the arrangement changes WHEN, never HOW
 *     MUCH. The arrears are shown and the account total is the honest figure.
 *   no arrangement at all        — the arrears still show. A payer who cannot
 *     see the arrears will not pay them.
 */
export function buildArrearsBlock(
  current: ArrearsInvoice,
  arrears: ArrearsInvoice[],
  plan: ArrearsPlan | null,
): ArrearsBlock | null {
  if (!current || !arrears || arrears.length === 0) return null;

  const currentAmount = Number(current.balance ?? 0) || 0;
  const pastDueTotal =
    Math.round(arrears.reduce((s, i) => s + (Number(i.balance) || 0), 0) * 100) / 100;

  const rows: ArrearsRow[] = [
    { label: "Current period", amount: currentAmount },
    { label: "Past due balance (see below)", amount: pastDueTotal },
  ];

  const activePlan = plan && plan.status === "active" ? plan : null;
  const instalment =
    activePlan && activePlan.kind === "pay_down" && Number(activePlan.expected_amount) > 0
      ? Number(activePlan.expected_amount)
      : null;

  let totalRow: ArrearsRow | null = null;
  let note: string;

  if (instalment != null) {
    rows.push({ label: "Payment plan instalment due this month", amount: instalment });
    totalRow = {
      label: "Total due this month",
      amount: Math.round((currentAmount + instalment) * 100) / 100,
      emphasis: true,
    };
    note =
      "The invoice total above is unchanged. The instalment is your agreed payment toward the past due balance and is applied to your oldest unpaid invoice.";
  } else if (activePlan && activePlan.kind === "pay_down") {
    note =
      "A payment toward the past due balance is expected this month, in whatever amount you are able to send. The invoice total above is unchanged.";
  } else if (activePlan && activePlan.kind === "agreed_date") {
    const day = ordinalDay(activePlan.expected_day);
    totalRow = {
      label: "Total owed on this account",
      amount: Math.round((currentAmount + pastDueTotal) * 100) / 100,
      emphasis: true,
    };
    note = day
      ? `By arrangement, payment is expected by the ${day} of the month. The amount and the due date on this invoice are unchanged.`
      : "By arrangement, payment is expected later in the month. The amount and the due date on this invoice are unchanged.";
  } else if (activePlan && activePlan.kind === "split_payment") {
    const day = ordinalDay(activePlan.expect_full_by_day);
    const n = Number(activePlan.installments_per_period);
    const parts = Number.isInteger(n) && n > 0 ? `${n} instalments` : "instalments";
    totalRow = {
      label: "Total owed on this account",
      amount: Math.round((currentAmount + pastDueTotal) * 100) / 100,
      emphasis: true,
    };
    note = day
      ? `By arrangement, this month's invoice is paid in ${parts} and cleared in full by the ${day}. The past due balance below is still outstanding.`
      : `By arrangement, this month's invoice is paid in ${parts} and cleared in full within the month. The past due balance below is still outstanding.`;
  } else {
    totalRow = {
      label: "Total owed on this account",
      amount: Math.round((currentAmount + pastDueTotal) * 100) / 100,
      emphasis: true,
    };
    note =
      "This invoice covers the current period only. The past due balance below is still outstanding and is listed invoice by invoice.";
  }

  return {
    heading: "WHAT IS OWED",
    rows,
    totalRow,
    note,
    invoices: arrears.map((inv) => ({
      number: inv.number || "(unnumbered)",
      period: periodLabel(inv),
      balance: Number(inv.balance) || 0,
    })),
    pastDueTotal,
    currentAmount,
  };
}

/**
 * Fetch everything the block needs for one invoice.
 *
 * `supa` is a supabase-js client already holding service-role credentials —
 * this module never creates one, so it stays a pure dependency of whichever
 * function calls it. Any failure returns null: an invoice that renders without
 * the arrears block is a worse invoice, but an invoice that fails to render at
 * all is a delivery that never happens.
 */
export async function loadArrearsBlock(
  // deno-lint-ignore no-explicit-any
  supa: any,
  // deno-lint-ignore no-explicit-any
  invoice: any,
): Promise<ArrearsBlock | null> {
  try {
    if (!invoice?.resident_id || !invoice?.payer_alias_id) return null;

    const { data: candidates } = await supa
      .from("accounting_invoice")
      .select("id, number, period_start, period_end, due_date, created_at, balance, status, is_soft_deleted, voided_at, llc_id")
      .eq("resident_id", invoice.resident_id)
      .eq("payer_alias_id", invoice.payer_alias_id)
      .limit(300);

    const arrears = selectArrearsInvoices(invoice, candidates || []);
    if (arrears.length === 0) return null;

    // The arrangement, through the resident's OPEN case for this payer. One
    // active plan per case is enforced by a unique index, so at most one row
    // comes back; `status = 'active'` is asked for explicitly rather than
    // trusted from the case's own status column.
    let plan: ArrearsPlan | null = null;
    const { data: cases } = await supa
      .from("collection_case")
      .select("id")
      .eq("resident_id", invoice.resident_id)
      .eq("payer_alias_id", invoice.payer_alias_id)
      .neq("status", "closed")
      .limit(10);
    const caseIds = (cases || []).map((c: { id: string }) => c.id);
    if (caseIds.length > 0) {
      const { data: plans } = await supa
        .from("collection_payment_plan")
        .select("kind, expected_amount, expected_day, expect_full_by_day, installments_per_period, status")
        .in("collection_case_id", caseIds)
        .eq("status", "active")
        .limit(1);
      plan = (plans || [])[0] || null;
    }

    return buildArrearsBlock(invoice, arrears, plan);
  } catch (err) {
    console.warn("[invoiceArrears] block skipped: " + String(err));
    return null;
  }
}

/** The block as email HTML. Returns "" when there is no block. */
export function arrearsBlockHtml(block: ArrearsBlock | null): string {
  if (!block) return "";
  const row = (label: string, amount: number | null, bold = false) =>
    `<tr>` +
    `<td style="padding:4px 12px 4px 0;font-family:Arial,sans-serif;font-size:14px;${bold ? "font-weight:bold;" : ""}">${label}</td>` +
    `<td style="padding:4px 0;text-align:right;font-family:Arial,sans-serif;font-size:14px;${bold ? "font-weight:bold;" : ""}">${amount == null ? "&mdash;" : money(amount)}</td>` +
    `</tr>`;

  const lines = block.rows.map((r) => row(r.label, r.amount)).join("");
  const total = block.totalRow
    ? `<tr><td colspan="2" style="border-top:1px solid #999;font-size:0;line-height:0;padding:0;">&nbsp;</td></tr>` +
      row(block.totalRow.label, block.totalRow.amount, true)
    : "";

  const detail = block.invoices
    .map(
      (i) =>
        `<li style="font-family:Arial,sans-serif;font-size:13px;color:#444;">` +
        `Invoice ${i.number} &middot; ${i.period} &middot; <b>${money(i.balance)}</b></li>`,
    )
    .join("");

  return (
    `<div style="margin:18px 0;padding:12px 14px;border:1px solid #ddd;border-radius:6px;">` +
    `<p style="margin:0 0 8px;font-family:Arial,sans-serif;font-size:12px;letter-spacing:.06em;color:#666;">${block.heading}</p>` +
    `<table cellpadding="0" cellspacing="0" style="width:100%;max-width:420px;">${lines}${total}</table>` +
    `<p style="margin:10px 0 6px;font-family:Arial,sans-serif;font-size:13px;color:#444;">${block.note}</p>` +
    `<p style="margin:10px 0 4px;font-family:Arial,sans-serif;font-size:12px;letter-spacing:.06em;color:#666;">PAST DUE INVOICES</p>` +
    `<ul style="margin:0;padding-left:18px;">${detail}</ul>` +
    `</div>`
  );
}
