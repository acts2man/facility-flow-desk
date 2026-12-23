// Pure rules for the plaid-bank edge function. No network, no Deno globals, so vitest can run them.

export type PlaidEnv = "sandbox" | "production";

export const PLAID_HOSTS: Record<PlaidEnv, string> = {
  sandbox: "https://sandbox.plaid.com",
  production: "https://production.plaid.com",
};

export function plaidEnv(v: unknown): PlaidEnv | null {
  return v === "sandbox" || v === "production" ? v : null;
}

/** Errors that mean the account holder has to sign in to the bank again (Reconnect button). */
const LOGIN_ERRORS = new Set([
  "ITEM_LOGIN_REQUIRED", "INVALID_CREDENTIALS", "INVALID_MFA", "ITEM_LOCKED", "USER_SETUP_REQUIRED",
  "PENDING_EXPIRATION", "ACCESS_NOT_GRANTED", "INSUFFICIENT_CREDENTIALS",
]);
export function statusForPlaidError(code: string | null | undefined): "login_required" | "error" {
  return code && LOGIN_ERRORS.has(code) ? "login_required" : "error";
}

/** Plain words for the page. Never echoes Plaid's raw message (it can name the bank login). */
export function plainPlaidError(code: string | null | undefined): string {
  if (!code) return "Plaid did not answer. Try again in a minute.";
  if (statusForPlaidError(code) === "login_required") return "The bank needs you to sign in again. Press Reconnect.";
  if (code === "INVALID_API_KEYS" || code === "INVALID_CLIENT_ID" || code === "INVALID_SECRET")
    return "The Plaid keys saved in the CRM were not accepted. Check them under Plaid keys.";
  if (code === "INSTITUTION_DOWN" || code === "INSTITUTION_NOT_RESPONDING")
    return "The bank's connection to Plaid is down right now. The next daily run will try again.";
  if (code === "PRODUCT_NOT_READY") return "The bank is still preparing the transactions. Try again in a few minutes.";
  return `Plaid refused the request (${code}).`;
}

export interface PlaidTxn {
  transaction_id: string;
  account_id: string;
  amount: number;
  date: string;
  pending?: boolean;
  name?: string | null;
  merchant_name?: string | null;
  original_description?: string | null;
  check_number?: string | null;
}

export interface IngestRow {
  plaid_transaction_id: string;
  bank_account_id: string;
  date: string;
  amount: number;
  pending: boolean;
  description: string;
  merchant_name: string | null;
  check_number: string | null;
}

/** Turn Plaid rows into the shape plaid_ingest_transactions() reads. Rows on an account nobody mapped are left out. */
export function toIngestRows(txns: PlaidTxn[], accountToBank: Record<string, string>): { rows: IngestRow[]; unmapped: number } {
  const rows: IngestRow[] = [];
  let unmapped = 0;
  for (const t of txns) {
    const bank = accountToBank[t.account_id];
    if (!bank) { unmapped++; continue; }
    const description = String(t.original_description || t.name || t.merchant_name || "").trim();
    rows.push({
      plaid_transaction_id: t.transaction_id,
      bank_account_id: bank,
      date: t.date,
      amount: Number(t.amount),
      pending: !!t.pending,
      description,
      merchant_name: t.merchant_name ? String(t.merchant_name) : null,
      check_number: t.check_number ? String(t.check_number) : null,
    });
  }
  return { rows, unmapped };
}

export interface PlaidAccount { account_id: string; mask?: string | null; name?: string | null; official_name?: string | null; type?: string | null }
export interface CrmAccount { id: string; llc_id: string; bank_name: string | null; last_four: string | null; active?: boolean }

/** Suggest which CRM account each Plaid account is: same last four digits, and only when exactly one active CRM account has them. */
export function suggestMapping(plaid: PlaidAccount[], crm: CrmAccount[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const a of plaid) {
    const mask = String(a.mask || "").trim();
    const hits = mask ? crm.filter((c) => c.active !== false && String(c.last_four || "").trim() === mask) : [];
    out[a.account_id] = hits.length === 1 ? hits[0].id : null;
  }
  return out;
}

/** The day after a YYYY-MM-DD date (calendar arithmetic, no time zone). */
export function nextDay(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, day + 1));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/**
 * Check the account mapping a person sent back from the page: every value is a real, active CRM account id or null,
 * no CRM account is used twice, and every key is a Plaid account that this login actually has.
 */
export function validateMapping(
  sent: unknown, plaidIds: string[], crmIds: string[],
): { ok: true; map: Record<string, string> } | { ok: false; error: string } {
  if (!sent || typeof sent !== "object" || Array.isArray(sent)) return { ok: false, error: "No account choices were sent." };
  const plaid = new Set(plaidIds);
  const crm = new Set(crmIds);
  const used = new Set<string>();
  const map: Record<string, string> = {};
  for (const [k, v] of Object.entries(sent as Record<string, unknown>)) {
    if (!plaid.has(k)) return { ok: false, error: "An account choice does not belong to this bank login." };
    if (v === null || v === "" || v === undefined) continue;
    if (typeof v !== "string" || !crm.has(v)) return { ok: false, error: "An account choice is not an active CRM bank account." };
    if (used.has(v)) return { ok: false, error: "Two bank accounts were matched to the same CRM account." };
    used.add(v);
    map[k] = v;
  }
  if (Object.keys(map).length === 0) return { ok: false, error: "Pick at least one account to import." };
  return { ok: true, map };
}

/** Add up ingest results from several pages / logins. */
export function addSummaries(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, number> {
  const keys = ["inserted", "matched_existing", "already_in_crm", "before_start_date", "pending_skipped", "not_mapped", "unreadable", "removed_flagged"];
  const out: Record<string, number> = {};
  for (const k of keys) out[k] = Number(a[k] || 0) + Number(b[k] || 0);
  return out;
}
