// accountPayment — what ONE payment through the pay portal settles across a
// payer's account, and what the payer may therefore be offered.
//
// THE PROBLEM THIS SOLVES
// A pay link is issued for one invoice, and the portal capped the payment at
// that one invoice's balance. Linda Mendez owed $15,850 across 14 invoices; her
// link offered $650 and refused anything larger. A conservator trying to clear
// arrears — or to pay two specific months for their own books — was stopped by
// the checkout page.
//
// ⚠️ NOTHING HERE MOVES MONEY. Two things write payment rows, and neither is in
// this file:
//
//   SIMPLE MODE — one amount, recorded against the link's invoice. Anything
//     above that invoice is applied by `cascade_payment_to_oldest()`, which runs
//     inside the database on INSERT (trigger trg_payment_clears_collections ->
//     payment_clears_collections_queue, which calls the cascade first "so the
//     balances the queue reads are already correct"). The portal does NOT split
//     the payment. One place decides where money lands.
//
//   CHOSEN MODE — the payer picked invoices and amounts, so there is nothing
//     for the cascade to infer. `record_portal_payment()` writes every row in
//     ONE transaction, refusing a total that does not match the charge, an
//     amount above an invoice's balance, a void invoice, or a selection
//     spanning two payers. Rows after the first carry
//     `cascaded_from_payment_id` pointing at the first, so one bank deposit
//     still reconciles to one figure.
//
// What this module does is derive, validate and describe — never write:
//   1. the ACCOUNT — every invoice a payment from this link could reach, in the
//      order the cascade would reach them, and their total (the portal's cap);
//   2. a SELECTION CHECK — is what the browser chose payable, and does it sum
//      to what we are about to charge;
//   3. an ALLOCATION PREVIEW — what the cascade is about to do with a simple
//      overpayment, so the confirmation can name the invoices it covers.
//
// WHY THE ACCOUNT SET IS DEFINED THE WAY IT IS
// It mirrors `cascade_payment_to_oldest` exactly: same resident, same payer
// alias, same company (llc_id, since 2026-12-16), status not in ('paid','void'), balance > 0, not soft deleted, not
// voided — ordered `period_start nulls first, due_date nulls first,
// created_at`. The order predicate and the collectible test are IMPORTED from
// invoiceArrears rather than restated, because a second copy of that rule is
// how the invoice PDF and the pay page would start disagreeing about where an
// extra dollar goes.
//
// THE PAYER SCOPE IS NOT NEGOTIABLE. Same resident AND same payer alias. A
// Kaiser balance must never appear on a Private Pay link: it is money this
// payer neither owes nor can settle, `record_portal_payment` refuses a
// selection that straddles two payers, and the cascade would not credit it
// either. The UI must never offer what all three would refuse.
//
// NOTE ON "OLDEST": the cascade credits every other open invoice for the
// account in oldest-first order, not only those older than the link's invoice.
// So the account here is deliberately wider than `selectArrearsInvoices`, which
// answers the narrower question of what sits BEHIND one invoice on that
// invoice's own printed arrears block.

import { compareCascadeOrder, isCollectible, sameCompany, type ArrearsInvoice } from "./invoiceArrears.ts";

/** An invoice a payment from this link can reach. Cents, never dollars. */
export interface AccountInvoice {
  id: string;
  number: string;
  /** 'YYYY-MM-DD to YYYY-MM-DD', or the best label the dates allow. */
  periodLabel: string;
  periodStart: string | null;
  dueDate: string | null;
  balanceCents: number;
  /** Whole days past the due date as of the caller's LA today; 0 when not due. */
  daysOverdue: number;
  /** True for the invoice the pay link was issued for. */
  isLinkInvoice: boolean;
}

export interface Account {
  /** Every reachable invoice, cascade order, the link's own included. */
  invoices: AccountInvoice[];
  /** The others, in the order the cascade credits them. */
  targets: AccountInvoice[];
  /** Every invoice's balance summed. The portal's payment cap. */
  totalCents: number;
  /** How many invoices that figure spans, the link's own included. */
  invoiceCount: number;
}

/** One line of "where this payment lands". */
export interface AllocationRow {
  invoiceId: string;
  number: string;
  amountCents: number;
}

/** Numeric dollars -> integer cents, the same conversion pay-portal uses. */
const centsOf = (numeric: unknown): number => Math.round(Number(numeric ?? 0) * 100);

const numberOf = (inv: { number?: string | null }): string =>
  String(inv?.number ?? "").trim() || "(unnumbered)";

/** 'YYYY-MM-DD' only — never parsed through `new Date()`. See CLAUDE.md rule 10. */
const dateOnly = (v: unknown): string | null => {
  const s = String(v ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

function periodLabelOf(inv: ArrearsInvoice): string {
  const s = dateOnly(inv.period_start);
  const e = dateOnly(inv.period_end);
  if (s && e) return `${s} to ${e}`;
  if (s) return `from ${s}`;
  const d = dateOnly(inv.due_date);
  return d ? `due ${d}` : "period not recorded";
}

/**
 * Whole days a 'YYYY-MM-DD' due date is behind a 'YYYY-MM-DD' today.
 *
 * Both are plain calendar dates and are compared as such — `Date.UTC` on the
 * parsed parts, never `new Date(string)`, so no timezone can shift either one.
 * `today` is the caller's LA date; this module never asks what time it is.
 */
export function daysOverdue(dueDate: unknown, today: string): number {
  const due = dateOnly(dueDate);
  const now = dateOnly(today);
  if (!due || !now) return 0;
  const ms = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  return Math.max(0, Math.round((ms(now) - ms(due)) / 86_400_000));
}

/**
 * The account behind one pay link.
 *
 * `current` is the invoice the link was issued for; `candidates` is every
 * invoice already fetched for the same resident and payer alias (the caller
 * runs the query — this module never touches a database). The current invoice
 * may appear in `candidates`; it is matched by id and its LIVE, already
 * validated balance is taken from `currentBalanceCents` rather than re-read, so
 * the cap and the display are built from one figure.
 */
export function buildAccount(
  current: ArrearsInvoice,
  candidates: ArrearsInvoice[],
  currentBalanceCents: number,
  today: string,
): Account {
  const toRow = (inv: ArrearsInvoice, isLink: boolean): AccountInvoice => ({
    id: String(inv.id),
    number: numberOf(inv),
    periodLabel: periodLabelOf(inv),
    periodStart: dateOnly(inv.period_start),
    dueDate: dateOnly(inv.due_date),
    balanceCents: isLink ? currentBalanceCents : centsOf(inv.balance),
    daysOverdue: daysOverdue(inv.due_date, today),
    isLinkInvoice: isLink,
  });

  const otherRows = (candidates || [])
    .filter((inv) => inv && String(inv.id) !== String(current?.id) && isCollectible(inv) && sameCompany(inv, current))
    .sort(compareCascadeOrder)
    .filter((inv) => centsOf(inv.balance) > 0);

  const targets = otherRows.map((inv) => toRow(inv, false));

  // The link's own invoice takes its place in the CASCADE'S order rather than
  // being pinned to the front: a payer choosing invoices reads the list oldest
  // first, and hoisting one row out of that order would be a different list.
  // Sorted over the raw rows so the comparator sees the real created_at, which
  // is the tiebreaker when two invoices share a period and a due date.
  const invoices = [...otherRows, current]
    .sort(compareCascadeOrder)
    .map((inv) => toRow(inv, String(inv.id) === String(current?.id)));

  return {
    invoices,
    targets,
    totalCents: targets.reduce((sum, t) => sum + t.balanceCents, currentBalanceCents),
    invoiceCount: targets.length + 1,
  };
}

// ── The chosen selection ─────────────────────────────────────────────────────

export type SelectionResult =
  | { ok: true; rows: AllocationRow[]; totalCents: number }
  | { ok: false; error: string; message: string };

/**
 * Validate what the browser chose against the account we just read.
 *
 * THIS IS NOT THE ONLY GUARD, AND IT IS NOT THE LAST ONE.
 * `record_portal_payment` re-checks every one of these inside the transaction
 * that writes the rows, against the balances as they are at that instant. This
 * check exists so a payer gets a sentence they can act on instead of a database
 * exception, and so an impossible selection never reaches Stripe at all.
 *
 * A selection can only name invoices from the account set, which is already
 * scoped to one resident and one payer alias — so the "two payers" case the RPC
 * refuses cannot be constructed through this function.
 */
export function resolveSelection(raw: unknown, account: Account): SelectionResult {
  const bad = (message: string, error = "invalid_selection"): SelectionResult =>
    ({ ok: false, error, message });

  if (!Array.isArray(raw) || raw.length === 0) {
    return bad("Choose at least one invoice to pay.", "no_invoices_selected");
  }
  if (raw.length > account.invoices.length) {
    return bad("That selection doesn't match your account. Please reload the page and try again.");
  }

  const byId = new Map(account.invoices.map((inv) => [inv.id, inv]));
  const seen = new Set<string>();
  const rows: AllocationRow[] = [];

  for (const entry of raw) {
    const id = String((entry as any)?.invoice_id ?? "");
    const invoice = byId.get(id);
    // An unknown id is not "an invoice we could not find" — it is the client
    // naming an invoice, which is the one thing no action on this portal lets
    // it do. Refused without saying whether the id exists.
    if (!invoice) return bad("That selection doesn't match your account. Please reload the page and try again.");
    if (seen.has(id)) return bad("That selection lists the same invoice twice. Please reload the page and try again.");
    seen.add(id);

    const cents = Number((entry as any)?.amount_cents);
    if (!Number.isInteger(cents) || cents <= 0) {
      return bad(`Enter an amount for invoice ${invoice.number}.`);
    }
    if (cents > invoice.balanceCents) {
      return bad(
        `Invoice ${invoice.number} only has ${dollars(invoice.balanceCents)} outstanding.`,
        "amount_exceeds_invoice",
      );
    }
    rows.push({ invoiceId: invoice.id, number: invoice.number, amountCents: cents });
  }

  // Back into the cascade's order, so the receipt, the RPC's parent row and the
  // list the payer read all run oldest first.
  const order = new Map(account.invoices.map((inv, i) => [inv.id, i]));
  rows.sort((a, b) => (order.get(a.invoiceId) ?? 0) - (order.get(b.invoiceId) ?? 0));

  return { ok: true, rows, totalCents: rows.reduce((s, r) => s + r.amountCents, 0) };
}

/**
 * The quiet note, not a block.
 *
 * Cherry-picking the newest invoice is how a balance ages forever, so it is
 * worth saying out loud — but a conservator paying one specific month has a
 * legitimate reason, and the portal is not the place to argue with them. Returns
 * the oldest unpaid invoice being skipped, or null.
 */
export function skippedOlderInvoice(
  selectedIds: string[],
  account: Account,
): AccountInvoice | null {
  const chosen = new Set(selectedIds.map(String));
  const firstChosenAt = account.invoices.findIndex((inv) => chosen.has(inv.id));
  if (firstChosenAt <= 0) return null;
  return account.invoices.slice(0, firstChosenAt).find((inv) => !chosen.has(inv.id)) ?? null;
}

// ── The simple-mode preview ──────────────────────────────────────────────────

/**
 * How much of `amountCents` the cascade will push past the link's invoice.
 *
 * THE CASCADE MEASURES AGAINST `total`, NOT `balance`:
 *
 *   excess = sum(all payments on the invoice) - invoice.total
 *
 * which for an invoice carrying no credits or write-offs is exactly
 * `amount - balance`. Where credits HAVE been applied, `balance` sits below
 * `total - amount_paid` and the cascade moves correspondingly less; the
 * difference stays on this invoice as an overpayment credit rather than
 * travelling. Deriving the figure the cascade's own way rather than as
 * `amount - balance` is what keeps the preview honest in that case — a screen
 * promising money to an older invoice the database will not credit is worse
 * than one that stays quiet.
 */
export function cascadableExcessCents(args: {
  amountCents: number;
  invoiceTotalCents: number;
  invoiceAmountPaidCents: number;
}): number {
  const excess = args.invoiceAmountPaidCents + args.amountCents - args.invoiceTotalCents;
  return Math.max(0, Math.min(excess, args.amountCents));
}

/**
 * Where a simple-mode payment lands, invoice by invoice — a DESCRIPTION of what
 * the cascade will do, never a distribution. The link's own invoice comes first
 * because it is the row that is actually written; the rest is what the trigger
 * will add.
 *
 * A remainder left after every target is filled (only reachable if balances
 * moved between the read and the charge) produces NO row: it becomes an
 * overpayment credit on the link's invoice, and inventing an invoice for it
 * would name money to a document that never received it.
 */
export function previewCascade(args: {
  linkInvoiceId: string;
  linkInvoiceNumber: string;
  amountCents: number;
  excessCents: number;
  targets: AccountInvoice[];
}): AllocationRow[] {
  const excess = Math.max(0, Math.min(args.excessCents, args.amountCents));
  const rows: AllocationRow[] = [];

  const onLinkInvoice = args.amountCents - excess;
  if (onLinkInvoice > 0) {
    rows.push({
      invoiceId: args.linkInvoiceId,
      number: String(args.linkInvoiceNumber || "").trim() || "(unnumbered)",
      amountCents: onLinkInvoice,
    });
  }

  let left = excess;
  for (const target of args.targets || []) {
    if (left <= 0) break;
    const take = Math.min(left, target.balanceCents);
    if (take <= 0) continue;
    rows.push({ invoiceId: target.id, number: target.number, amountCents: take });
    left -= take;
  }

  return rows;
}

// ── Carrying an allocation on the PaymentIntent ──────────────────────────────
// The webhook needs the CHOSEN allocation to post it, and a receipt requested
// before an ACH debit settles has no payment rows to read yet. Both get it off
// the intent, which is where this codebase already carries the care/fee split.
//
// Stripe caps a metadata VALUE at 500 characters and allows 50 keys, so the
// allocation is chunked across numbered keys rather than truncated: a
// half-written allocation is not something the webhook may act on.

/** Max entries per metadata value: 36-char uuid + ':' + cents stays under 500. */
const ENTRIES_PER_KEY = 10;
export const ALLOCATION_KEY_PREFIX = "alloc_";
/** metadata.alloc_mode — which of the two write paths this intent is for. */
export const ALLOCATION_MODE_KEY = "alloc_mode";
export type AllocationMode = "chosen" | "cascade";

/** ["<uuid>:<cents>|<uuid>:<cents>", ...] — one string per metadata key. */
export function encodeAllocation(rows: AllocationRow[]): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < (rows || []).length; i += ENTRIES_PER_KEY) {
    chunks.push(
      rows.slice(i, i + ENTRIES_PER_KEY)
        .map((r) => `${r.invoiceId}:${r.amountCents}`)
        .join("|"),
    );
  }
  return chunks;
}

/** Read the chunks back out of a PaymentIntent's metadata object, in order. */
export function decodeAllocation(metadata: Record<string, unknown> | null | undefined): Array<{ invoiceId: string; amountCents: number }> {
  const out: Array<{ invoiceId: string; amountCents: number }> = [];
  for (let i = 0; ; i++) {
    const raw = metadata?.[`${ALLOCATION_KEY_PREFIX}${i}`];
    if (raw === undefined || raw === null || raw === "") break;
    for (const entry of String(raw).split("|")) {
      const at = entry.lastIndexOf(":");
      if (at <= 0) continue;
      const invoiceId = entry.slice(0, at).trim();
      const amountCents = Number(entry.slice(at + 1));
      if (!invoiceId || !Number.isInteger(amountCents) || amountCents <= 0) continue;
      out.push({ invoiceId, amountCents });
    }
  }
  return out;
}

/** The shape `record_portal_payment(p_allocations)` takes: dollars, not cents. */
export function allocationsForRpc(rows: Array<{ invoiceId: string; amountCents: number }>) {
  return rows.map((r) => ({ invoice_id: r.invoiceId, amount: r.amountCents / 100 }));
}

export const dollars = (cents: number): string =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "invoice A ($650.00), invoice B ($850.00)" — one sentence, both surfaces. */
export function allocationSentence(rows: Array<{ number: string; amountCents: number }>): string {
  return (rows || []).map((r) => `${r.number} (${dollars(r.amountCents)})`).join(", ");
}
