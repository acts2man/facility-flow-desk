// Card receipt rules shared by the browser (src/lib/cardReceiptMatch.js, CSV imports) and the daily Plaid sync
// (supabase/functions/_shared/cardReceipts.ts). ONE copy: which charges skip the email, how the card's last 4 is
// read, the email's wording and the friendly company names. Pure: no Deno or browser APIs.

const CARD_RE = /CARD\s+(\d{4})/i;

/** The accounting department mailbox the receipt emails are sent from (twin of DEPARTMENT_EMAIL_CONFIG.accounting). */
export const RECEIPT_FROM = {
  public_email: "accounting@inbox.sacseniorcarecrm.com",
  reply_to_email: "accounting@inbox.sacseniorcarecrm.com",
  display_name: "Accounting Department",
};

// EMAIL DISPLAY NAME ONLY — does NOT change llc.name or any tax/legal data.
// Friendly recipient-facing labels so cardholders aren't confused by the legal
// entity name on receipt-request emails. Keyed by llc_id (the canonical LLC code).
export const LLC_EMAIL_DISPLAY_NAME: Record<string, string> = {
  "LLC-0002": "Abundant Peace", // real name: 1 North American Investment Company LLC
  "LLC-0004": "Golden Legacy", // real name: Diana Garcia ... (Sole Proprietor)
};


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
export function isRecurringBill(txn: { description?: string | null; vendor_name?: string | null } | null | undefined): boolean {
  const text = [txn?.description, txn?.vendor_name].filter(Boolean).join(" ");
  if (!text) return false;
  return RECURRING_BILL_PATTERNS.some((re) => re.test(text));
}

/** Extract the 4-digit card tail from a transaction description, or null. */
export function parseCardLast4(description: string | null | undefined): string | null {
  const m = CARD_RE.exec(description || "");
  return m ? m[1] : null;
}

// Builds the subject + text/HTML bodies for the receipt-request ping. Each
// email is sent in the voice of the card's own LLC (llcName) — the from-name
// and sign-off — so it doesn't read as a generic SSC message.
export function buildReceiptEmail({ contactName, amount, merchant, dateStr, cardLast4, link, llcName }: {
  contactName?: string | null; amount: string; merchant: string; dateStr: string; cardLast4: string; link: string; llcName: string;
}) {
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

