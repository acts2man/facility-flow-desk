import { NO_BROWSER_HEADER_CSS } from "@/lib/printChrome";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { Download, Printer, AlertTriangle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { listAll, filterAll } from "@/lib/paginatedFetch";
import { readReviewState, writeReviewState, rememberReviewResident, takeReviewResident } from "@/lib/collectionsReviewState";
import { todayLA } from "@/lib/dateLA";
import { formatCurrency, safeFormat, exportToCSV } from "@/lib/financeUtils";
import { buildScopedLLCCodes } from "@/lib/reportScope";
import { isPromise } from "@/lib/ptpStatus";
import {
  REVIEW_BUCKETS, LONG_NOTE_CHARS, buildCollectionsReview, collectionsReviewCsvRows, promiseLabel,
  planLabel, promiseLine, lastEffortLabel, followUpLabel, PROMISE_EVIDENCE_DAYS, EFFORT_PAYMENT_MATCH_DAYS,
  recoveredSummary, noEffortLabel, groupAccountsByResident, payerWorkStatus, otherOpenPayers,
  promiseHead, promiseStatusText, TAG_LABELS, MEETING_NOTE_PREFIX, isMeetingNote, RECENT_PAYMENTS_DAYS,
} from "@/lib/collectionsReview";

import { usePersonLabel } from "@/hooks/usePersonLabel";
/**
 * Collections Review — the meeting report for walking each past-due account
 * with the accountant. Read-only except for one thing: the meeting-notes box
 * on each resident card saves a Billing - Collections note on the resident.
 * All logic is in lib/collectionsReview.
 *
 * The filters (LLC, home, bucket, Not worked only) and "Include MasterCare"
 * are kept in sessionStorage for this browser tab, and the resident you
 * opened is remembered, so Back from a resident page returns to the same
 * report, the same filters and that resident's card. A new tab opens fresh
 * (MasterCare OFF). Screen, Print/PDF and CSV render the same model.
 */

const rememberResident = rememberReviewResident;

const TAG_STYLE = {
  ceps: "bg-orange-500 text-white border-orange-600",
  conservator: "bg-pink-500 text-white border-pink-600",
  trustee: "bg-violet-600 text-white border-violet-700",
  record_only: "bg-slate-600 text-white border-slate-700",
};
const PLAN_STYLE = {
  met: "bg-emerald-50 text-emerald-800 border-emerald-300",
  missed: "bg-red-50 text-red-800 border-red-300",
  waiting: "bg-gray-50 text-gray-700 border-gray-300",
  not_started: "bg-gray-50 text-gray-700 border-gray-300",
};

const BUCKET_STYLE = {
  "1-30":   "bg-yellow-50 text-yellow-800 border-yellow-200",
  "31-90":  "bg-orange-50 text-orange-800 border-orange-200",
  "91-180": "bg-red-50 text-red-700 border-red-200",
  "181+":   "bg-red-100 text-red-900 border-red-300",
};

const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const EMPTY = [];
const money = (n) => formatCurrency(Number(n) || 0);

function NoteText({ text }) {
  const [open, setOpen] = useState(false);
  if (!text) return <span className="text-muted-foreground">—</span>;
  const long = text.length > LONG_NOTE_CHARS;
  return (
    <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] min-w-0">
      {long && !open ? `${text.slice(0, LONG_NOTE_CHARS)}…` : text}
      {long && (
        <button type="button" className="ml-1 text-primary text-xs underline" onClick={() => setOpen(o => !o)}>
          {open ? "Show less" : `Show full note (${text.length} chars)`}
        </button>
      )}
    </div>
  );
}

function NoMatchTag({ e }) {
  if (!e.noMatchingPayment) return null;
  return (
    <span
      className="inline-block mt-0.5 rounded border border-orange-300 bg-orange-50 px-1 text-[10px] font-medium text-orange-800"
      title={`No payment for this resident within ${EFFORT_PAYMENT_MATCH_DAYS} days matches the collected amount (one payment, one day's payments added together, or with that day's P&I deposit)`}
    >
      No matching payment found
    </span>
  );
}

function EffortExtras({ e, payerOf }) {
  return (
    <>
      {payerOf && e.paidToOtherPayerId && (
        <span className="block text-[10px] font-medium text-orange-800">Payment went to a {payerOf(e.paidToOtherPayerId)} invoice, not this payer</span>
      )}
      {e.paymentMatch?.kind === "with_pni" && (
        <span className="block text-[10px] text-muted-foreground">Matches {safeFormat(e.paymentMatch.date)}: payments plus {money(e.paymentMatch.pniTotal)} P&amp;I deposit</span>
      )}
      {e.paymentMatch?.kind === "same_day_total" && (
        <span className="block text-[10px] text-muted-foreground">Matches the {safeFormat(e.paymentMatch.date)} payments added together</span>
      )}
      {payerOf && e.otherPayerId && <span className="block text-[10px] text-muted-foreground">(logged under {payerOf(e.otherPayerId)})</span>}
      {e.payerUnknown && <span className="block text-[10px] text-muted-foreground">(case has no payer — shown on every account of this resident)</span>}
    </>
  );
}

const amountText = (v) => (v != null ? money(v) : "—");

/**
 * Efforts render as stacked cards below the `sm` breakpoint (phones) and as a
 * table from `sm` up. Notes always wrap in full in both; only notes over
 * LONG_NOTE_CHARS get the "Show full note" expander.
 */
function EffortTable({ efforts, payerOf = null, acc = null }) {
  const who = usePersonLabel();
  if (efforts.length === 0) {
    if (acc?.firstContactDue) {
      return <p className="text-xs text-muted-foreground px-1 py-2">{noEffortLabel(acc)}</p>;
    }
    return <p className="text-xs font-bold text-red-700 px-1 py-2">NO EFFORT LOGGED</p>;
  }
  return (
    <>
      <ul className="sm:hidden space-y-2" data-testid="effort-cards">
        {efforts.map(e => (
          <li key={e.id} className="rounded border bg-background p-2 text-xs min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="font-semibold">{safeFormat(e.contact_date)}</span>
              <span>{e.contact_method || "—"}</span>
              <span className="text-muted-foreground">·</span>
              <span>{e.outcome || "—"}</span>
            </div>
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
              <dt className="text-muted-foreground">By</dt><dd className="min-w-0 break-words">{who(e.performed_by) || "—"}</dd>
              <dt className="text-muted-foreground">Collected</dt><dd className="font-mono">{amountText(e.amount_collected)}</dd>
              <dt className="text-muted-foreground">Promised</dt><dd className="font-mono">{amountText(e.promised_amount)}</dd>
              <dt className="text-muted-foreground">Follow-up</dt><dd>{safeFormat(e.follow_up_date)}</dd>
            </dl>
            <NoMatchTag e={e} />
            <div className="mt-1 border-t pt-1">
              <NoteText text={e.notes} />
              <EffortExtras e={e} payerOf={payerOf} />
            </div>
          </li>
        ))}
      </ul>
      <table className="hidden sm:table w-full table-fixed text-xs">
        <colgroup>
          <col className="w-[88px]" /><col className="w-[64px]" /><col className="w-[84px]" /><col className="w-[96px]" />
          <col className="w-[84px]" /><col className="w-[76px]" /><col className="w-[88px]" /><col />
        </colgroup>
        <thead>
          <tr className="text-left text-muted-foreground border-b">
            <th className="py-1 pr-2 font-medium">Date</th>
            <th className="py-1 pr-2 font-medium">Method</th>
            <th className="py-1 pr-2 font-medium">Outcome</th>
            <th className="py-1 pr-2 font-medium">By</th>
            <th className="py-1 pr-2 font-medium text-right">Collected</th>
            <th className="py-1 pr-2 font-medium text-right">Promised</th>
            <th className="py-1 pr-2 font-medium">Follow-up</th>
            <th className="py-1 font-medium">Notes</th>
          </tr>
        </thead>
        <tbody>
          {efforts.map(e => (
            <tr key={e.id} className="border-b last:border-0 align-top">
              <td className="py-1 pr-2">{safeFormat(e.contact_date)}</td>
              <td className="py-1 pr-2 break-words">{e.contact_method || "—"}</td>
              <td className="py-1 pr-2 break-words">{e.outcome || "—"}</td>
              <td className="py-1 pr-2 break-words">{who(e.performed_by) || "—"}</td>
              <td className="py-1 pr-2 text-right font-mono">{amountText(e.amount_collected)}<NoMatchTag e={e} /></td>
              <td className="py-1 pr-2 text-right font-mono">{amountText(e.promised_amount)}</td>
              <td className="py-1 pr-2">{safeFormat(e.follow_up_date)}</td>
              <td className="py-1 min-w-0">
                <NoteText text={e.notes} />
                <EffortExtras e={e} payerOf={payerOf} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function PromiseBox({ pr, payerOf }) {
  return (
    <div className="rounded border p-1.5 break-words [overflow-wrap:anywhere]">
      <span className="font-medium">{promiseHead({ ...pr, promise_date: pr.promise_date ? safeFormat(pr.promise_date) : null })}</span>
      {" — "}<span className="font-medium">{promiseStatusText(pr)}</span>
      {pr.onOtherPayerCaseId && payerOf && (
        <span className="block text-[10px] text-orange-800">Saved on the {payerOf(pr.onOtherPayerCaseId)} case; shown here because the promise is for this payer.</span>
      )}
      <div className="text-muted-foreground">
        In the {PROMISE_EVIDENCE_DAYS} days after (any invoice):{" "}
        {pr.evidence?.payments?.length
          ? <span className="text-foreground font-medium">{money(pr.evidence.total)} paid ({pr.evidence.payments.map(p => `${safeFormat(p.payment_date)} ${money(p.amount)}`).join(", ")})</span>
          : <span className="text-foreground font-medium">nothing paid</span>}
      </div>
    </div>
  );
}

function ArrangementAndPromises({ acc, payerOf = null }) {
  const [showOld, setShowOld] = useState(false);
  return (
    <div className="mt-1 space-y-1 text-xs">
      {(acc.plans || []).map(pl => (
        <div key={pl.id} className="rounded border border-indigo-200 bg-indigo-50/60 p-1.5 break-words [overflow-wrap:anywhere]">
          <span className="font-semibold text-indigo-900">Payment arrangement:</span>{" "}
          {acc.planStatus && pl.id === acc.plan?.id && (
            <Badge variant="outline" className={`mr-1 ${PLAN_STYLE[acc.planStatus.kind]}`}>{acc.planStatus.label}</Badge>
          )}
          <span className="whitespace-pre-wrap">{planLabel(pl)}</span>
        </div>
      ))}
      {(acc.promises || []).map(pr => <PromiseBox key={pr.id} pr={pr} payerOf={payerOf} />)}
      {acc.olderPromises?.length > 0 && (
        <div>
          <button type="button" className="text-[11px] text-primary underline" onClick={() => setShowOld(o => !o)}>
            {showOld ? "Hide" : "Show"} {acc.olderPromises.length} promise{acc.olderPromises.length === 1 ? "" : "s"} from before the arrangement
          </button>
          {showOld && <div className="mt-1 space-y-1 opacity-80">{acc.olderPromises.map(pr => <PromiseBox key={pr.id} pr={pr} payerOf={payerOf} />)}</div>}
        </div>
      )}
    </div>
  );
}

function PaymentsReceived({ acc }) {
  const rows = acc.recentPayments || [];
  return (
    <div className="mt-1 text-xs">
      <span className="text-muted-foreground">Payments received, last {RECENT_PAYMENTS_DAYS} days:</span>{" "}
      {rows.length === 0
        ? <span className="font-medium">none</span>
        : rows.map((p, i) => (
          <span key={p.id} className="font-mono break-words">
            {i > 0 && " · "}{safeFormat(p.payment_date)} {money(p.amount)}{p.invoiceNumber ? ` inv ${p.invoiceNumber}` : ""}
            {p.onOldInvoice && <span className="text-emerald-700 font-sans"> (past-due invoice)</span>}
          </span>
        ))}
    </div>
  );
}

function TagBadges({ tags = [] }) {
  return tags.map(t => <Badge key={t} variant="outline" className={TAG_STYLE[t]}>{TAG_LABELS[t]}</Badge>);
}

function MeetingNotes({ residentId, notes = [], llcId }) {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();
  if (!residentId) return null;
  const save = async () => {
    const body = text.trim();
    if (!body) return;
    setSaving(true);
    try {
      await base44.entities.ResidentNote.create({
        resident_id: residentId,
        llc_id: llcId || null,
        note_type: "billing_collections",
        body: `${MEETING_NOTE_PREFIX}${body}`,
        pinned: false,
        attachments: [],
        thread: [],
      });
      setText("");
      await qc.invalidateQueries({ queryKey: ["collections-review", "meeting-notes"] });
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
      qc.invalidateQueries({ queryKey: ["collections-meeting-notes", residentId] });
      toast({ title: "Meeting note saved", description: "Saved on the resident as a Billing - Collections note." });
    } catch (err) {
      toast({ title: "Could not save the note", description: err?.message || String(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="border-t pt-2 text-xs space-y-1" data-testid="meeting-notes">
      <p className="font-medium text-muted-foreground">Meeting notes</p>
      {notes.map(n => (
        <div key={n.id} className="rounded bg-muted/40 px-2 py-1 whitespace-pre-wrap break-words">
          <span className="text-muted-foreground">{safeFormat(n.created_at || n.created_date)}: </span>
          {String(n.body || "").slice(MEETING_NOTE_PREFIX.length)}
        </div>
      ))}
      <div className="flex items-start gap-2">
        <Textarea value={text} onChange={e => setText(e.target.value)} rows={2} className="text-xs min-h-0" placeholder="Note from this meeting (saved on the resident's Billing - Collections notes)" />
        <Button size="sm" variant="outline" disabled={saving || !text.trim()} onClick={save}>{saving ? "Saving…" : "Save"}</Button>
      </div>
    </div>
  );
}

function OtherPayerEfforts({ acc, payerOf }) {
  if (!acc.otherPayerEfforts?.length) return null;
  return (
    <div className="mt-2 rounded border border-dashed border-amber-300 bg-amber-50/40 p-2">
      <p className="text-xs font-medium text-amber-800 mb-1">
        Efforts logged under another payer ({acc.otherPayerEfforts.length}). Not counted as effort for this payer, shown so nothing is hidden.
      </p>
      <EffortTable efforts={acc.otherPayerEfforts} payerOf={payerOf} />
    </div>
  );
}

function AccountFlags({ acc }) {
  return (
    <>
      {acc.plans?.length > 0 && <Badge variant="outline" className="bg-indigo-600 text-white border-indigo-700">PAYMENT ARRANGEMENT</Badge>}
      {acc.noEffort && <Badge variant="outline" className="bg-red-600 text-white border-red-700">NO EFFORT LOGGED</Badge>}
      {acc.firstContactDue && <Badge variant="outline" className="bg-gray-50 text-gray-700 border-gray-300">First contact due {safeFormat(acc.firstContactDue)}</Badge>}
      {acc.caseFlag && <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-300">{acc.caseFlag}</Badge>}
      {acc.holdUntil && <Badge variant="outline" className="bg-sky-50 text-sky-800 border-sky-200">Hold until {safeFormat(acc.holdUntil)}</Badge>}
    </>
  );
}

function AccountHeader({ acc, n, right }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-center gap-2">
          {acc.resident_id
            ? <Link to={`/residents/${acc.resident_id}`} onClick={() => rememberResident(acc.resident_id)} className="font-semibold text-sm hover:underline">{n.resident}</Link>
            : <span className="font-semibold text-sm">{n.resident}</span>}
          <AccountFlags acc={acc} />
        </div>
        <p className="text-xs text-muted-foreground mt-0.5 break-words">
          {n.payer} · {n.homes} · {n.llcs}
        </p>
        <p className="text-xs mt-0.5 break-words"><span className="text-muted-foreground">Plan / promise:</span> {promiseLabel(acc)}</p>
        <ArrangementAndPromises acc={acc} />
        <p className="text-xs mt-1">
          {lastEffortLabel(acc)}
          <span className="text-muted-foreground"> · </span>
          {acc.nextFollowUp
            ? <>Next follow-up: {safeFormat(acc.nextFollowUp)}{acc.followUpOverdue && <span className="ml-1 rounded bg-red-600 px-1 text-[10px] font-bold text-white">OVERDUE</span>}</>
            : "Next follow-up: not set"}
        </p>
      </div>
      {right}
    </div>
  );
}

const STATUS_STYLE = {
  not_worked: { stripe: "border-l-red-600", text: "text-red-700 font-semibold" },
  waiting:    { stripe: "border-l-gray-300", text: "text-gray-600" },
  worked:     { stripe: "border-l-emerald-500", text: "text-emerald-700" },
};

/** One payer's past-due balance inside a resident card: its own amount, status and efforts. */
function PayerRow({ acc, payerOf }) {
  const st = payerWorkStatus(acc, safeFormat);
  const style = STATUS_STYLE[st.kind];
  return (
    <div data-testid="payer-row" data-status={st.kind} className={`border-l-4 ${style.stripe} rounded-r bg-muted/30 p-2 min-w-0`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold break-words">
            {payerOf(acc.payer_alias_id)}
            {acc.billingContact && <span className="font-normal text-muted-foreground"> · paid by {acc.billingContact}</span>}
          </p>
          <p className={`text-xs ${style.text}`}>{st.label}</p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-base font-bold text-red-700">{money(acc.total)}</p>
          <p className="text-[11px] text-muted-foreground">due {safeFormat(acc.oldestDue)}</p>
        </div>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" className={BUCKET_STYLE[acc.bucket]}>{acc.bucket} days</Badge>
        <TagBadges tags={acc.tags} />
        {acc.plans?.length > 0 && <Badge variant="outline" className="bg-indigo-600 text-white border-indigo-700">PAYMENT ARRANGEMENT</Badge>}
        {acc.caseFlag && <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-300">{acc.caseFlag}</Badge>}
        {acc.holdUntil && <Badge variant="outline" className="bg-sky-50 text-sky-800 border-sky-200">Hold until {safeFormat(acc.holdUntil)}</Badge>}
      </div>
      <div className="mt-1 text-xs flex flex-wrap gap-x-4 gap-y-0.5">
        {acc.invoices.map(i => (
          <span key={i.id} className="font-mono break-words">
            {i.number || "—"} · due {safeFormat(i.due_date)} · {money(i.balance)} <span className="text-muted-foreground">({i.daysPastDue}d)</span>
          </span>
        ))}
      </div>
      <p className="text-xs mt-1 break-words"><span className="text-muted-foreground">Plan / promise:</span> {promiseLabel(acc)}</p>
      <ArrangementAndPromises acc={acc} payerOf={payerOf} />
      <PaymentsReceived acc={acc} />
      <p className="text-xs mt-1">
        {acc.nextFollowUp
          ? <>Next follow-up: {safeFormat(acc.nextFollowUp)}{acc.followUpOverdue && <span className="ml-1 rounded bg-red-600 px-1 text-[10px] font-bold text-white">OVERDUE</span>}</>
          : "Next follow-up: not set"}
      </p>
      {acc.efforts.length > 0 && (
        <div className="mt-2">
          <p className="text-xs font-medium text-muted-foreground mb-1">Attempts for this payer ({acc.efforts.length}, newest first)</p>
          <EffortTable efforts={acc.efforts} acc={acc} payerOf={payerOf} />
        </div>
      )}
      <OtherPayerEfforts acc={acc} payerOf={payerOf} />
    </div>
  );
}

/** One card per resident, one row per payer, so a late payer is never mistaken for another. */
function ResidentPastDueCard({ r, n, payerOf, otherPayers }) {
  const payers = r.accounts.length;
  return (
    <div data-testid="resident-card" data-resident-id={r.resident_id || ""} className="border rounded-lg p-3 bg-card break-inside-avoid min-w-0 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {r.resident_id
              ? <Link to={`/residents/${r.resident_id}`} onClick={() => rememberResident(r.resident_id)} className="font-semibold text-sm hover:underline">{n.resident}</Link>
              : <span className="font-semibold text-sm">{n.resident}</span>}
            {r.notWorked > 0 && (
              <Badge variant="outline" className="bg-red-600 text-white border-red-700">
                {payers > 1 ? `${r.notWorked} of ${payers} payers not worked` : "NOT WORKED"}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5 break-words">{n.homes} · {n.llcs}</p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-[11px] text-muted-foreground">Past due{payers > 1 ? `, ${payers} payers` : ""}</p>
          <p className="text-lg font-bold text-red-700">{money(r.total)}</p>
        </div>
      </div>
      {r.accounts.map(acc => <PayerRow key={acc.key} acc={acc} payerOf={payerOf} />)}
      {otherPayers.length > 0 && (
        <div className="text-xs text-muted-foreground border-t pt-1.5 space-y-0.5">
          {otherPayers.map(o => (
            <p key={o.payer_alias_id || "none"} className="break-words">
              Also billed: <span className="text-foreground font-medium">{payerOf(o.payer_alias_id)}</span> · {money(o.balance)} open
              {o.pastDue > 0
                ? ` (${money(o.pastDue)} past due, shown in its own section)`
                : o.nextDue ? ` · not yet due (next due ${safeFormat(o.nextDue)})` : " · not yet due"}
            </p>
          ))}
        </div>
      )}
      <MeetingNotes residentId={r.resident_id} notes={r.accounts[0]?.meetingNotes} llcId={r.accounts[0]?.llcCodes?.[0]} />
    </div>
  );
}

function RecoveredAccount({ acc, n, payerOf }) {
  return (
    <div data-resident-id={acc.resident_id || ""} className="border rounded-lg p-3 bg-card break-inside-avoid min-w-0">
      <AccountHeader acc={acc} n={n} right={
        <div className="text-right">
          <p className="text-xs text-muted-foreground">Paid last 30 days</p>
          <p className="text-lg font-bold text-emerald-700">{money(acc.paidTotal)}</p>
          <Badge variant="outline" className={acc.recoveryStatus === "PAID IN FULL"
            ? "bg-emerald-50 text-emerald-800 border-emerald-300" : "bg-amber-50 text-amber-800 border-amber-300"}>
            {acc.recoveryStatus}{acc.remaining > 0 ? ` · ${money(acc.remaining)} still past due` : ""}
          </Badge>
        </div>
      } />
      <div className="mt-2 text-xs">
        <p className="font-medium text-muted-foreground mb-1">Payments ({acc.payments.length})</p>
        <div className="flex flex-wrap gap-x-4 gap-y-0.5">
          {acc.payments.map(p => (
            <span key={p.id} className="font-mono break-words">
              {safeFormat(p.payment_date)} · {money(p.amount)} · inv {p.invoice.number || "—"} (due {safeFormat(p.invoice.due_date)})
            </span>
          ))}
        </div>
      </div>
      <div className="mt-2">
        <p className="text-xs font-medium text-muted-foreground mb-1">Collection efforts ({acc.efforts.length}, newest first)</p>
        <EffortTable efforts={acc.efforts} acc={acc} />
        <OtherPayerEfforts acc={acc} payerOf={payerOf} />
      </div>
    </div>
  );
}

function GroupSummary({ g, bucket }) {
  return (
    <div className="mb-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1">{g.label}</p>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {REVIEW_BUCKETS.map(b => (
          <div key={b} className={`rounded-lg border p-2 text-center ${BUCKET_STYLE[b]} ${bucket !== "all" && bucket !== b ? "opacity-50" : ""}`}>
            <p className="text-xs font-bold">{b} days</p>
            <p className="text-sm font-bold">{money(g.buckets[b].total)}</p>
            <p className="text-xs opacity-70">{g.buckets[b].count} inv</p>
          </div>
        ))}
        <div className="rounded-lg border p-2 text-center bg-foreground text-background">
          <p className="text-xs font-bold">{g.label} total</p>
          <p className="text-sm font-bold">{money(g.total)}</p>
          <p className="text-xs opacity-70">{g.invoiceCount} inv · {g.residentCount} residents</p>
        </div>
      </div>
    </div>
  );
}

const RECOVERED_ANCHOR = "recently-recovered";

/**
 * "Recently recovered" line in the summary area. Each count is the number of
 * cards its section renders (both read model.recovered[].accounts), so the
 * line and the section can't disagree. The link scrolls instead of setting a
 * URL hash, so it works whatever the router does with hashes.
 */
function RecoveredSummaryLine({ model }) {
  const rows = recoveredSummary(model);
  const jump = (e) => {
    e.preventDefault();
    document.getElementById(RECOVERED_ANCHOR)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <p className="mt-1 mb-2 rounded border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-xs text-emerald-900 break-words" data-testid="recovered-summary">
      <span className="font-semibold">Recently recovered</span>{" "}
      (paid {safeFormat(model.since)} – {safeFormat(model.today)}):{" "}
      {rows.map((r, i) => (
        <span key={r.key}>{i > 0 && " · "}{r.label} <span className="font-semibold" data-testid={`recovered-count-${r.key}`}>{r.count}</span></span>
      ))}
      {" "}
      <a href={`#${RECOVERED_ANCHOR}`} onClick={jump} className="ml-1 font-medium text-emerald-800 underline">Jump to Recently Recovered ↓</a>
    </p>
  );
}

// ── print ──

function printHtml(model, namesOf, filterLine, payerOf, invoicesForPrint = []) {
  const effortRows = (efforts, acc = null) => efforts.length === 0
    ? (acc?.firstContactDue ? `<p class="sub">${escapeHtml(noEffortLabel(acc))}</p>` : `<p class="flag">NO EFFORT LOGGED</p>`)
    : `<table><thead><tr><th>Date</th><th>Method</th><th>Outcome</th><th>By</th><th>Collected</th><th>Promised</th><th>Follow-up</th><th>Notes</th></tr></thead><tbody>${
      efforts.map(e => `<tr><td>${escapeHtml(e.contact_date || "")}</td><td>${escapeHtml(e.contact_method || "")}</td><td>${escapeHtml(e.outcome || "")}</td><td>${escapeHtml(e.performed_by || "")}</td><td>${e.amount_collected != null ? money(e.amount_collected) : ""}${e.noMatchingPayment ? `<br/><span class="warn">No matching payment found</span>` : ""}</td><td>${e.promised_amount != null ? money(e.promised_amount) : ""}</td><td>${escapeHtml(e.follow_up_date || "")}</td><td class="notes">${escapeHtml(e.notes || "")}</td></tr>`).join("")
    }</tbody></table>`;
  const otherRows = (acc) => !acc.otherPayerEfforts?.length ? "" :
    `<p class="sub"><b>Efforts logged under another payer (${acc.otherPayerEfforts.length})</b> — not counted as effort for this payer</p><table><thead><tr><th>Date</th><th>Payer</th><th>Method</th><th>Outcome</th><th>By</th><th>Notes</th></tr></thead><tbody>${
      acc.otherPayerEfforts.map(e => `<tr><td>${escapeHtml(e.contact_date || "")}</td><td>${escapeHtml(payerOf(e.otherPayerId))}</td><td>${escapeHtml(e.contact_method || "")}</td><td>${escapeHtml(e.outcome || "")}</td><td>${escapeHtml(e.performed_by || "")}</td><td class="notes">${escapeHtml(e.notes || "")}</td></tr>`).join("")
    }</tbody></table>`;
  const head = (acc) => {
    const n = namesOf(acc);
    const flags = [acc.plans?.length && "PAYMENT ARRANGEMENT", acc.noEffort && "NO EFFORT LOGGED", acc.firstContactDue && `First contact due ${acc.firstContactDue}`, acc.caseFlag, acc.holdUntil && `Hold until ${acc.holdUntil}`].filter(Boolean);
    return `<h3>${escapeHtml(n.resident)} ${flags.map(f => `<span class="flag">${escapeHtml(f)}</span>`).join(" ")}</h3>
      <p class="sub">${escapeHtml(n.payer)} · ${escapeHtml(n.homes)} · ${escapeHtml(n.llcs)}<br/>Plan / promise: ${escapeHtml(promiseLabel(acc))}</p>
      ${(acc.plans || []).map(pl => `<p class="note"><b>Payment arrangement:</b> ${escapeHtml(planLabel(pl))}</p>`).join("")}
      ${(acc.promises || []).map(pr => `<p class="note">${escapeHtml(promiseLine(pr))}</p>`).join("")}
      <p class="sub">${escapeHtml(lastEffortLabel(acc))} · ${escapeHtml(followUpLabel(acc))}</p>`;
  };
  const summary = model.groups.map(g => `<table class="sum"><tr><th>${escapeHtml(g.label)}</th>${REVIEW_BUCKETS.map(b => `<th>${b} days</th>`).join("")}<th>Total</th></tr>
    <tr><td></td>${REVIEW_BUCKETS.map(b => `<td>${money(g.buckets[b].total)}<br/><small>${g.buckets[b].count} inv</small></td>`).join("")}<td><b>${money(g.total)}</b><br/><small>${g.invoiceCount} inv · ${g.residentCount} residents</small></td></tr></table>`).join("");
  const payerBlock = (acc) => {
    const st = payerWorkStatus(acc);
    const flags = [acc.plans?.length && "PAYMENT ARRANGEMENT", acc.caseFlag, acc.holdUntil && `Hold until ${acc.holdUntil}`].filter(Boolean);
    const tagText = (acc.tags || []).map(t => `<span class="tag ${t}">${escapeHtml(TAG_LABELS[t])}</span>`).join(" ");
    const paidBy = acc.billingContact ? ` (paid by ${escapeHtml(acc.billingContact)})` : "";
    const recent = (acc.recentPayments || []).map(p => `${escapeHtml(p.payment_date)} ${money(p.amount)}${p.invoiceNumber ? ` inv ${escapeHtml(p.invoiceNumber)}` : ""}`).join(" · ") || "none";
    return `<div class="payer ${st.kind}"><p><b>${escapeHtml(payerOf(acc.payer_alias_id))}</b>${paidBy} ${tagText} · <b>${money(acc.total)}</b> past due · oldest due ${escapeHtml(acc.oldestDue)} · bucket ${acc.bucket} ${flags.map(f => `<span class="flag">${escapeHtml(f)}</span>`).join(" ")}</p>
      <p class="st ${st.kind}">${escapeHtml(st.label)}</p>
      <p class="sub">${acc.invoices.map(i => `${escapeHtml(i.number || "—")} due ${escapeHtml(i.due_date)} ${money(i.balance)}`).join(" · ")}<br/>Plan / promise: ${escapeHtml(promiseLabel(acc))} · ${escapeHtml(followUpLabel(acc))}</p>
      ${(acc.plans || []).map(pl => `<p class="note"><b>Payment arrangement:</b> ${escapeHtml(planLabel(pl))}</p>`).join("")}
      ${(acc.promises || []).map(pr => `<p class="note">${escapeHtml(promiseLine(pr))}</p>`).join("")}
      <p class="sub">Payments received, last ${RECENT_PAYMENTS_DAYS} days: ${recent}</p>
      ${acc.efforts.length ? effortRows(acc.efforts, acc) : ""}${otherRows(acc)}</div>`;
  };
  const sections = model.groups.map(g => {
    const residents = groupAccountsByResident(g.shownAccounts);
    return `<h2>Past due — ${escapeHtml(g.label)} (${residents.length} residents, ${g.shownAccounts.length} payer balances)</h2>${
      residents.map(r => {
        const n = namesOf(r.accounts[0]);
        const others = otherOpenPayers(r.resident_id, invoicesForPrint, r.accounts.map(a => a.payer_alias_id), model.today);
        return `<div class="acc"><h3>${escapeHtml(n.resident)} · ${money(r.total)} past due${r.notWorked ? ` <span class="flag">${r.accounts.length > 1 ? `${r.notWorked} of ${r.accounts.length} payers not worked` : "NOT WORKED"}</span>` : ""}</h3>
          <p class="sub">${escapeHtml(n.homes)} · ${escapeHtml(n.llcs)}</p>
          ${r.accounts.map(payerBlock).join("")}
          ${(r.accounts[0].meetingNotes || []).map(mn => `<p class="note">Meeting note ${escapeHtml(String(mn.created_at || "").slice(0, 10))}: ${escapeHtml(String(mn.body || "").slice(MEETING_NOTE_PREFIX.length))}</p>`).join("")}
          ${others.map(o => `<p class="sub">Also billed: ${escapeHtml(payerOf(o.payer_alias_id))} · ${money(o.balance)} open${o.pastDue > 0 ? ` (${money(o.pastDue)} past due, in its own section)` : " · not yet due"}</p>`).join("")}</div>`;
      }).join("") || "<p>None.</p>"}`;
  }).join("");
  const recovered = model.recovered.map(g => `<h2>Recently Recovered — ${escapeHtml(g.label)} (${g.accounts.length} accounts; paid in last 30 days on past-due invoices, with an effort logged in that window before the payment date)</h2>${
    g.accounts.map(acc => `<div class="acc">${head(acc)}
      <p>Paid ${money(acc.paidTotal)} in last 30 days · <b>${acc.recoveryStatus}</b>${acc.remaining > 0 ? ` · ${money(acc.remaining)} still past due` : ""}</p>
      <p class="sub">${acc.payments.map(p => `${escapeHtml(p.payment_date)} ${money(p.amount)} (inv ${escapeHtml(p.invoice.number || "—")})`).join(" · ")}</p>
      ${effortRows(acc.efforts, acc)}${otherRows(acc)}</div>`).join("") || "<p>None.</p>"}`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Collections Review ${escapeHtml(model.today)}</title>
    <style>${NO_BROWSER_HEADER_CSS}body{font-family:Arial,sans-serif;font-size:11px;margin:18px;color:#111}h1{font-size:18px;margin:0}h2{font-size:14px;margin:18px 0 6px;border-bottom:2px solid #333}
    h3{font-size:12px;margin:0 0 2px}.sub{color:#555;margin:2px 0}.acc{border:1px solid #ccc;padding:6px 8px;margin:6px 0;page-break-inside:avoid}
    table{border-collapse:collapse;width:100%;margin-top:4px}th,td{border:1px solid #ddd;padding:2px 4px;text-align:left;vertical-align:top}
    td.notes{white-space:pre-wrap;width:45%}.flag{display:inline-block;background:#b91c1c;color:#fff;padding:0 4px;font-size:10px;border-radius:2px}
    table.sum td,table.sum th{text-align:center}.note{white-space:pre-wrap;margin:2px 0;border-left:3px solid #6366f1;padding-left:4px}
    .warn{color:#9a3412;font-size:9px;font-weight:bold}.payer{border-left:4px solid #10b981;padding:2px 6px;margin:4px 0}.payer.not_worked{border-left-color:#dc2626}.payer.waiting{border-left-color:#d1d5db}.st{margin:1px 0;font-weight:bold}.st.not_worked{color:#b91c1c}.st.waiting{color:#555;font-weight:normal}.st.worked{color:#047857}td{overflow-wrap:anywhere}.tag{display:inline-block;color:#fff;padding:0 4px;font-size:10px;border-radius:2px}.tag.ceps{background:#f97316}.tag.conservator{background:#ec4899}.tag.trustee{background:#7c3aed}</style></head><body>
    <h1>Collections Review</h1><p class="sub">As of ${escapeHtml(model.today)} (Pacific) · ${model.includeMasterCare ? "MasterCare INCLUDED (separate sections)" : "Non-MasterCare only"} · ${escapeHtml(filterLine)}</p>
    ${summary}<p class="sub"><b>Recently recovered</b> (paid ${escapeHtml(model.since)} – ${escapeHtml(model.today)}): ${recoveredSummary(model).map(r => `${escapeHtml(r.label)} ${r.count}`).join(" · ")}</p>${sections}${recovered}</body></html>`;
}

// ── main ──

export default function CollectionsReviewReport({
  invoices, payments, efforts, residents, facilities, aliasMap, allLLCs, scopeLLCIds,
  residentId = null, includeMasterCare, onIncludeMasterCareChange,
}) {
  const today = todayLA();
  const saved = useMemo(() => readReviewState(), []);
  const [llcCode, setLlcCode] = useState(saved.llcCode || "all");
  const [facilityId, setFacilityId] = useState(saved.facilityId || "all");
  const [bucket, setBucket] = useState(saved.bucket || "all");
  const [notWorkedOnly, setNotWorkedOnly] = useState(!!saved.notWorkedOnly);
  useEffect(() => { writeReviewState({ llcCode, facilityId, bucket, notWorkedOnly }); }, [llcCode, facilityId, bucket, notWorkedOnly]);

  // Loaded here, uncapped — the page's own case / promise queries stop at 500 rows.
  const casesQ = useQuery({ queryKey: ["collections-review", "cases"],    queryFn: () => listAll("CollectionCase", "-created_date") });
  const ptpQ   = useQuery({ queryKey: ["collections-review", "promises"], queryFn: () => listAll("PromiseToPay", "-created_date") });
  const plansQ = useQuery({ queryKey: ["collections-review", "plans"],    queryFn: () => listAll("CollectionPaymentPlan", "-created_at") });
  const cadenceQ = useQuery({ queryKey: ["collections-review", "cadence"], queryFn: () => listAll("CollectionsCadence", "sort_order") });
  // For the effort ↔ payment check (rent + P&I sent together), who pays each
  // account and the CEPS / conservator / trustee tags, and the meeting notes.
  const pniQ = useQuery({ queryKey: ["collections-review", "pni-deposits"], queryFn: () => filterAll("PniTransaction", { txn_type: "deposit" }, "-transaction_date") });
  const profilesQ = useQuery({ queryKey: ["collections-review", "billing-profiles"], queryFn: () => listAll("BillingProfile", "-created_date") });
  const notesQ = useQuery({ queryKey: ["collections-review", "meeting-notes"], queryFn: () => filterAll("ResidentNote", { note_type: "billing_collections" }, "-created_date") });
  const pni = pniQ.data || EMPTY;
  const billingProfiles = profilesQ.data || EMPTY;
  const meetingNotes = useMemo(() => (notesQ.data || EMPTY).filter(isMeetingNote), [notesQ.data]);
  const contactFloorByTrack = useMemo(
    () => Object.fromEntries((cadenceQ.data || []).filter(c => c.enabled).map(c => [c.track, c.contact_floor_days || 0])),
    [cadenceQ.data],
  );
  const cases = casesQ.data || EMPTY;
  const ptpRows = ptpQ.data || EMPTY;
  const plans = plansQ.data || EMPTY;
  const promises = useMemo(() => ptpRows.filter(isPromise), [ptpRows]);

  const scopedCodes = useMemo(() => buildScopedLLCCodes(scopeLLCIds, allLLCs), [scopeLLCIds, allLLCs]);
  const llcByCode   = useMemo(() => Object.fromEntries((allLLCs || []).map(l => [l.llc_id, l])), [allLLCs]);
  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  const llcOptions  = useMemo(() => (allLLCs || []).filter(l => l.llc_id && (!scopedCodes || scopedCodes.has(l.llc_id)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name))), [allLLCs, scopedCodes]);
  const homeOptions = useMemo(() => facilities.filter(f =>
    (!scopedCodes || scopedCodes.has(f.llc_id)) && (llcCode === "all" || f.llc_id === llcCode))
    .sort((a, b) => String(a.name).localeCompare(String(b.name))), [facilities, scopedCodes, llcCode]);

  const model = useMemo(() => buildCollectionsReview({
    invoices, payments, cases, efforts, promises, plans, aliasMap, today, includeMasterCare, contactFloorByTrack,
    pni, billingProfiles, residents, meetingNotes,
    filters: { llcCodes: scopedCodes, llcCode, facilityId, bucket, residentId, notWorkedOnly },
  }), [invoices, payments, cases, efforts, promises, plans, aliasMap, today, includeMasterCare, contactFloorByTrack, pni, billingProfiles, residents, meetingNotes, scopedCodes, llcCode, facilityId, bucket, residentId, notWorkedOnly]);

  const payerOf = (id) => aliasMap[id]?.alias || "Unknown payer";
  const namesOf = (acc) => {
    const r = residentMap[acc.resident_id];
    return {
      resident: r ? `${r.first_name || ""} ${r.last_name || ""}`.trim() : "Unknown resident",
      homes: acc.facilityIds.map(id => facilityMap[id]?.name || "Unknown home").join(", ") || "No home on invoice",
      llcs: acc.llcCodes.map(c => llcByCode[c]?.name || c).join(", ") || "—",
      payer: aliasMap[acc.payer_alias_id]?.alias || "Unknown payer",
    };
  };

  const filterLine = [
    llcCode === "all" ? "All LLCs" : (llcByCode[llcCode]?.name || llcCode),
    facilityId === "all" ? "All homes" : (facilityMap[facilityId]?.name || "home"),
    bucket === "all" ? "All buckets" : `${bucket} days`,
    notWorkedOnly ? "Not worked only" : null,
  ].filter(Boolean).join(" · ");

  const onCsv = () => {
    const rows = collectionsReviewCsvRows(model, namesOf, payerOf);
    exportToCSV(rows, `collections_review_${today}${includeMasterCare ? "_with_mastercare" : ""}.csv`);
  };
  const onPrint = () => {
    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(printHtml(model, namesOf, filterLine, payerOf, invoices));
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 300);
  };

  const loading = casesQ.isLoading || ptpQ.isLoading || plansQ.isLoading;
  const loadError = casesQ.error || ptpQ.error || plansQ.error;

  // Back from a resident page: scroll that resident's card into view once the
  // report has drawn, then forget it.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || loading) return;
    restored.current = true;
    const id = takeReviewResident();
    if (!id) return;
    const t = setTimeout(() => {
      const el = document.querySelector(`[data-resident-id="${CSS.escape(id)}"]`);
      el?.scrollIntoView({ block: "center" });
    }, 50);
    return () => clearTimeout(t);
  }, [loading, model]);

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base">Collections Review</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              Past due by due date as of {safeFormat(today)} (Pacific). Read-only. {includeMasterCare ? "MasterCare shown in its own sections." : "MasterCare excluded."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 border rounded-md px-3 h-9">
              <Switch id="include-mastercare" checked={includeMasterCare} onCheckedChange={onIncludeMasterCareChange} />
              <Label htmlFor="include-mastercare" className="text-sm font-normal cursor-pointer whitespace-nowrap">Include MasterCare</Label>
            </div>
            <Button size="sm" variant="outline" onClick={onPrint}><Printer className="w-3.5 h-3.5 mr-1" />Print / PDF</Button>
            <Button size="sm" variant="outline" onClick={onCsv}><Download className="w-3.5 h-3.5 mr-1" />CSV</Button>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-3 pt-3">
          <div className="min-w-48">
            <Label className="text-xs mb-1 block">LLC</Label>
            <Select value={llcCode} onValueChange={v => { setLlcCode(v); setFacilityId("all"); }}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All LLCs</SelectItem>
                {llcOptions.map(l => <SelectItem key={l.llc_id} value={l.llc_id}>{l.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-48">
            <Label className="text-xs mb-1 block">Home</Label>
            <Select value={facilityId} onValueChange={setFacilityId}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Homes</SelectItem>
                {homeOptions.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-40">
            <Label className="text-xs mb-1 block">Bucket</Label>
            <Select value={bucket} onValueChange={setBucket}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All buckets</SelectItem>
                {REVIEW_BUCKETS.map(b => <SelectItem key={b} value={b}>{b} days</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2 h-9">
            <Checkbox id="not-worked-only" checked={notWorkedOnly} onCheckedChange={v => setNotWorkedOnly(!!v)} />
            <Label htmlFor="not-worked-only" className="text-sm font-normal cursor-pointer whitespace-nowrap">Not worked only</Label>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading && <p className="text-xs text-muted-foreground">Loading collection cases, promises and plans…</p>}
        {loadError && <p className="text-xs text-red-700">Could not load collections data: {loadError.message}. Effort trails and plan status may be incomplete.</p>}

        <div>
          {model.groups.map(g => <GroupSummary key={g.key} g={g} bucket={bucket} />)}
          <RecoveredSummaryLine model={model} />
          <p className="text-[11px] text-muted-foreground">
            Bucket totals count each invoice by its own due date and include every bucket. The Bucket filter narrows the accounts listed below (by each account's oldest invoice); it does not change these totals. Non-MasterCare and MasterCare totals are never added together.
          </p>
        </div>

        {model.groups.map(g => (
          <section key={g.key} className="space-y-2">
            <h2 className="text-sm font-bold border-b pb-1">Past due — {g.label} <span className="font-normal text-muted-foreground">({groupAccountsByResident(g.shownAccounts).length} residents, {g.shownAccounts.length} payer balances)</span></h2>
            {g.shownAccounts.length === 0
              ? <p className="text-xs text-muted-foreground">No past-due accounts match these filters.</p>
              : groupAccountsByResident(g.shownAccounts).map(r => (
                <ResidentPastDueCard key={r.key} r={r} n={namesOf(r.accounts[0])} payerOf={payerOf}
                  otherPayers={otherOpenPayers(r.resident_id, invoices, r.accounts.map(a => a.payer_alias_id), today)} />
              ))}
          </section>
        ))}

        <div id={RECOVERED_ANCHOR} className="scroll-mt-4 space-y-4">
        {model.recovered.map(g => (
          <section key={`rec-${g.key}`} className="space-y-2" data-testid={`recovered-${g.key}`}>
            <h2 className="text-sm font-bold border-b pb-1">
              Recently Recovered — {g.label} <span className="font-normal text-muted-foreground">({g.accounts.length} accounts · payments {safeFormat(model.since)} – {safeFormat(model.today)} on invoices already past due, with an effort logged in that window before the payment date)</span>
            </h2>
            {g.accounts.length === 0
              ? <p className="text-xs text-muted-foreground">No recoveries in the last 30 days for these filters.</p>
              : g.accounts.map(acc => <RecoveredAccount key={acc.key} acc={acc} n={namesOf(acc)} payerOf={payerOf} />)}
          </section>
        ))}
        </div>

        {model.groups.some(g => g.key === "mc_other") && (
          <p className="text-xs text-amber-700 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" />A MasterCare payer that is neither Long-Term nor Recuperative is shown separately.</p>
        )}
      </CardContent>
    </Card>
  );
}
