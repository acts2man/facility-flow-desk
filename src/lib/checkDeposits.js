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
  flags.push(...photoFlags(item.ai_read, {
    last4: item.receipt_last4, amount: item.receipt_amount, confirmation: item.confirmation_number,
  }));
  return flags;
}

// ── AI read of the receipt photo (migration 20261222093700, edge function read-deposit-receipt) ─────────────────────
// The read is ADVISORY. It prefills the depositor's boxes, and the audit compares it with what was typed. A read with
// low confidence (blurry, cut off, not a receipt) never flags anything. The same comparison is check_deposit_ai_mismatch()
// in SQL, which makes the audit ask for a note; checkDepositAiRead.test.js keeps the two in step.

/** Confirmation numbers compared ignoring case, spaces and punctuation. */
export function sameConfirmation(a, b) {
  const n = (v) => String(v ?? "").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
  return n(a) === n(b);
}

/** True when the read is clear enough to compare (high or medium confidence). */
export function readIsUsable(read) {
  return !!read && (read.confidence === "high" || read.confidence === "medium");
}

/**
 * Where the photo (as read by AI) disagrees with what was typed. typed = { last4, amount, confirmation }.
 * Only values the AI actually read count; a blank typed confirmation is not compared (it is optional).
 */
export function photoFlags(read, typed) {
  if (!readIsUsable(read) || !typed) return [];
  const out = [];
  if (read.last4 && typed.last4 && read.last4 !== typed.last4) {
    out.push({ key: "photo_last4", text: `The photo shows account ...${read.last4}, but ...${typed.last4} was typed.` });
  }
  if (read.amount != null && typed.amount != null && !amountsMatch(read.amount, typed.amount)) {
    out.push({ key: "photo_amount", text: `The photo shows ${money(read.amount)}, but ${money(typed.amount)} was typed.` });
  }
  const hasConf = (v) => String(v ?? "").replace(/[^A-Za-z0-9]/g, "") !== "";
  if (hasConf(read.confirmation) && hasConf(typed.confirmation) && !sameConfirmation(read.confirmation, typed.confirmation)) {
    out.push({
      key: "photo_confirmation",
      text: `The photo shows confirmation ${read.confirmation}, but ${typed.confirmation} was typed.`,
    });
  }
  return out;
}

/** True when a read date may go in the date box: within the 60 days check_deposit_record() accepts. */
export function dateInDepositWindow(date, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) || !/^\d{4}-\d{2}-\d{2}$/.test(String(today || ""))) return false;
  const days = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000;
  return days >= 0 && days <= 60;
}

/** Fill only the boxes that are still empty (never overwrite what she typed). Returns the new values. */
export function prefillFromRead(read, current, today = null) {
  const out = { ...current };
  if (!read || read.confidence === "low") return out;
  if (!String(current.last4 || "").trim() && read.last4) out.last4 = read.last4;
  if (!String(current.amount || "").trim() && read.amount != null) out.amount = Number(read.amount).toFixed(2);
  if (!String(current.confirmation || "").trim() && read.confirmation) out.confirmation = read.confirmation;
  if (read.date && (!current.depositDate || current.depositDateUntouched) && (!today || dateInDepositWindow(read.date, today))) {
    out.depositDate = read.date;
  }
  return out;
}

/** One line for the depositor about what the AI read. */
export function readSummary(read) {
  if (!read) return "";
  if (read.confidence === "low") return "The photo could not be read clearly. Type the values from the receipt.";
  const parts = [];
  if (read.last4) parts.push(`account ...${read.last4}`);
  if (read.amount != null) parts.push(money(read.amount));
  if (read.date) parts.push(read.date);
  if (read.confirmation) parts.push(`confirmation ${read.confirmation}`);
  return parts.length ? `Read from the photo: ${parts.join(", ")}. Check them against the receipt.` : "";
}

/** items + [{deposit_id, ...read}] -> items with ai_read attached (only a read of the item's own saved photo). */
export function attachReads(items, reads) {
  const byId = {};
  for (const r of reads || []) if (r?.deposit_id) byId[r.deposit_id] = r;
  return (items || []).map((it) => {
    const r = byId[it.id];
    return r && r.receipt_path === it.receipt_path ? { ...it, ai_read: r } : it;
  });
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
  // A check can be posted to invoices (payments) and/or straight to a resident's PNI account (pni_rows).
  const rows = [...(item?.payments || []), ...(item?.pni_rows || [])];
  const names = [...new Set(rows.map((p) => p.resident).filter(Boolean))];
  const payers = [...new Set(rows.map((p) => p.payer || p.source).filter(Boolean))];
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

// ── Wrong-account transfers (migration 20261218144100_check_deposit_wrong_account_transfer.sql) ─────────────────────
// Marking a problem on a check that went into another company's account drafts an intercompany transfer and gives the
// person who sends bank transfers (the 'operations' holder) a task. check_deposit_transfers() lists those transfers.

export const TRANSFER_STATUS_TEXT = {
  pending: "waiting to be sent",
  in_transit: "in transit",
  confirmed: "confirmed",
  canceled: "canceled",
};

/** deposit id -> its transfer. A live one (not canceled) wins over a canceled one; else the newest. */
export function transferByDeposit(list) {
  const out = {};
  for (const t of list || []) {
    if (!t?.deposit_id) continue;
    const cur = out[t.deposit_id];
    if (!cur) { out[t.deposit_id] = t; continue; }
    const curLive = cur.status !== "canceled";
    const tLive = t.status !== "canceled";
    if (tLive && !curLive) out[t.deposit_id] = t;
    else if (tLive === curLive && String(t.created_at || "") > String(cur.created_at || "")) out[t.deposit_id] = t;
  }
  return out;
}

/** True while a transfer still has to happen (the check resolves by itself when it is confirmed). */
export function transferIsOpen(t) {
  return !!t && (t.status === "pending" || t.status === "in_transit");
}

/** One plain sentence about the transfer for a check card. */
export function transferLine(t) {
  if (!t) return "";
  const from = `${t.from_name || t.from_llc_id || "?"}${t.from_last4 ? ` ...${t.from_last4}` : ""}`;
  const to = `${t.to_name || t.to_llc_id || "?"}${t.to_last4 ? ` ...${t.to_last4}` : ""}`;
  let line = `Transfer ${money(t.amount)} from ${from} to ${to}: ${TRANSFER_STATUS_TEXT[t.status] || t.status}`;
  if (t.status === "in_transit" && t.expected_by) line += ` (expected ${t.expected_by})`;
  return `${line}.`;
}

const NOT_DRAFTED_TEXT = {
  unknown_account: "the account on the receipt is not one of our companies' accounts",
  ambiguous_account: "more than one of our accounts ends in those 4 digits",
  several_companies: "the check paid more than one company",
  right_account: "it went into the right account",
  no_receipt: "the receipt has no account or amount",
};

/** Toast for "Mark a problem": what the CRM did about a transfer. */
export function problemOutcome(res) {
  const t = (res?.transfers || [])[0];
  if (t?.drafted) {
    return {
      title: "Marked as a problem. Transfer drafted.",
      description: "It is on Intercompany Transfers, and the person who sends bank transfers has a task to send it. "
        + "This check resolves by itself when the transfer is confirmed.",
    };
  }
  if (t?.reason === "already_drafted") {
    return { title: "Marked as a problem", description: "A transfer for this check is already on Intercompany Transfers." };
  }
  const why = NOT_DRAFTED_TEXT[t?.reason];
  return {
    title: "Marked as a problem",
    description: why ? `No transfer was drafted because ${why}. Fix it by hand, then Resolve.` : undefined,
  };
}
