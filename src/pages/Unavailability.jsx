import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { canReviewUnavailability, canReviewAllHomesUnavailability } from "@/lib/permissions";
import {
  fetchUnavailabilityQueue,
  acknowledgeUnavailability,
  flagUnavailabilityConflict,
} from "@/lib/unavailabilityQueue";
import {
  STATUS,
  STATUS_LABEL,
  EXPECTED_NOTICE_DAYS,
  formatNotice,
  formatNoticeDate,
  formatNoticeDates,
  reasonLabel,
  isPastNotice,
  groupByMonth,
  normalizeFilterRange,
  overlapsRange,
  thisMonthRange,
  nextMonthRange,
  resolveWhosOffView,
  buildWhosOff,
  buildWhosOffList,
  buildWhosOffTimeline,
  whosOffEffectiveView,
  TIMELINE_MAX_DAYS,
  findOverlappingRequestIds,
  readWhosOffViewPref,
  writeWhosOffViewPref,
} from "@/lib/unavailability";
import { notifyUnavailabilityDecision } from "@/lib/unavailabilityNotify";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import {
  Calendar, CalendarOff, Home, Clock, CheckCircle2, AlertTriangle, AlertCircle, ShieldAlert, Loader2, User,
  MailWarning,
} from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { getOverrideDatesByNotice } from "@/lib/scheduleOverridesData";

// ── Date/time formatting (UTC-safe for DATE columns; Pacific for timestamps) ─
// starts_on / ends_on are DATE columns — formatNoticeDate / formatNoticeDates format them in
// UTC so they never slip a day. Those two live in lib/unavailability.js rather
// than here because the EMAIL the caregiver now gets back must name exactly the
// dates this screen names. requested_at / decided_at are timestamptz — shown in
// Pacific below.
const fmtDate = (iso) => formatNoticeDate(iso) || "—";
const fmtRange = (startsOn, endsOn) => (startsOn ? formatNoticeDates(startsOn, endsOn) : "—");
function fmtWhen(ts) {
  if (!ts) return "—";
  const normalized = String(ts).endsWith("Z") || /[+-]\d\d:?\d\d$/.test(ts) ? ts : `${ts}Z`;
  try {
    return new Date(normalized).toLocaleString("en-US", {
      timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    });
  } catch {
    return "—";
  }
}
const prettyVia = (via) => {
  if (!via) return "Entered by the office";
  if (via === "caregiver_link") return "Caregiver link";
  if (via === "caregiver_portal") return "Caregiver link";
  return String(via).replace(/_/g, " ");
};

const STATUS_META = {
  [STATUS.SUBMITTED]: { cls: "bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-950 dark:text-blue-300", Icon: AlertCircle },
  [STATUS.ACKNOWLEDGED]: { cls: "bg-green-100 text-green-800 border-green-200 dark:bg-green-950 dark:text-green-300", Icon: CheckCircle2 },
  [STATUS.CONFLICT]: { cls: "bg-red-100 text-red-800 border-red-200 dark:bg-red-950 dark:text-red-300", Icon: AlertTriangle },
};

// Reviewer-facing explanation of why a caregiver was not told, keyed by the
// reason lib/unavailabilityNotify.js returns. Never shown to the caregiver.
const NOT_TOLD_TEXT = {
  no_email: "No email on file — they have NOT been told.",
  email_bouncing: "Their email address is bouncing — they have NOT been told.",
  send_failed: "The email did not send — they have NOT been told.",
};

// ── Decision dialog ─────────────────────────────────────────────────────────
// Acknowledge = note optional (an acknowledgement needs no justification).
// Flag a conflict = note REQUIRED — that note is what the office says back to
// the caregiver about the coverage problem, and it is emailed to them verbatim.
//
// ORDER MATTERS: the decision is written first and the email goes out after it
// has committed, so a Resend hiccup can never roll back a conflict. If the
// caregiver cannot be emailed the decision still stands and the reviewer is told
// to phone them — see notifyUnavailabilityDecision.
function DecisionDialog({ row, mode, onClose, onDecided }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const flagging = mode === "conflict";

  const submit = async () => {
    if (flagging && !note.trim()) {
      toast({
        variant: "destructive",
        title: "Explain the conflict",
        description: "A note is required — the caregiver sees this as the reason.",
      });
      return;
    }
    setSaving(true);
    try {
      const args = { decidedBy: user?.id || null, note };
      if (flagging) await flagUnavailabilityConflict(row.id, args);
      else await acknowledgeUnavailability(row.id, args);

      // The decision is COMMITTED at this point. Telling the caregiver happens
      // strictly afterwards and strictly best-effort: notifyUnavailabilityDecision
      // never throws, and even if it did, the try/catch here would report a
      // decision that has already landed. A mail problem must never undo an
      // acknowledgement or a conflict.
      let sent = { emailed: false, reason: "send_failed", taskId: null };
      try {
        sent = await notifyUnavailabilityDecision({
          row, kind: flagging ? "conflict" : "acknowledged", note, user,
        });
      } catch (e) {
        console.warn("[Unavailability] notify failed (decision already saved)", e);
      }

      const who = row.staffName || "Caregiver";
      const dates = fmtRange(row.starts_on, row.ends_on);
      toast({
        // A conflict the caregiver never received is the dangerous outcome this
        // whole flow exists to prevent, so it is never a quiet success toast.
        variant: sent.emailed ? undefined : "destructive",
        title: sent.emailed
          ? (flagging ? "Conflict flagged and sent" : "Notice acknowledged and sent")
          : (flagging ? "Conflict flagged — CALL THEM" : "Acknowledged — caregiver not emailed"),
        description: sent.emailed
          ? `${who} · ${dates} — emailed from their home's own address.`
          : `${who} · ${dates}. ${NOT_TOLD_TEXT[sent.reason] || "They could not be emailed."} ` +
            `${sent.taskId ? "Follow-up task created (flagged NO EMAIL)." : "Create a follow-up yourself — the task could not be created."}`,
      });
      onDecided();
    } catch (e) {
      toast({ variant: "destructive", title: "Could not save", description: String(e?.message || e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{flagging ? "Flag a coverage conflict" : "Acknowledge unavailability"}</DialogTitle>
          <DialogDescription>
            {row.staffName || "Caregiver"}{row.homeName ? ` · ${row.homeName}` : ""} · {fmtRange(row.starts_on, row.ends_on)}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <label className="text-sm font-medium">
            {flagging ? "What's the coverage problem? (required)" : "Note (optional)"}
          </label>
          <Textarea
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={flagging
              ? "e.g. You're the only caregiver at H4 those two days — can we talk about the 12th?"
              : "Add an optional note for the caregiver…"}
          />
          {flagging
            ? <p className="text-xs text-muted-foreground">This is emailed to the caregiver verbatim, from their own home's address.</p>
            : <p className="text-xs text-muted-foreground">We'll staff around these dates. They get an email either way.</p>}
          {/* Said BEFORE the reviewer commits, because it changes what they have
              to do next: an unreachable caregiver has to be phoned. */}
          {!row.emailReachable && (
            <p className="text-xs font-medium text-amber-700 dark:text-amber-400 flex items-start gap-1.5">
              <MailWarning className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              {row.emailBouncedAt
                ? "Their email address is bouncing — this will not reach them. You'll need to call them, and we'll create a follow-up task."
                : "No email on file — this will not reach them. You'll need to call them, and we'll create a follow-up task."}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button
            onClick={submit}
            disabled={saving}
            className={flagging ? "bg-red-600 hover:bg-red-700 text-white" : ""}
          >
            {saving
              ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" />Saving…</>
              : flagging ? "Flag a conflict" : "Acknowledge"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// One row of the queue: who, which home, which dates, why, when and how they
// told us — plus the notice they gave, on EVERY row, so a pattern is visible
// over time without anyone building a report.
function NoticeCard({ row, canDecide, onAcknowledge, onFlag, overrideDates, past }) {
  const meta = STATUS_META[row.status] || STATUS_META[STATUS.SUBMITTED];
  // A past request that was never handled reads "Never acknowledged".
  const neverAcked = past && row.status === STATUS.SUBMITTED;
  const badgeCls = neverAcked ? "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-900 dark:text-slate-300" : meta.cls;
  const badgeLabel = neverAcked ? "Never acknowledged" : (STATUS_LABEL[row.status] || row.status);
  const short = row.shortNotice;
  return (
    <Card className={short && !past && row.status === STATUS.SUBMITTED ? "border-amber-400 dark:border-amber-700" : undefined}>
      <CardContent className="pt-5">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-semibold text-foreground">
              <User className="w-4 h-4 text-muted-foreground shrink-0" />
              <span className="truncate">{row.staffName || <span className="text-muted-foreground italic">Unlinked staff</span>}</span>
            </div>
            {row.homeName && (
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-0.5">
                <Home className="w-3.5 h-3.5" />{row.homeName}
              </div>
            )}
          </div>
          <Badge variant="outline" className={`${badgeCls} text-xs flex items-center gap-1 shrink-0`}>
            <meta.Icon className="w-3 h-3" />{badgeLabel}
          </Badge>
        </div>

        <div className="flex items-center gap-2 text-sm font-medium mb-2">
          <Calendar className="w-4 h-4 text-muted-foreground" />
          {fmtRange(row.starts_on, row.ends_on)}
        </div>

        {/* Days inside this notice that were worked anyway, because a Team Lead,
            Home Director or executive overrode it on the scheduling board.
            One badge per date — a three-day override is three separate decisions
            and reads as three, not as "overridden".

            THE STATUS BADGE ABOVE IS UNTOUCHED AND STILL READS ACKNOWLEDGED.
            The office DID acknowledge this notice; a shift being worked later
            does not retract that, and this screen never writes to time_off. A
            reviewer needs both facts side by side, not one overwriting the
            other. */}
        {overrideDates?.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 mb-2">
            {overrideDates.map((d) => (
              <Badge
                key={d}
                variant="outline"
                className="text-xs bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800 flex items-center gap-1"
                title="A shift was scheduled on this day using an override on the scheduling board. The notice itself is still acknowledged."
              >
                <CalendarOff className="w-3 h-3" />
                Worked {fmtDate(d)} — override
              </Badge>
            ))}
          </div>
        )}

        {/* Notice given — shown on every row, flagged amber under 14 days. It
            never blocks anything; it only says which ones put coverage at risk. */}
        <div className="flex flex-wrap items-center gap-1.5 mb-2">
          {short ? (
            <Badge variant="outline" className="text-xs bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800 flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" />SHORT NOTICE · {formatNotice(row.noticeDays)}
            </Badge>
          ) : (
            <Badge variant="secondary" className="text-xs">{formatNotice(row.noticeDays)}</Badge>
          )}
          {row.reason && <Badge variant="outline" className="text-xs">{reasonLabel(row.reason)}</Badge>}
          {/* Whether this caregiver will actually HEAR the decision. Shown
              before the reviewer decides, not just after: on a conflict, a
              caregiver who can't be emailed has to be phoned, and knowing that
              up front is the difference between a covered and an uncovered
              home. Mirrors the scheduling board's NO EMAIL rule. */}
          {!row.emailReachable && (
            <Badge variant="outline" className="text-xs bg-slate-100 text-slate-800 border-slate-300 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700 flex items-center gap-1">
              <MailWarning className="w-3 h-3" />
              {row.emailBouncedAt ? "EMAIL BOUNCING · call them" : "NO EMAIL · call them"}
            </Badge>
          )}
        </div>

        {row.note && <p className="text-sm text-muted-foreground mb-2 line-clamp-3">{row.note}</p>}

        <div className="text-xs text-muted-foreground space-y-0.5 mb-3">
          <p className="flex items-center gap-1">
            <Clock className="w-3 h-3" />
            Submitted {fmtWhen(row.requested_at || row.created_at)} · {prettyVia(row.requested_via)}
          </p>
          {row.status !== STATUS.SUBMITTED && row.decided_at && (
            <p>
              {STATUS_LABEL[row.status]} {fmtWhen(row.decided_at)}
              {row.decision_note ? ` — “${row.decision_note}”` : ""}
            </p>
          )}
        </div>

        {row.status === STATUS.SUBMITTED && canDecide && !past && (
          <div className="flex gap-2">
            <Button size="sm" className="bg-green-600 hover:bg-green-700 text-white" onClick={() => onAcknowledge(row)}>
              <CheckCircle2 className="w-4 h-4 mr-1" />Acknowledge
            </Button>
            <Button size="sm" variant="outline" className="border-red-300 text-red-700 hover:bg-red-50 dark:hover:bg-red-950" onClick={() => onFlag(row)}>
              <AlertTriangle className="w-4 h-4 mr-1" />Flag a conflict
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// Who's Off, drawn three ways from the same data: Timeline (default), List, By day.
// Not cards. Everything printed sits inside #whos-off-print.
function WhosOffList({ data, extra, choice, effective, onViewChange, overlapIds, isLoading, showEmptyDays, onPrint }) {
  const view = effective.view; // what is drawn; `choice` is what the person picked
  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-48">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }
  const overlapTag = (id) => (overlapIds?.has(id) ? (
    <Badge variant="outline" className="text-xs bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800">
      Overlaps another request
    </Badge>
  ) : null);
  const monthBanner = (label, count) => (
    <div className="wo-month flex items-center justify-between gap-3 rounded-md bg-indigo-600 text-white dark:bg-indigo-900 dark:text-indigo-100 px-4 py-2.5 mb-3">
      <h3 className="text-lg font-bold uppercase tracking-wider">{label}</h3>
      <span className="text-sm font-medium opacity-90">{count} request{count === 1 ? "" : "s"}</span>
    </div>
  );
  const renderPerson = (it) => (
    <li key={it.row.id} className="px-3 py-1.5 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="font-medium text-foreground">
        {it.row.staffName || <span className="italic text-muted-foreground">Unlinked staff</span>}
      </span>
      {it.row.homeName && (
        <span className="text-muted-foreground flex items-center gap-1"><Home className="w-3 h-3" />{it.row.homeName}</span>
      )}
      {it.row.reason && <Badge variant="outline" className="text-xs">{reasonLabel(it.row.reason)}</Badge>}
      <span className="flex items-center gap-1"><Calendar className="w-3 h-3 text-muted-foreground" />{it.datesLabel}</span>
      <span className="text-muted-foreground">{it.backLabel}</span>
      {overlapTag(it.row.id)}
    </li>
  );
  const timelineCols = (n) => `260px repeat(${n}, minmax(28px, 1fr))`;
  const renderTimeline = (t) => (
    <div className="wo-scroll overflow-x-auto pb-24 -mx-1 px-1">
      <div className="wo-grid grid text-xs min-w-max" style={{ gridTemplateColumns: timelineCols(t.days.length) }}>
        {/* Header row: pinned corner + one cell per day */}
        <div className="sticky left-0 z-20 bg-background border-b px-2 py-1 font-semibold text-muted-foreground">Who</div>
        {t.days.map((d) => (
          <div
            key={d.date}
            className={`text-center border-b border-l border-border/40 py-1 leading-tight ${d.isToday ? "wo-today bg-amber-200 dark:bg-amber-900/60 font-bold" : d.isWeekend ? "wo-weekend bg-muted/60" : ""}`}
          >
            <div className="text-[10px] h-3 text-muted-foreground">{d.month}</div>
            <div className="text-[10px] text-muted-foreground">{d.weekday}</div>
            <div className="font-medium">{d.dayNum}</div>
          </div>
        ))}
        {t.items.map((it, i) => (
          <React.Fragment key={it.row.id}>
            <div
              className="sticky left-0 z-10 bg-background border-b px-2 py-1.5 text-sm"
              style={{ gridColumn: 1, gridRow: i + 2 }}
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-medium text-foreground">
                  {it.row.staffName || <span className="italic text-muted-foreground">Unlinked staff</span>}
                </span>
                {it.row.reason && <Badge variant="outline" className="text-[10px] px-1.5 py-0">{reasonLabel(it.row.reason)}</Badge>}
                {overlapTag(it.row.id)}
              </div>
              {it.row.homeName && <div className="text-xs text-muted-foreground truncate">{it.row.homeName}</div>}
              <div className="text-xs">{it.datesLabel}</div>
            </div>
            {t.days.map((d, c) => (
              <div
                key={d.date}
                className={`border-b border-l border-border/40 ${d.isToday ? "wo-today bg-amber-100/70 dark:bg-amber-900/30" : d.isWeekend ? "wo-weekend bg-muted/60" : ""}`}
                style={{ gridColumn: c + 2, gridRow: i + 2 }}
              />
            ))}
            <button
              type="button"
              className="wo-bar group relative self-center my-2 mx-0.5 h-6 rounded bg-indigo-500 text-white dark:bg-indigo-400 dark:text-indigo-950 text-[11px] font-semibold flex items-center justify-between px-1 focus:outline-none focus:ring-2 focus:ring-ring z-[5]"
              style={{ gridColumn: `${it.startCol + 2} / ${it.endCol + 3}`, gridRow: i + 2 }}
              aria-label={`${it.row.staffName || "Unlinked staff"}, ${it.datesLabel}`}
            >
              <span>{it.continuesBefore ? "←" : ""}</span>
              <span>{it.continuesAfter ? "→" : ""}</span>
              <span className="no-print hidden group-hover:block group-focus:block absolute left-0 top-full mt-1 z-30 w-56 rounded-md border bg-popover text-popover-foreground shadow-md p-2 text-left font-normal text-xs whitespace-normal">
                <span className="block font-semibold">{it.row.staffName || "Unlinked staff"}</span>
                {it.row.homeName && <span className="block">{it.row.homeName}</span>}
                {it.row.reason && <span className="block">{reasonLabel(it.row.reason)}</span>}
                <span className="block">{it.datesLabel}</span>
              </span>
            </button>
          </React.Fragment>
        ))}
      </div>
    </div>
  );
  const renderDay = (day) => (
    <div key={day.date} className="mt-3 first:mt-0">
      <div className="wo-day rounded bg-indigo-100 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200 px-3 py-1 text-xs font-bold uppercase tracking-wider">
        {day.label}
      </div>
      {day.rows.length === 0 ? (
        <p className="px-3 py-1.5 text-sm text-muted-foreground/70">Nobody off</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {day.rows.map((r) => (
            <li key={r.id} className="px-3 py-1.5 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium text-foreground">
                {r.staffName || <span className="italic text-muted-foreground">Unlinked staff</span>}
              </span>
              {r.homeName && (
                <span className="text-muted-foreground flex items-center gap-1"><Home className="w-3 h-3" />{r.homeName}</span>
              )}
              {r.reason && <Badge variant="outline" className="text-xs">{reasonLabel(r.reason)}</Badge>}
              {overlapTag(r.id)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  return (
    <div>
      <style>{`${view === "timeline" ? "@page { size: landscape; }" : ""}
      @media print {
        body * { visibility: hidden !important; }
        #whos-off-print, #whos-off-print * { visibility: visible !important; }
        #whos-off-print { position: absolute; left: 0; top: 0; width: 100%; }
        #whos-off-print :where(*) { color: #000 !important; background: transparent !important; }
        #whos-off-print .wo-weekend { background: #eee !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        #whos-off-print .wo-today { background: #fde68a !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        #whos-off-print .wo-bar { background: #4f46e5 !important; color: #fff !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        #whos-off-print .wo-scroll { overflow: visible !important; padding-bottom: 0 !important; }
        #whos-off-print .wo-grid { grid-template-columns: 180px repeat(var(--wo-n, 14), minmax(0, 1fr)) !important; min-width: 0 !important; font-size: 10px; }
        #whos-off-print .wo-grid > div, #whos-off-print .wo-grid > button { position: static !important; }
        #whos-off-print .no-print { display: none !important; }
        #whos-off-print .wo-day, #whos-off-print .wo-month { background: #fff !important; color: #000 !important; border-bottom: 1.5px solid #000; border-radius: 0; }
        #whos-off-print li, #whos-off-print .wo-day { break-inside: avoid; }
      }`}</style>
      <div id="whos-off-print">
        <div className="flex items-center justify-between gap-3 mb-3">
          <p className="text-sm font-medium text-foreground">{data.label}</p>
          <div className="flex items-center gap-2 no-print">
            <div className="inline-flex rounded-md border overflow-hidden" role="group" aria-label="Who's Off view">
              {[["timeline", "Timeline"], ["list", "List"], ["day", "By day"]].map(([v, label]) => (
                <Button key={v} type="button" size="sm" variant={choice === v ? "default" : "ghost"} className="rounded-none" aria-pressed={choice === v} onClick={() => onViewChange(v)}>{label}</Button>
              ))}
            </div>
            <Button type="button" size="sm" variant="outline" onClick={onPrint}>Print</Button>
          </div>
        </div>
        {effective.fellBack && (
          <p className="no-print text-xs text-muted-foreground mb-3">Timeline works for up to {TIMELINE_MAX_DAYS} days, showing List</p>
        )}
        {view === "timeline" ? (
          extra.items.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
              <Calendar className="w-10 h-10 mb-2 opacity-40" />
              <p>Nobody is off in this view.</p>
            </div>
          ) : (
            <div style={{ "--wo-n": extra.days.length }}>{renderTimeline(extra)}</div>
          )
        ) : view === "list" ? (
          extra.items.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
              <Calendar className="w-10 h-10 mb-2 opacity-40" />
              <p>Nobody is off in this view.</p>
            </div>
          ) : showEmptyDays ? (
            <ul className="divide-y divide-border/60">{extra.items.map(renderPerson)}</ul>
          ) : (
            extra.months.map((g) => (
              <section key={g.key} className="mt-8 first:mt-0">
                {monthBanner(g.label, g.items.length)}
                <ul className="divide-y divide-border/60">{g.items.map(renderPerson)}</ul>
              </section>
            ))
          )
        ) : data.days.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
            <Calendar className="w-10 h-10 mb-2 opacity-40" />
            <p>Nobody is off in this view.</p>
          </div>
        ) : showEmptyDays ? (
          data.days.map(renderDay)
        ) : (
          data.months.map((g) => (
            <section key={g.key} className="mt-8 first:mt-0">
              {monthBanner(g.label, g.requestCount)}
              {g.days.map(renderDay)}
            </section>
          ))
        )}
      </div>
    </div>
  );
}

function QueueGrid({ rows, isLoading, emptyText, canDecide, onAcknowledge, onFlag, overrideDatesByNotice, past = false, filterActive = false, onClearFilter }) {
  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-48">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!rows.length) {
    return (
      <div className="flex flex-col items-center justify-center h-48 text-muted-foreground">
        <Calendar className="w-10 h-10 mb-2 opacity-40" />
        {filterActive ? (
          <>
            <p>No requests include any of those days.</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={onClearFilter}>Clear</Button>
          </>
        ) : (
          <p>{emptyText}</p>
        )}
      </div>
    );
  }
  // Month headers ("NOV 2026"), grouped by START date. Upcoming tabs run
  // nearest → furthest; Past runs newest first.
  const groups = groupByMonth(rows, { newestFirst: past });
  return (
    <div>
      {groups.map((g) => (
        <section key={g.key} className="mt-8 first:mt-0">
          <div className="flex items-center justify-between gap-3 rounded-md bg-indigo-600 text-white dark:bg-indigo-900 dark:text-indigo-100 px-4 py-2.5 mb-4">
            <h3 className="text-lg font-bold uppercase tracking-wider">{g.label}</h3>
            <span className="text-sm font-medium opacity-90">{g.rows.length} request{g.rows.length === 1 ? "" : "s"}</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {g.rows.map((row) => (
              <NoticeCard
                key={row.id}
                row={row}
                canDecide={canDecide}
                onAcknowledge={onAcknowledge}
                onFlag={onFlag}
                overrideDates={overrideDatesByNotice?.[row.id]}
                past={past}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export default function Unavailability() {
  const { user, functionalRole, isReadOnly } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState("submitted");
  const [decision, setDecision] = useState(null); // { row, mode }
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  // Who's Off keeps its OWN view so the other tabs' filter is unaffected.
  // offMode: "next14" (default) | "all"; picked dates (offFrom/offTo) override it.
  const [offMode, setOffMode] = useState("next14");
  const [offFrom, setOffFrom] = useState("");
  const [offTo, setOffTo] = useState("");

  const isReviewer = canReviewUnavailability(functionalRole, user?.role);
  const seeAllHomes = canReviewAllHomesUnavailability(functionalRole, user?.role);

  // Home scope for non-Executive reviewers: their UserFacilityAccess facility
  // ids. Executive Director / super-roles see every home (null = unrestricted).
  const { data: allowedHomeIds = null, isLoading: homesLoading } = useQuery({
    queryKey: ["unavailability-reviewer-homes", user?.email],
    enabled: isReviewer && !seeAllHomes && !!user?.email,
    queryFn: async () => {
      const rows = await base44.entities.UserFacilityAccess.filter({ user_email: user.email });
      return (Array.isArray(rows) ? rows : []).map((r) => r.facility_id).filter(Boolean);
    },
  });

  // "I don't know this reviewer's homes yet" is LOADING — it is NOT "there is
  // nothing here".
  //
  // Until the query above resolves, allowedHomeIds is null, `scope` below builds
  // an EMPTY allow-list from it, and every row is filtered out. The queue
  // queries resolve independently and faster, so their own isLoading is already
  // false by then — which sent QueueGrid straight past the spinner to
  // "Nothing new — no caregiver has told us about upcoming days." A Team Lead or
  // Home Director opening the page was told, confidently, that there were no
  // notices, before the app knew which homes they hold. It read as an access
  // failure and was reported as one.
  //
  // THIS IS THE RECURRING BUG CLASS IN THIS REPO: a message INFERRED from
  // missing data rather than read from a recorded state. Absent data means we do
  // not know yet; only a resolved, empty result means "none". Before adding any
  // reassuring empty state, check what it renders while its inputs are still in
  // flight.
  //
  // Gated on !seeAllHomes so the all-homes tier can never acquire a loading
  // state: that tier disables the fetch entirely and `scope` ignores
  // allowedHomeIds for it. React Query v5 already reports isLoading false for a
  // disabled query, so this guard is belt-and-braces against that changing.
  const homeScopePending = !seeAllHomes && homesLoading;

  const submittedQ = useQuery({ queryKey: ["unavailability-queue", "submitted"], queryFn: () => fetchUnavailabilityQueue([STATUS.SUBMITTED]), enabled: isReviewer });
  const acknowledgedQ = useQuery({ queryKey: ["unavailability-queue", "acknowledged"], queryFn: () => fetchUnavailabilityQueue([STATUS.ACKNOWLEDGED]), enabled: isReviewer });
  const conflictQ = useQuery({ queryKey: ["unavailability-queue", "conflict"], queryFn: () => fetchUnavailabilityQueue([STATUS.CONFLICT]), enabled: isReviewer });

  // Scope a fetched set to the reviewer's homes (Executive Director = all).
  // Scoped reviewers never see notices whose staff has no assigned home.
  const scope = useMemo(() => {
    if (seeAllHomes) return (rows) => rows;
    const set = new Set(allowedHomeIds || []);
    return (rows) => rows.filter((r) => r.homeId && set.has(r.homeId));
  }, [seeAllHomes, allowedHomeIds]);

  // Past = last day before today (Pacific). Past requests show ONLY in the
  // Past tab, whatever their status; the other three tabs are upcoming only.
  // Ordering and month grouping happen in QueueGrid.
  const today = todayLA();
  // Date-range filter (any-day overlap). Blank = no filter; one date = a single day.
  const filterRange = useMemo(() => normalizeFilterRange(filterFrom, filterTo), [filterFrom, filterTo]);
  const clearFilter = () => { setFilterFrom(""); setFilterTo(""); };
  const setRange = (r) => { setFilterFrom(r.from); setFilterTo(r.to); };
  const allScoped = useMemo(
    () => [
      ...scope(submittedQ.data || []),
      ...scope(acknowledgedQ.data || []),
      ...scope(conflictQ.data || []),
    ].filter((r) => overlapsRange(r, filterRange)),
    [submittedQ.data, acknowledgedQ.data, conflictQ.data, scope, filterRange],
  );

  const { submittedRows, acknowledgedRows, conflictRows, pastRows } = useMemo(() => {
    const out = { submittedRows: [], acknowledgedRows: [], conflictRows: [], pastRows: [] };
    allScoped.forEach((r) => {
      if (isPastNotice(r, today)) out.pastRows.push(r);
      else if (r.status === STATUS.SUBMITTED) out.submittedRows.push(r);
      else if (r.status === STATUS.ACKNOWLEDGED) out.acknowledgedRows.push(r);
      else if (r.status === STATUS.CONFLICT) out.conflictRows.push(r);
    });
    return out;
  }, [allScoped, today]);
  // Who's Off: acknowledged only, any date (the view decides what is in range).
  const whosOff = useMemo(
    () => buildWhosOff(
      scope(acknowledgedQ.data || []),
      resolveWhosOffView({ mode: offMode, from: offFrom, to: offTo }, today),
      today,
    ),
    [acknowledgedQ.data, scope, offMode, offFrom, offTo, today],
  );
  const offPicked = !!(offFrom || offTo);
  // "Timeline" (default), "List" or "By day"; remembered in the browser,
  // "Timeline" if storage is blocked or empty.
  const [offView, setOffView] = useState(() => readWhosOffViewPref());
  const changeOffView = (v) => { setOffView(v); writeWhosOffViewPref(v); };
  const offViewRange = useMemo(
    () => resolveWhosOffView({ mode: offMode, from: offFrom, to: offTo }, today),
    [offMode, offFrom, offTo, today],
  );
  // A Timeline over more than 31 days is DRAWN as the List; the saved choice stays.
  const offEffective = whosOffEffectiveView(offView, offViewRange);
  const offOverlapIds = useMemo(
    () => findOverlappingRequestIds(scope(acknowledgedQ.data || [])),
    [acknowledgedQ.data, scope],
  );
  const whosOffExtra = useMemo(() => {
    const rows = scope(acknowledgedQ.data || []);
    if (offEffective.view === "timeline") return buildWhosOffTimeline(rows, offViewRange, today);
    if (offEffective.view === "list") return buildWhosOffList(rows, offViewRange, today);
    return null;
  }, [offEffective.view, acknowledgedQ.data, scope, offViewRange, today]);
  const resetOff = () => { setOffMode("next14"); setOffFrom(""); setOffTo(""); };
  const setOffRange = (r) => { setOffFrom(r.from); setOffTo(r.to); };
  const currentCount = { submitted: submittedRows, acknowledged: acknowledgedRows, conflict: conflictRows, past: pastRows }[tab]?.length ?? 0;
  // The banner counts upcoming requests only.
  const shortNoticeCount = submittedRows.filter((r) => r.shortNotice).length;

  // Which of the notices on screen were overridden on the scheduling board, and
  // on which dates. Queried for ALL three tabs, not just Acknowledged: the
  // trigger only ever matches an approved notice, but a notice that was
  // acknowledged, overridden, and later flagged as a conflict still carries the
  // override — and that history is exactly what a reviewer looking at the
  // Conflict tab needs to see.
  const visibleNoticeIds = useMemo(
    () => [...new Set([...submittedRows, ...acknowledgedRows, ...conflictRows, ...pastRows].map((r) => r.id).filter(Boolean))].sort(),
    [submittedRows, acknowledgedRows, conflictRows, pastRows],
  );
  const overridesQ = useQuery({
    queryKey: ["unavailability-overrides", visibleNoticeIds],
    queryFn: () => getOverrideDatesByNotice(visibleNoticeIds),
    enabled: visibleNoticeIds.length > 0,
    staleTime: 60 * 1000,
  });
  const overrideDatesByNotice = overridesQ.data || {};

  // Refresh the queue AND the attendance alerts.
  //
  // trg_alert_on_unavailability_notice resolves the notice's system_alert row
  // the moment the status leaves 'requested' — acknowledging or flagging a
  // conflict clears it server-side, with no application code involved and none
  // wanted (see CLAUDE.md: do not recreate a trigger in app code). But React
  // Query does not know that: without this second invalidation the alert stayed
  // on /attendance-alerts and in the sidebar badge until a manual reload, so a
  // notice the office had just handled still read as outstanding. The row is
  // already resolved in Postgres; this only makes the UI go and look.
  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ["unavailability-queue"] });
    qc.invalidateQueries({ queryKey: ["attendance-alerts"] });
  };
  const canDecide = isReviewer && !isReadOnly;

  if (!isReviewer) {
    return (
      <>
        <PageHeader title="Unavailability" description="Days caregivers have told us they can't work" />
        <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
          <ShieldAlert className="w-12 h-12 mb-3 opacity-40" />
          <p className="text-lg font-semibold text-foreground">No access to this queue</p>
          <p className="text-sm">Only Executive Directors, Home Directors, Office Managers, and Team Leads can review unavailability.</p>
          <p className="text-sm mt-1">Caregivers mark days unavailable from their own daily link.</p>
        </div>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Unavailability"
        description={seeAllHomes
          ? "Days caregivers have told us they can't work, across all homes"
          : "Days caregivers have told us they can't work, for your homes"}
      />

      {isReadOnly && (
        <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-2 text-xs text-amber-800 dark:text-amber-300 mb-4">
          You're viewing as another user — actions are disabled.
        </div>
      )}

      {shortNoticeCount > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-2 text-xs text-amber-800 dark:text-amber-300 mb-4 flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          {shortNoticeCount} notice{shortNoticeCount === 1 ? "" : "s"} came in under {EXPECTED_NOTICE_DAYS} days — look for the SHORT NOTICE tag so you can staff them first.
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="submitted" className="gap-1.5">
            Submitted
            {submittedRows.length > 0 && (
              <span className="ml-1 rounded-full bg-blue-600 text-white text-[10px] font-bold px-1.5 py-0.5 leading-none">{submittedRows.length}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value="acknowledged" className="gap-1.5">
            Acknowledged
            {acknowledgedRows.length > 0 && (
              <span className="ml-1 rounded-full bg-green-600 text-white text-[10px] font-bold px-1.5 py-0.5 leading-none">{acknowledgedRows.length}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value="conflict" className="gap-1.5">
            Conflict
            {conflictRows.length > 0 && (
              <span className="ml-1 rounded-full bg-red-600 text-white text-[10px] font-bold px-1.5 py-0.5 leading-none">{conflictRows.length}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value="whosoff" className="gap-1.5">
            Who's Off
            {whosOff.count > 0 && (
              <span className="ml-1 rounded-full bg-indigo-600 text-white text-[10px] font-bold px-1.5 py-0.5 leading-none">{whosOff.count}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value="past" className="gap-1.5">
            Past
            {pastRows.length > 0 && (
              <span className="ml-1 rounded-full bg-slate-500 text-white text-[10px] font-bold px-1.5 py-0.5 leading-none">{pastRows.length}</span>
            )}
          </TabsTrigger>
        </TabsList>

        {tab === "whosoff" ? (
          <div className="mt-4 rounded-md border bg-muted/30 p-3">
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs font-medium text-muted-foreground">
                From
                <Input type="date" className="mt-1 w-40" value={offFrom} onChange={(e) => setOffFrom(e.target.value)} />
              </label>
              <label className="text-xs font-medium text-muted-foreground">
                To
                <Input type="date" className="mt-1 w-40" value={offTo} onChange={(e) => setOffTo(e.target.value)} />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant={!offPicked && offMode === "next14" ? "default" : "outline"} onClick={resetOff}>Next 14 Days</Button>
                <Button type="button" size="sm" variant={!offPicked && offMode === "all" ? "default" : "outline"} onClick={() => { setOffFrom(""); setOffTo(""); setOffMode("all"); }}>Show all upcoming</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setOffRange(thisMonthRange(today))}>This month</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setOffRange(nextMonthRange(today))}>Next month</Button>
                <Button type="button" size="sm" variant="ghost" onClick={resetOff}>Clear</Button>
              </div>
            </div>
          </div>
        ) : (
        <div className="mt-4 rounded-md border bg-muted/30 p-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs font-medium text-muted-foreground">
              From
              <Input type="date" className="mt-1 w-40" value={filterFrom} onChange={(e) => setFilterFrom(e.target.value)} />
            </label>
            <label className="text-xs font-medium text-muted-foreground">
              To
              <Input type="date" className="mt-1 w-40" value={filterTo} onChange={(e) => setFilterTo(e.target.value)} />
            </label>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setRange(thisMonthRange(today))}>This month</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setRange(nextMonthRange(today))}>Next month</Button>
              <Button type="button" size="sm" variant="ghost" onClick={clearFilter} disabled={!filterRange}>Clear</Button>
            </div>
          </div>
          {filterRange && (
            <p className="text-xs text-muted-foreground mt-2">
              Showing {currentCount} request{currentCount === 1 ? "" : "s"} that include any day from {fmtDate(filterRange.from)} to {fmtDate(filterRange.to)}
            </p>
          )}
        </div>
        )}

        <TabsContent value="submitted" className="mt-4">
          <QueueGrid
            rows={submittedRows}
            isLoading={submittedQ.isLoading || homeScopePending}
            emptyText="Nothing new — no caregiver has told us about upcoming days."
            canDecide={canDecide}
            filterActive={!!filterRange}
            onClearFilter={clearFilter}
            onAcknowledge={(row) => setDecision({ row, mode: "acknowledge" })}
            onFlag={(row) => setDecision({ row, mode: "conflict" })}
            overrideDatesByNotice={overrideDatesByNotice}
          />
        </TabsContent>
        <TabsContent value="acknowledged" className="mt-4">
          <QueueGrid rows={acknowledgedRows} isLoading={acknowledgedQ.isLoading || homeScopePending} emptyText="Nothing upcoming has been acknowledged." canDecide={false} filterActive={!!filterRange} onClearFilter={clearFilter} overrideDatesByNotice={overrideDatesByNotice} />
        </TabsContent>
        <TabsContent value="conflict" className="mt-4">
          <QueueGrid rows={conflictRows} isLoading={conflictQ.isLoading || homeScopePending} emptyText="No upcoming coverage conflicts." canDecide={false} filterActive={!!filterRange} onClearFilter={clearFilter} overrideDatesByNotice={overrideDatesByNotice} />
        </TabsContent>
        <TabsContent value="whosoff" className="mt-4">
          <WhosOffList
            data={whosOff}
            extra={whosOffExtra}
            choice={offView}
            effective={offEffective}
            onViewChange={changeOffView}
            overlapIds={offOverlapIds}
            isLoading={acknowledgedQ.isLoading || homeScopePending}
            showEmptyDays={!offPicked && offMode === "next14"}
            onPrint={() => window.print()}
          />
        </TabsContent>
        <TabsContent value="past" className="mt-4">
          <QueueGrid rows={pastRows} past isLoading={(submittedQ.isLoading || acknowledgedQ.isLoading || conflictQ.isLoading) || homeScopePending} emptyText="No past requests." canDecide={false} filterActive={!!filterRange} onClearFilter={clearFilter} overrideDatesByNotice={overrideDatesByNotice} />
        </TabsContent>
      </Tabs>

      {decision && (
        <DecisionDialog
          row={decision.row}
          mode={decision.mode}
          onClose={() => setDecision(null)}
          onDecided={() => { setDecision(null); refreshAll(); }}
        />
      )}
    </>
  );
}
