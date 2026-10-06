import React, { useState } from "react";
import { AlertTriangle, Landmark, Building2, Loader2, Users } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { fmtDateUS } from "@/lib/paymentDecisions";

// The three facts a payout screen has to say IN PLACE, rendered the same way
// wherever a payout is shown or recorded: the Record payment dialog (both
// modes), the payout preview, the payout run and the Contractor Payment
// Statement. One component each, so the wording cannot drift between screens.
//
// All three are pure presentation — the sentences come from
// src/lib/paymentDecisions.js, which is where the tests are.

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * DEFECT 4 — the paying-company override, explained next to the company.
 * Renders nothing when `text` is null (the worker has no override).
 *
 * `mismatch` is set when the company on the form is NOT the override company:
 * the operator's correct instinct is to "fix" an override that reads as an
 * error, and this is where they would do it.
 */
export function OverrideNote({ text, mismatch = null, compact = false }) {
  if (!text) return null;
  return (
    <div className={`${compact ? "text-[11px]" : "text-xs"} text-sky-900 dark:text-sky-200`}>
      <div className="flex items-start gap-1.5">
        <Building2 className={`${compact ? "h-3 w-3" : "h-3.5 w-3.5"} mt-0.5 shrink-0`} />
        <span>
          <span className="font-medium">Paying-company override.</span> {text}
          {mismatch && (
            <span className="block font-medium text-amber-800 dark:text-amber-300">{mismatch}</span>
          )}
        </span>
      </div>
    </div>
  );
}

/**
 * Deposit into another person's account (staff.payout_deposit_holder_staff_id),
 * said in place, in the same blue as the paying-company override. Renders
 * nothing when `text` is null (the worker is paid into their own account).
 * The sentence comes from depositHolderExplanation().
 */
export function DepositHolderNote({ text, compact = false }) {
  if (!text) return null;
  return (
    <div className={`${compact ? "text-[11px]" : "text-xs"} text-sky-900 dark:text-sky-200`} data-deposit-holder-note>
      <div className="flex items-start gap-1.5">
        <Users className={`${compact ? "h-3 w-3" : "h-3.5 w-3.5"} mt-0.5 shrink-0`} />
        <span>
          <span className="font-medium">Deposit into another person&apos;s account.</span> {text}
        </span>
      </div>
    </div>
  );
}

/** The small row badge for the same fact. Nothing when `info` has no holder. */
export function DepositHolderBadge({ info }) {
  if (!info?.holderId) return null;
  return (
    <span
      className="inline-flex items-center gap-1 rounded border border-sky-300 bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-300"
      title={`Deposited into ${info.holderName}'s account${info.last4 ? ` ending ${info.last4}` : ""}`}
      data-deposit-holder-badge
    >
      <Users className="h-2.5 w-2.5" /> Other person&apos;s account{info.last4 ? ` ··${info.last4}` : ""}
    </span>
  );
}

/**
 * DEFECT 5 — the bank payee, before the ACH is recorded. Three tones:
 *   quiet      the payee is the worker (surname-first and punctuation allowed)
 *   prominent  the payee is a DIFFERENT PERSON, or the stored name does not
 *              read as the worker (a transposition at the bank counts)
 *   warn       no enrolment, or one that is pending / inactive
 *
 * `onRecordName(name)` — when given and the notice says no payee name is
 * recorded (`needsName`), an inline "Record it now" field is offered so the
 * operator, who is looking at the bank's payee list at that moment, can save
 * the name without leaving the dialog. It resolves once the name is written;
 * the caller refreshes the enrolment so the box re-reads as match/different.
 */
export function PayeeNoticeBox({ notice, onRecordName = null }) {
  if (!notice) return null;
  const cls = notice.tone === "prominent"
    ? "border-red-400 bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200"
    : notice.tone === "warn"
      ? "border-amber-400 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
      : "border-border bg-muted/40 text-foreground";
  return (
    <div className={`rounded-md border p-3 text-sm ${cls}`} data-payee-state={notice.state}>
      <div className={`flex items-start gap-1.5 ${notice.tone === "quiet" ? "" : "font-semibold"}`}>
        {notice.tone === "quiet"
          ? <Landmark className="mt-0.5 h-4 w-4 shrink-0" />
          : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
        <span className={notice.tone === "prominent" ? "text-base" : ""}>{notice.title}</span>
      </div>
      {notice.detail && <p className="mt-1 pl-5.5 text-xs">{notice.detail}</p>}
      {notice.needsName && onRecordName && <RecordPayeeNameInline onRecordName={onRecordName} />}
    </div>
  );
}

/**
 * The inline capture. Save is disabled until something is typed — a blank
 * here must never write a blank. The real database error is shown in place
 * when the write fails; the field keeps what was typed so it can be retried.
 */
function RecordPayeeNameInline({ onRecordName }) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const trimmed = name.trim();

  async function save() {
    if (!trimmed || saving) return;
    setSaving(true); setError(null);
    try {
      await onRecordName(trimmed);
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-2 pl-5.5" data-payee-record-inline>
      <label className="text-xs font-medium" htmlFor="payee-name-inline">
        Record it now — payee name as it reads at the bank
      </label>
      <div className="mt-1 flex items-center gap-2">
        <Input
          id="payee-name-inline"
          className="h-8 text-sm"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }}
          placeholder='e.g. "Peti, Ateilaite"'
          disabled={saving}
          autoComplete="off"
        />
        <Button type="button" size="sm" variant="outline" className="h-8 shrink-0" disabled={!trimmed || saving} onClick={save}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save"}
        </Button>
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">
        Copy it exactly, including the order and any misspelling — this is what appears on the statement.
      </p>
      {error && <p className="mt-1 text-xs text-red-700 dark:text-red-300">{error}</p>}
    </div>
  );
}

/**
 * DEFECT 3 — the worker is owed by more than one company for this period.
 * Says how many payments are owed, which companies, which are recorded and
 * which are not. Renders nothing unless there is more than one company.
 */
export function CompaniesForPeriodBox({ summary, workerName, periodStart, periodEnd, compact = false }) {
  if (!summary?.multi) return null;
  const owed = summary.companies.length;
  const recorded = summary.companies.filter((c) => c.recorded.length > 0).length;
  return (
    <div className={`rounded-md border border-sky-300 bg-sky-50 text-sky-950 dark:border-sky-800 dark:bg-sky-950/30 dark:text-sky-100 ${compact ? "p-2 text-[11px]" : "p-3 text-xs"}`}>
      <div className="flex items-center gap-1.5 font-semibold">
        <Building2 className="h-3.5 w-3.5" />
        {workerName || "This worker"} is paid by {owed} companies for {fmtDateUS(periodStart)} – {fmtDateUS(periodEnd)}
        {" "}— {recorded} of {owed} recorded
      </div>
      <ul className="mt-1 space-y-0.5 pl-5">
        {summary.companies.map((c) => (
          <li key={c.llcId} className="list-disc">
            <span className="font-medium">{c.name}</span>
            {c.isCurrent ? " (this payment)" : ""}
            {c.days > 0 ? ` · ${c.days} day${c.days === 1 ? "" : "s"}` : ""}
            {c.recorded.length > 0
              ? c.recorded.map((p) => (
                <span key={p.id}>
                  {" · recorded "}{money(p.net)} on {fmtDateUS(p.payDate)}
                  {p.reference ? ` (${p.reference})` : ""}
                </span>
              ))
              : <span className="font-medium"> · NOT yet recorded{c.owing ? ` — ${money(c.estNet)} still owed` : ""}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
