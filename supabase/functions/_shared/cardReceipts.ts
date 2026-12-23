// Receipt requests for card charges that arrive through the daily Plaid sync (plaid-bank).
//
// The same loop the browser runs for CSV imports (src/lib/cardReceiptMatch.js): an outflow with a card's last 4 that
// matches a card holder gets ONE receipt_pending row and an email to each of the card's email contacts, sent through
// crm-send-messages. The rules (which charges skip the email, how the last 4 is read, the email itself) come from
// cardReceiptRules.ts, the one copy both sides import.
//
// OFF until app_config 'plaid_card_receipts_from' holds a date (YYYY-MM-DD). Only charges dated on/after that date are
// considered, so turning it on never emails old charges. Pending (not yet posted) charges are skipped; the posted
// charge is picked up on the sync that posts it. One request per charge is enforced by the unique index
// receipt_pending_one_per_bank_transaction, so a re-run or a second sync never sends a second email.
//
// Never throws: a failure here must not undo or block the bank import.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { RECEIPT_FROM, LLC_EMAIL_DISPLAY_NAME, buildReceiptEmail, isRecurringBill, parseCardLast4 } from "./cardReceiptRules.ts";

export const PLAID_RECEIPTS_SWITCH_KEY = "plaid_card_receipts_from";
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const CHUNK = 200;

export type BankRow = {
  id: string; amount: number | string | null; direction: string | null; description: string | null;
  vendor_name: string | null; card_last_four: string | null; llc_id: string | null; facility_id: string | null;
  transaction_date: string | null; pending?: boolean | null;
};

export type ReceiptRunSummary = {
  enabled: boolean; from: string | null; considered: number; opened: number; emailed: number; email_failed: number;
  already: number; recurring: number; no_card_holder: number; no_contacts: number; errors: number;
};

/** The switch value, or null when off / not a date. */
export function parseSwitch(value: unknown): string | null {
  const v = typeof value === "string" ? value.trim().replace(/^"|"$/g, "") : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

/** What to do with one bank row, before any database lookup. Pure. */
export function classifyRow(row: BankRow, from: string): { skip: string } | { last4: string } {
  if (row.direction !== "debit") return { skip: "not_outflow" };
  if (row.pending) return { skip: "pending" };
  const d = String(row.transaction_date ?? "").slice(0, 10);
  if (!d || d < from) return { skip: "before_start" };
  const last4 = row.card_last_four || parseCardLast4(row.description);
  if (!last4) return { skip: "no_card" };
  if (isRecurringBill(row)) return { skip: "recurring_bill" };
  return { last4 };
}

const empty = (enabled: boolean, from: string | null): ReceiptRunSummary => ({
  enabled, from, considered: 0, opened: 0, emailed: 0, email_failed: 0, already: 0, recurring: 0,
  no_card_holder: 0, no_contacts: 0, errors: 0,
});

/**
 * Open receipt requests for the Plaid rows this sync sent (by Plaid transaction id). Call after a real (not dry-run)
 * plaid_ingest_transactions. Rows are read back by plaid_transaction_id with source = 'plaid'.
 */
export async function openPlaidCardReceipts(
  svc: SupabaseClient,
  plaidIds: string[],
  opts: { origin?: string; send?: (body: Record<string, unknown>) => Promise<{ error: unknown }> } = {},
): Promise<ReceiptRunSummary> {
  let from: string | null = null;
  try {
    const sw = await svc.from("app_config").select("value").eq("key", PLAID_RECEIPTS_SWITCH_KEY).maybeSingle();
    from = parseSwitch((sw.data as { value?: unknown } | null)?.value);
  } catch { from = null; }
  const out = empty(!!from, from);
  if (!from || plaidIds.length === 0) return out;

  const origin = opts.origin ?? "https://sacseniorcarecrm.com";
  const send = opts.send ?? ((body) => svc.functions.invoke("crm-send-messages", { body }));
  const ids = [...new Set(plaidIds.filter(Boolean))];
  const llcNames: Record<string, string> = {};

  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await svc.from("bank_transaction")
      .select("id, amount, direction, description, vendor_name, card_last_four, llc_id, facility_id, transaction_date, pending")
      .eq("source", "plaid").in("plaid_transaction_id", ids.slice(i, i + CHUNK));
    if (error) { out.errors += 1; continue; }
    for (const row of (data ?? []) as BankRow[]) {
      try {
        const c = classifyRow(row, from);
        if ("skip" in c) { if (c.skip === "recurring_bill") out.recurring += 1; continue; }
        out.considered += 1;
        const last4 = c.last4;
        if (!row.card_last_four) await svc.from("bank_transaction").update({ card_last_four: last4 }).eq("id", row.id);

        const ex = await svc.from("receipt_pending").select("id").eq("bank_transaction_id", row.id).limit(1);
        if ((ex.data ?? []).length) { out.already += 1; continue; }

        const cardsQ = await svc.from("card_holder").select("id, llc_id, facility_ids, active").eq("card_last_four", last4);
        const cards = (cardsQ.data ?? []) as { id: string; llc_id: string | null; facility_ids: string[] | null; active: boolean | null }[];
        const act = cards.filter((k) => k.active !== false);
        const pool = act.length ? act : cards;
        if (!pool.length) { out.no_card_holder += 1; continue; }
        const card = (row.llc_id && pool.find((k) => k.llc_id === row.llc_id)) || pool[0];

        const contactsQ = await svc.from("cardholder_contact").select("id, name, email, notification_email, active").eq("cardholder_id", card.id);
        const contacts = ((contactsQ.data ?? []) as { id: string; name: string | null; email: string | null; notification_email: boolean | null; active: boolean | null }[])
          .filter((k) => k.active !== false && k.notification_email && k.email);

        const llc_id = row.llc_id || card.llc_id || null;
        const token = crypto.randomUUID();
        const amount = Math.abs(Number(row.amount) || 0);
        const ins = await svc.from("receipt_pending").insert({
          submission_token: token, status: "pending", bank_transaction_id: row.id, cardholder_id: card.id,
          cardholder_contact_id: contacts[0]?.id ?? null, llc_id,
          facility_id: row.facility_id || (Array.isArray(card.facility_ids) ? card.facility_ids[0] : null) || null,
          amount, vendor_name: row.vendor_name || null, transaction_date: row.transaction_date || null,
          due_date: new Date(Date.now() + ONE_DAY_MS).toISOString(),
        }).select("id").single();
        if (ins.error) {
          if ((ins.error as { code?: string }).code === "23505") out.already += 1; else out.errors += 1;
          continue;
        }
        out.opened += 1;
        if (!contacts.length) { out.no_contacts += 1; continue; }

        if (llc_id && !(llc_id in llcNames)) {
          const l = await svc.from("llc").select("name").eq("llc_id", llc_id).maybeSingle();
          llcNames[llc_id] = (l.data as { name?: string } | null)?.name ?? "";
        }
        const fromName = (llc_id && (LLC_EMAIL_DISPLAY_NAME[llc_id] || llcNames[llc_id])) || RECEIPT_FROM.display_name;
        let sent = 0;
        for (const k of contacts) {
          const mail = buildReceiptEmail({
            contactName: k.name, amount: amount.toFixed(2), merchant: row.vendor_name || row.description || "a recent charge",
            dateStr: row.transaction_date || "—", cardLast4: last4, link: `${origin}/submit-receipt/${token}`, llcName: fromName,
          });
          try {
            const r = await send({
              type: "email", to_email: k.email, from_email: RECEIPT_FROM.public_email, from_display_name: fromName,
              reply_to_email: RECEIPT_FROM.reply_to_email, contact_name: k.name || undefined, ...mail,
            });
            if (r.error) throw r.error;
            sent += 1; out.emailed += 1;
          } catch { out.email_failed += 1; }
        }
        if (sent > 0) {
          await svc.from("receipt_pending").update({ notified_at: new Date().toISOString() }).eq("id", (ins.data as { id: string }).id);
        }
      } catch { out.errors += 1; }
    }
  }
  return out;
}
