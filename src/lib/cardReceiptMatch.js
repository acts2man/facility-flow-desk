/**
 * Card-charge -> receipt-request loop.
 *
 * When a bank transaction is imported whose description carries a "CARD ####"
 * tail, match the last-4 to a CardHolder, open a ReceiptPending request, and
 * email the card's contacts a link to upload the receipt + pick a GL code.
 *
 * Why a re-fetch step: the import RPC (ingest_bank_transactions, wrapped as
 * importBankTransaction) returns only counts ({ inserted, skipped_dupes,
 * import_batch_id }) — NOT the inserted row's id. So callers locate the row by
 * its dedup fingerprint (account + date + amount, disambiguated by external_id
 * or description) before running the matcher.
 *
 * Pings go through crmSendMessage (the one outbound sender), so the server-side
 * TEST_MODE sandbox applies automatically — never add a separate Resend call.
 *
 * Everything here is best-effort: a failure to match or ping must NEVER break
 * the bank import. Call sites await it but it swallows its own errors.
 */

import { base44 } from "@/api/base44Client";
import { DEPARTMENT_EMAIL_CONFIG } from "@/lib/departmentEmailConfig";

const CARD_RE = /CARD\s+(\d{4})/i;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// EMAIL DISPLAY NAME ONLY — does NOT change llc.name or any tax/legal data.
// Friendly recipient-facing labels so cardholders aren't confused by the legal
// entity name on receipt-request emails. Keyed by llc_id (the canonical LLC code).
const LLC_EMAIL_DISPLAY_NAME = {
  "LLC-0002": "Abundant Peace", // real name: 1 North American Investment Company LLC
  "LLC-0004": "Golden Legacy", // real name: Diana Garcia ... (Sole Proprietor)
};

const normalizeDesc = (s) => (s || "").toString().toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Charges that never get a receipt email (owner rule 2026-12-23): rent,
 * utilities, insurance and other recurring bills stay in Expense Coding only.
 * Only store and online purchases (Walmart, Amazon, ...) go to the card holder.
 *
 * Two tests, both read from the bank's own text:
 *  1. The bank marks automatic charges "RECURRING PAYMENT" (PG&E autopay,
 *     subscriptions, memberships).
 *  2. A one-off payment to a utility, landlord or insurer, found by name.
 * To exempt another kind of bill, add a pattern to RECURRING_BILL_PATTERNS.
 */
export const RECURRING_BILL_PATTERNS = [
  /^\s*RECURRING PAYMENT\b/i,
  /\bSMUD\b/i,
  /\bSACRAMENTO MUNICIP/i,
  /\bPG\s*&\s*E\b/i,
  /\bPGE\b|\bPGANDE\b/i,
  /UTILIT|UTIL\b/i,
  /\bWATER\s+(DIST|DISTRICT|CO\b|COMPANY|AGENCY|DEPT|DEPARTMENT|BILL)/i,
  /\bSEWER\b/i,
  /\bREPUBLIC\s+SERVICES\b/i,
  /\bWASTE\s+(MGMT|MANAGEMENT)\b/i,
  /\bGARBAGE\b/i,
  /\bCOMCAST\b|\bXFINITY\b|\bSPECTRUM\b|\bAT\s*&\s*T\b|\bVERIZON\b|\bT-?MOBILE\b/i,
  /\bINSUR(ANCE)?\b|\bINS\s+(CO|PREM|PMT)\b/i,
  /\bGEICO\b|\bSTATE\s+FARM\b|\bALLSTATE\b|\bPROGRESSIVE\b|\bFARMERS\s+INS/i,
  /\bRENT\b|\bLEASE\s+(PMT|PAYMENT)\b|\bPROPERTY\s+(MGMT|MANAGEMENT)\b|\bHOA\b/i,
];

/** True when a charge is a recurring bill that stays in Expense Coding with no receipt email. */
export function isRecurringBill(txn) {
  const text = [txn?.description, txn?.vendor_name].filter(Boolean).join(" ");
  if (!text) return false;
  return RECURRING_BILL_PATTERNS.some((re) => re.test(text));
}

/** Extract the 4-digit card tail from a transaction description, or null. */
export function parseCardLast4(description) {
  const m = CARD_RE.exec(description || "");
  return m ? m[1] : null;
}

/**
 * Locate the row importBankTransaction just inserted.
 *
 * Preferred: by import_batch_id. ingest_bank_transactions mints a fresh batch id
 * on EVERY call and both import screens send one row per call, so the batch id
 * names exactly one row.
 *
 * Fallback (no batch id): the dedup fingerprint (bank_account_id,
 * transaction_date, amount, direction). The server stores amount as abs() with a
 * separate direction, while the screens send a SIGNED amount (outflow negative).
 * Filtering on the signed amount never matched a card charge, which is why no
 * receipt request was opened for a CSV debit from July to December 2026.
 * Returns the row or null.
 */
export function storedAmountAndDirection(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return { amount: null, direction: null };
  return { amount: Math.abs(n), direction: n < 0 ? "debit" : "credit" };
}

export async function findInsertedBankTransaction({ import_batch_id, bank_account_id, transaction_date, amount, external_id, description }) {
  if (import_batch_id) {
    const byBatch = await base44.entities.BankTransaction
      .filter({ import_batch_id }, "-created_date", 2)
      .catch(() => []);
    // One row = the row. None or several: give up rather than fall back to the
    // fingerprint, which could pick an OLDER charge on the same day and amount.
    return byBatch.length === 1 ? byBatch[0] : null;
  }
  if (!bank_account_id || !transaction_date || amount == null) return null;
  const stored = storedAmountAndDirection(amount);
  if (stored.amount == null) return null;
  const rows = await base44.entities.BankTransaction
    .filter({ bank_account_id, transaction_date, amount: stored.amount, direction: stored.direction }, "-created_date", 50)
    .catch(() => []);
  if (!rows.length) return null;
  if (external_id) {
    const byExt = rows.find((r) => r.external_id && r.external_id === external_id);
    if (byExt) return byExt;
  }
  if (description) {
    const target = normalizeDesc(description);
    const byDesc = rows.find((r) => normalizeDesc(r.description) === target);
    if (byDesc) return byDesc;
  }
  return rows[0];
}

// Builds the subject + text/HTML bodies for the receipt-request ping. Each
// email is sent in the voice of the card's own LLC (llcName) — the from-name
// and sign-off — so it doesn't read as a generic SSC message.
function buildEmail({ contactName, amount, merchant, dateStr, cardLast4, link, llcName }) {
  const name = contactName || "there";
  const subject = `Receipt needed: expense code your $${amount} charge at ${merchant}`;
  const text =
    `Hi ${name},\n\n` +
    `We've got a new charge to account for:\n\n` +
    `  • Amount: $${amount}\n` +
    `  • Where: ${merchant}\n` +
    `  • Date: ${dateStr}\n` +
    `  • Card: ending ${cardLast4}\n\n` +
    `This charge needs to be expense coded. Tap the link below, attach the receipt, and pick the home and category it belongs to:\n` +
    `${link}\n\n` +
    `You will need to sign in to the CRM. Please do this within 24 hours. Thank you!\n\n` +
    `— ${llcName}`;
  const body_html =
    `<p>Hi ${name},</p>` +
    `<p>We've got a new charge to account for:</p>` +
    `<ul>` +
    `<li><strong>Amount:</strong> $${amount}</li>` +
    `<li><strong>Where:</strong> ${merchant}</li>` +
    `<li><strong>Date:</strong> ${dateStr}</li>` +
    `<li><strong>Card:</strong> ending ${cardLast4}</li>` +
    `</ul>` +
    `<p>This charge needs to be expense coded. Tap the link below, attach the receipt, and pick the home and category it belongs to:</p>` +
    `<p><a href="${link}">Attach the receipt &amp; expense code this charge</a></p>` +
    `<p>You will need to sign in to the CRM. Please do this within 24 hours. Thank you!</p>` +
    `<p>— ${llcName}</p>`;
  return { subject, text, body_html };
}

/**
 * Given a bank_transaction row, create a ReceiptPending + ping the card's
 * contacts when the charge is an outflow on a known card. Idempotent: skips if
 * a ReceiptPending already exists for the row. Returns a small result object;
 * never throws.
 *
 * This is the SINGLE source of truth for the receipt loop — both live import
 * paths (CSV wizard + manual dialog) and the backfill script call THIS, so the
 * behavior is identical everywhere.
 *
 * Card last-4 resolution: `ingest_bank_transactions` now parses "CARD ####" and
 * persists `card_last_four` on every inserted row, so we READ the column first.
 * Parsing the description is only a safety net for rows that predate that change
 * (or any path that didn't set it). The last-4 write is NOT gated behind a
 * cardholder match: a charge on an unknown card still gets tagged so a later
 * backfill (once the card is registered) can find it.
 */
export async function createReceiptRequestForTransaction(txn) {
  try {
    if (!txn || !txn.id) return { matched: false, reason: "no_txn" };

    // Only charges (outflows) need a receipt; deposits/refunds don't.
    // bank_transaction stores outflows as POSITIVE amounts with direction='debit',
    // so a sign-only test wrongly skips every real card charge. Mirror the
    // backfill candidate filter: direction-aware, with the sign check as fallback.
    const amount = Number(txn.amount);
    const isOutflow = txn.direction === 'debit' || Number(txn.amount) < 0;
    if (!isOutflow) return { matched: false, reason: "not_outflow" };

    // Prefer the server-set value; fall back to parsing the description.
    const last4 = txn.card_last_four || parseCardLast4(txn.description);
    if (!last4) return { matched: false, reason: "no_card" };

    // Rent, utilities, insurance and other recurring bills: no receipt request.
    if (isRecurringBill(txn)) return { matched: false, reason: "recurring_bill", last4 };

    // Persist the parsed last-4 if the row doesn't already carry it. Done BEFORE
    // any cardholder lookup so it lands even when no card holder matches.
    if (!txn.card_last_four) {
      await base44.entities.BankTransaction.update(txn.id, { card_last_four: last4 }).catch(() => {});
    }

    // Idempotency: never open a second request for the same charge.
    const existing = await base44.entities.ReceiptPending
      .filter({ bank_transaction_id: txn.id }, "", 1)
      .catch(() => []);
    if (existing.length) return { matched: false, reason: "already_exists", last4 };

    // Match a card holder by last-4; prefer one in the transaction's LLC.
    const cards = await base44.entities.CardHolder.filter({ card_last_four: last4 }).catch(() => []);
    const active = cards.filter((c) => c.active !== false);
    const pool = active.length ? active : cards;
    if (!pool.length) return { matched: false, reason: "no_card_holder", last4 };
    const card = (txn.llc_id && pool.find((c) => c.llc_id === txn.llc_id)) || pool[0];

    const llc_id = txn.llc_id || card.llc_id || null;
    const facility_id = txn.facility_id || (Array.isArray(card.facility_ids) ? card.facility_ids[0] : null) || null;
    const token =
      (typeof crypto !== "undefined" && crypto.randomUUID && crypto.randomUUID()) ||
      `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    // Email-enabled contacts on the card.
    const contacts = await base44.entities.CardHolderContact.filter({ cardholder_id: card.id }).catch(() => []);
    const emailContacts = contacts.filter((c) => c.active !== false && c.notification_email && c.email);
    const primaryContact = emailContacts[0] || null;

    const record = await base44.entities.ReceiptPending.create({
      submission_token: token,
      status: "pending",
      bank_transaction_id: txn.id,
      cardholder_id: card.id,
      cardholder_contact_id: primaryContact?.id || null,
      llc_id,
      facility_id,
      amount: Math.abs(amount),
      vendor_name: txn.vendor_name || null,
      transaction_date: txn.transaction_date || null,
      due_date: new Date(Date.now() + ONE_DAY_MS).toISOString(),
    });

    // Ping each contact. crmSendMessage carries the TEST_MODE sandbox; a send
    // failure must not undo the request we just created.
    let notified = 0;
    let sendFailed = 0;
    if (emailContacts.length) {
      const origin = typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "https://sacseniorcarecrm.com";
      const link = `${origin}/submit-receipt/${token}`;
      const dept = DEPARTMENT_EMAIL_CONFIG.accounting;
      // Resolve the card's LLC display name (e.g. "Legacy Lane Senior Living LLC").
      // llc_id is the canonical LLC code stored on the card/txn (matches LLC.llc_id);
      // fall back to a uuid-id match. Used as both the from-name and the sign-off.
      let llcName = "";
      if (llc_id) {
        const byCode = await base44.entities.LLC.filter({ llc_id }).catch(() => []);
        const llcRow = byCode[0] || (await base44.entities.LLC.filter({ id: llc_id }).catch(() => []))[0];
        llcName = llcRow?.name || "";
      }
      // Recipient-facing display override (email only). Falls back to the real
      // llc.name when no override exists. Does NOT touch the LLC record.
      const displayName = (llc_id && LLC_EMAIL_DISPLAY_NAME[llc_id]) || llcName;
      const fromDisplayName = displayName || dept.display_name;
      const amountNum = Math.abs(amount).toFixed(2);
      const merchant = txn.vendor_name || txn.description || "a recent charge";
      const dateStr = txn.transaction_date || "—";
      for (const c of emailContacts) {
        const { subject, text, body_html } = buildEmail({
          contactName: c.name,
          amount: amountNum,
          merchant,
          dateStr,
          cardLast4: last4,
          link,
          llcName: fromDisplayName,
        });
        try {
          await base44.functions.invoke("crmSendMessage", {
            type: "email",
            to_email: c.email,
            from_email: dept.public_email,
            from_display_name: fromDisplayName,
            reply_to_email: dept.reply_to_email,
            contact_name: c.name || undefined,
            subject,
            text,
            body_html,
          });
          notified += 1;
        } catch (err) {
          sendFailed += 1;
          console.warn("[cardReceiptMatch] ping failed", err?.message);
        }
      }
    }

    if (notified > 0) {
      await base44.entities.ReceiptPending.update(record.id, { notified_at: new Date().toISOString() }).catch(() => {});
    }

    return { matched: true, receiptId: record.id, cardId: card.id, notified, sendFailed, contacts: emailContacts.length, last4 };
  } catch (err) {
    // Unique index receipt_pending_one_per_bank_transaction: another tab or
    // import opened the request first. Nothing was created or emailed here.
    if (err?.code === "23505") return { matched: false, reason: "already_exists" };
    console.warn("[cardReceiptMatch] maybeCreateReceiptRequest error", err?.message);
    return { matched: false, error: err?.message };
  }
}

/**
 * Convenience for import call sites: locate the freshly-inserted row from the
 * payload that was sent to importBankTransaction, then run the matcher. Never
 * throws — safe to await inside an import loop.
 */
export async function handleImportedTransactionForReceipt(payload) {
  try {
    const txn = await findInsertedBankTransaction(payload);
    if (!txn) return { matched: false, reason: "row_not_found" };
    return await createReceiptRequestForTransaction(txn);
  } catch (err) {
    console.warn("[cardReceiptMatch] handleImportedTransactionForReceipt error", err?.message);
    return { matched: false, error: err?.message };
  }
}

/**
 * Fold one createReceiptRequestForTransaction result into an import run's
 * summary. Pure; used by the Bank Import result screen.
 */
export function tallyReceiptResult(run, res) {
  if (!run || !res) return run;
  if (res.matched) {
    run.requested += 1;
    if (res.notified > 0) run.emailed += 1;
    else if (res.contacts > 0) run.sendFailed = (run.sendFailed || 0) + 1;
    else run.noContact += 1;
  } else if (res.reason === "recurring_bill") {
    run.recurringBills = (run.recurringBills || 0) + 1;
  } else if (res.reason === "no_card_holder" && res.last4) {
    run.unmatchedCards.add(res.last4);
  } else if (res.error || res.reason === "row_not_found") {
    run.failed += 1;
  }
  return run;
}

/** One plain sentence for the import result screen. */
export function describeReceiptRun(run) {
  const parts = [];
  parts.push(`${run.requested} receipt request${run.requested === 1 ? "" : "s"} opened, ${run.emailed} emailed to the card holder`);
  if (run.noContact > 0) parts.push(`${run.noContact} on a card with no email contact (add one on Card Holders)`);
  if (run.sendFailed > 0) parts.push(`${run.sendFailed} email${run.sendFailed === 1 ? "" : "s"} failed to send (the request is still on Receipts Review)`);
  if (run.recurringBills > 0) parts.push(`${run.recurringBills} recurring bill${run.recurringBills === 1 ? "" : "s"} (rent, utilities, insurance, subscriptions) left in Expense Coding with no email`);
  const cards = run.unmatchedCards || [];
  if (cards.length > 0) parts.push(`no card holder set up for card${cards.length === 1 ? "" : "s"} ending ${cards.join(", ")}, so no email was sent`);
  if (run.failed > 0) parts.push(`${run.failed} could not be checked`);
  return parts.join("; ") + ".";
}

/**
 * Send ONE sample receipt email to the given address (the signed-in admin's
 * own email from the Maintenance tab). Writes nothing to the database; the
 * link is a sample and opens no real charge.
 */
export async function sendTestReceiptEmail({ to, name }) {
  if (!to) throw new Error("No email address on your login.");
  const dept = DEPARTMENT_EMAIL_CONFIG.accounting;
  const origin = typeof window !== "undefined" && window.location?.origin
    ? window.location.origin
    : "https://sacseniorcarecrm.com";
  const { subject, text, body_html } = buildEmail({
    contactName: name,
    amount: "12.34",
    merchant: "SAMPLE STORE",
    dateStr: "sample",
    cardLast4: "0000",
    link: `${origin}/receipts-review`,
    llcName: dept.display_name,
  });
  return base44.functions.invoke("crmSendMessage", {
    type: "email",
    to_email: to,
    from_email: dept.public_email,
    from_display_name: dept.display_name,
    reply_to_email: dept.reply_to_email,
    contact_name: name || undefined,
    subject: `[TEST] ${subject}`,
    text: `THIS IS A TEST - no real charge.\n\n${text}`,
    body_html: `<p><strong>THIS IS A TEST - no real charge.</strong></p>${body_html}`,
  });
}

// Only charges IMPORTED on or after this Pacific date. The import-side receipt
// loop never fired for a CSV card debit from July to Dec 22 2026, so without a
// cutoff this button would email card holders about thousands of old charges.
// Owner approved (2026-12-22) emailing the Dec 22 import only. Move this date
// forward, never back, without a fresh owner decision.
export const BACKFILL_IMPORTED_ON_OR_AFTER = "2026-12-22";

export function importedPacificDate(t) {
  const ts = t.created_at || t.created_date;
  if (!ts) return null;
  return new Date(ts).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

