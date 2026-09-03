// ============================================================================
// InvoiceChooser — "Choose which invoices to pay" on /pay/<token>.
//
// The second of the pay page's two modes. Simple mode asks for ONE amount and
// lets `cascade_payment_to_oldest()` place anything above this invoice; this
// mode is for the payer who needs to say exactly where the money goes — a
// conservator settling two specific months, a family member clearing the two
// oldest bills and nothing else.
//
// ── WHAT THIS COMPONENT MAY AND MAY NOT DO ──────────────────────────────────
// It reports a selection upward: { [invoice_id]: amount_cents }. It does not
// charge, does not total anything the server will not re-total, and cannot
// widen what is payable — the list it renders is the account pay-portal
// returned for THIS token, scoped to one resident and one payer alias, and an
// `allocations` request naming anything else is refused server-side without
// even saying whether the id exists.
//
// ── THE OLDEST-FIRST NOTE IS A NOTE, NOT A GATE ─────────────────────────────
// Selecting a newer invoice over an older one gets a quiet line saying which
// invoice is being stepped over. It never blocks and never pre-empts the
// choice. Cherry-picking the newest bill is how a balance ages forever, and a
// payer deserves to know they are doing it — but "I am paying May because May
// is what my client's trust covers" is a real reason, and a checkout page is
// the wrong place to litigate it.
//
// ── ISOLATION ───────────────────────────────────────────────────────────────
// Same rules as the page that mounts it: no UI kit, no CRM imports, no
// Supabase client. Plain elements and Tailwind. See PayPage.jsx.
// ============================================================================

import React from 'react';
import {
  centsToInput,
  inputToCents,
  money,
  selectionTotalCents,
  skippedOlderInvoice,
} from '@/lib/payAccount';

function OverdueBadge({ days }) {
  if (!days || days <= 0) return null;
  const tone = days >= 60 ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800';
  return (
    <span className={`ml-2 inline-block rounded px-1.5 py-0.5 text-[11px] font-medium ${tone}`}>
      {days} day{days === 1 ? '' : 's'} overdue
    </span>
  );
}

/**
 * @param {object}   props
 * @param {Array}    props.invoices    from accountInvoices(quote) — oldest first
 * @param {object}   props.selection   { [invoiceId]: amountCents }
 * @param {Function} props.onChange    receives the next selection
 * @param {string?}  props.error       the message from selectionError()
 * @param {boolean} [props.disabled]
 */
export default function InvoiceChooser({ invoices, selection, onChange, error, disabled }) {
  const totalCents = selectionTotalCents(selection);
  const skipped = skippedOlderInvoice(selection, invoices);

  const toggle = (invoice) => {
    const next = { ...selection };
    if (next[invoice.invoiceId] !== undefined) delete next[invoice.invoiceId];
    // A newly ticked invoice defaults to its FULL balance. Defaulting to zero
    // or to blank would make every tick a two-step action, and the common case
    // by a wide margin is "pay this one off".
    else next[invoice.invoiceId] = invoice.balanceCents;
    onChange(next);
  };

  const setAmount = (invoice, raw) => {
    const next = { ...selection };
    const cents = inputToCents(raw);
    // NaN while they are mid-typing ("1." or an empty field) is kept as 0 so
    // the row stays selected and the running total simply does not count it.
    // selectionError() then names the row rather than the row vanishing.
    next[invoice.invoiceId] = Number.isFinite(cents) ? cents : 0;
    onChange(next);
  };

  return (
    <div className="space-y-3">
      <div className="rounded-lg ring-1 ring-slate-200 divide-y divide-slate-200">
        {invoices.map((invoice) => {
          const selected = selection[invoice.invoiceId] !== undefined;
          return (
            <div key={invoice.invoiceId} className="px-3 py-3">
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={disabled}
                  onChange={() => toggle(invoice)}
                  className="mt-1 h-4 w-4 accent-[#2D6C4D]"
                />
                <span className="flex-1 min-w-0">
                  <span className="flex justify-between gap-3">
                    <span className="font-medium text-slate-900 text-sm break-all">
                      {invoice.number}
                      {invoice.isLinkInvoice ? (
                        <span className="ml-2 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                          this invoice
                        </span>
                      ) : null}
                    </span>
                    <span className="whitespace-nowrap text-sm text-slate-700">
                      {money(invoice.balanceCents)}
                    </span>
                  </span>
                  <span className="block text-xs text-slate-500 mt-0.5">
                    {invoice.period}
                    {invoice.dueDate ? ` · due ${invoice.dueDate}` : ''}
                    <OverdueBadge days={invoice.daysOverdue} />
                  </span>
                </span>
              </label>

              {/* The amount is editable so a payer can send part of one invoice
                  — never more than it owes, which is also what
                  record_portal_payment refuses inside the write. */}
              {selected ? (
                <div className="mt-2 pl-7 flex items-center gap-2">
                  <label htmlFor={`amt-${invoice.invoiceId}`} className="text-xs text-slate-500">
                    Paying
                  </label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500 text-sm">$</span>
                    <input
                      id={`amt-${invoice.invoiceId}`}
                      type="text"
                      inputMode="decimal"
                      disabled={disabled}
                      value={centsToInput(selection[invoice.invoiceId])}
                      onChange={(e) => setAmount(invoice, e.target.value)}
                      className="w-32 rounded-lg border border-slate-300 py-1.5 pl-6 pr-2 text-sm text-slate-900"
                    />
                  </div>
                  {selection[invoice.invoiceId] !== invoice.balanceCents ? (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => setAmount(invoice, centsToInput(invoice.balanceCents))}
                      className="text-xs font-medium text-[#2D6C4D] underline disabled:opacity-60"
                    >
                      Pay it all
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* Quiet, and deliberately not styled as an error. */}
      {skipped ? (
        <p className="text-xs text-slate-500">
          Invoice {skipped.number} ({skipped.period}) is still unpaid.
        </p>
      ) : null}

      <div className="flex justify-between items-baseline rounded-lg bg-slate-50 ring-1 ring-slate-200 px-4 py-3">
        <span className="text-sm text-slate-600">Total selected</span>
        <span className="text-base font-semibold text-slate-900">{money(totalCents)}</span>
      </div>

      {error ? <p className="text-xs text-red-600">{error}</p> : null}
    </div>
  );
}
