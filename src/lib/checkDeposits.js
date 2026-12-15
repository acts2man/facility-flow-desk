// Check Deposits (/check-deposits) — pure helpers. No React, no Supabase, so the rules are unit-testable.
//
// Flow (migration 20261215163300_check_deposit_queue.sql):
//   to_deposit  a check was posted; the depositor (office manager) mobile-deposits it and saves the bank's receipt
//   to_audit    the receipt is saved; someone else compares it with the check and approves it or marks a problem
//   problem     the audit found something wrong; open until resolved with a note or a new receipt is recorded
//   approved    done
//   removed     taken out of the queue with a reason (voided before deposit, deposited another way)
//
// The database decides every rule that matters (who may act, the match, self-audit). These helpers only shape the
// answer of check_deposit_list() for the screen and re-state the match so the screen can warn before saving.

export const CHECK_DEPOSIT_RECEIPT_BUCKET = "check-deposit-receipts";

export const TABS = [
  { key: "to_deposit", label: "To deposit" },
  { key: "to_audit", label: "To audit" },
  { key: "problem", label: "Problems" },
  { key: "done", label: "Done" },
];

export const STATUS_LABEL = {
  to_deposit: "Waiting for deposit",
  to_audit: "Waiting for audit",
  problem: "Problem",
  approved: "Approved",
  removed: "Taken out of queue",
};

const CENT = 0.005;

export function money(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "$0.00";
  return v.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** Digits only, last 4 (what the bank shows as "...3746"). */
export function cleanLast4(value) {
  const digits = String(value ?? "").replace(/[^0-9]/g, "");
  return digits.length >= 4 ? digits.slice(-4) : digits;
}

/** Parse "$1,457.10" / "1457.1" into a number, or null. */
export function parseAmount(value) {
  const s = String(value ?? "").replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

export function amountsMatch(a, b) {
  return Math.abs((Number(a) || 0) - (Number(b) || 0)) < CENT;
}

/**
 * Problems the CRM can see by itself for one item, checked against the LIVE check (a payment edited after the deposit
 * still counts). Returns a list of { key, text } — empty when everything matches.
 */
export function depositFlags(item) {
  if (!item || !item.receipt_last4) return [];
  const flags = [];
  const expected = Array.isArray(item.expected_last4) ? item.expected_last4 : [];
  if (expected.length === 0) {
    flags.push({ key: "no_account", text: "This company has no bank account on file to compare with." });
  } else if (!expected.includes(item.receipt_last4)) {
    flags.push({
      key: "wrong_account",
      text: `Wrong account: deposited to ...${item.receipt_last4}, should be ...${expected.join(" or ...")}.`,
    });
  }
  if (!amountsMatch(item.receipt_amount, item.expected_amount)) {
    flags.push({
      key: "amount",
      text: `Amount differs: receipt ${money(item.receipt_amount)}, check ${money(item.expected_amount)}.`,
    });
  }
  if ((item.llcs || []).length > 1) {
    flags.push({ key: "multi_company", text: "This check pays more than one company. Check the account by eye." });
  }
  if (item.duplicate_confirmation) {
    flags.push({ key: "duplicate", text: "The same confirmation number is on another deposit." });
  }
  return flags;
}

/** Which tab an item belongs on. */
export function tabFor(item) {
  if (!item) return null;
  if (item.status === "approved" || item.status === "removed") return "done";
  return item.status;
}

export function countsByTab(items) {
  const out = { to_deposit: 0, to_audit: 0, problem: 0, done: 0 };
  for (const it of items || []) {
    const t = tabFor(it);
    if (t in out) out[t] += 1;
  }
  return out;
}

/** Items for one tab; the audit tab puts flagged ones first. */
export function itemsForTab(items, tab) {
  const list = (items || []).filter((it) => tabFor(it) === tab);
  if (tab === "to_audit") {
    return list.sort((a, b) => (depositFlags(b).length > 0) - (depositFlags(a).length > 0));
  }
  if (tab === "to_deposit") {
    return list.sort((a, b) => String(a.posted_at).localeCompare(String(b.posted_at)));
  }
  return list;
}

/** Ids on the audit tab that match and were not recorded by me: the ones "Approve all matched" may send. */
export function approvableMatchedIds(items, me) {
  return itemsForTab(items, "to_audit")
    .filter((it) => depositFlags(it).length === 0 && it.deposited_by !== me)
    .map((it) => it.id);
}

/** One line naming the residents (and payer) on the check. */
export function checkWho(item) {
  const names = [...new Set((item?.payments || []).map((p) => p.resident).filter(Boolean))];
  const payers = [...new Set((item?.payments || []).map((p) => p.payer).filter(Boolean))];
  const who = names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2} more` : names.join(", ");
  return [who, payers.join(", ")].filter(Boolean).join(" · ");
}

/** "Legacy Senior Care LLC" (or both names when a check spans two companies). */
export function companyNames(item) {
  return (item?.llcs || []).map((l) => l.name || l.llc_id).join(" + ") || "Company not set";
}

/** "Wells Fargo ...3746". */
export function accountLabel(acct) {
  if (!acct) return "";
  return [acct.bank_name, acct.last4 ? `...${acct.last4}` : null].filter(Boolean).join(" ");
}

/** Plain sentence for a database refusal. */
export function explainDepositError(err) {
  const msg = String(err?.message || err || "");
  if (err?.code === "42501" && !/someone else|receipt/i.test(msg)) {
    return "Your login can't do this. Check Deposits is for accounting, the office manager and executives.";
  }
  return msg || "Something went wrong. Try again.";
}

/** Storage path for a new receipt photo: <deposit id>/<uuid>.jpg (the bucket policy and the RPC both check it). */
export function receiptPath(depositId, uuid, ext = "jpg") {
  return `${depositId}/${uuid}.${ext}`;
}
