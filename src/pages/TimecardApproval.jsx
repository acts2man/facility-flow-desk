import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import TimecardApprovalGuard from "@/components/TimecardApprovalGuard";
import { scopeRowsToHomes } from "@/lib/timecardApprovalAccess";
import { useTimecardApprovalScope } from "@/lib/useTimecardApprovalScope";
import { useAdjustmentScope } from "@/lib/useAdjustmentScope";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Clock, AlertTriangle, CheckCircle, XCircle, PenLine, History,
  Eye, FileDown, Loader2, FileText, Moon, Wallet, RotateCcw, Undo2,
} from "lucide-react";
import * as api from "@/lib/timesheetsData";
import { rejectTimecard } from "@/lib/timecardReject";
import RejectTimecardDialog from "@/components/timesheets/RejectTimecardDialog";
import TimecardDetailModal from "@/components/timesheets/TimecardDetailModal";
import { TimesheetDrawer, BoardBlockNotice } from "@/components/timesheets/timesheetView";
import DoubleShiftBadge from "@/components/workforce/DoubleShiftBadge";
import PayrollAdjustmentDialog from "@/components/workforce/PayrollAdjustmentDialog";

// Hours from the clocked span (Pacific wall-clock, DST-safe, overnight-aware).
function hoursFor(tc) {
  const min = api.wallSpanMinutes(tc.clock_in, tc.clock_out);
  return min == null ? null : min / 60;
}

// The Status filter. Deliberately THREE values, not the six on /timesheets: this
// queue only ever holds cards awaiting a decision, so "Approved"/"Not submitted"
// would be permanently empty here.
//
// PENDING is the default — the page must open the way reviewers expect.
// REJECTED is the one that was missing: a card the office sent back could not be
// reached from this page at all, so a reviewer could not re-reject it to issue
// the caregiver a fresh correction link (the old links expire), and had to go to
// /timesheets. It matches `rejectionOutstanding`, NOT status alone — a rejection
// survives on the row after the status moves back to 'pending', and in
// production every currently-outstanding rejection is on such a row.
const STATUS_FILTERS = [
  { value: "pending", label: "Pending" },
  { value: "rejected", label: "Rejected" },
  { value: "all", label: "All" },
];

export default function TimecardApproval() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  // Who may act here, and over which homes. A Home Director / Team Lead is
  // scoped to their own homes and sees NO pay figure anywhere on this page; the
  // Executive Director / Office Manager / App Manager tier is unchanged.
  const { isReady, seesAllHomes, allowedFacilityIds } = useTimecardApprovalScope();
  // Who may record an expense against a caregiver. A WIDER tier than pay
  // visibility (canCreatePayrollAdjustment) and home-scoped per row — see
  // useAdjustmentScope. canSeePay is deliberately no longer consulted for this:
  // the adjustment is an expense, not a rate.
  const { canAdjustRow } = useAdjustmentScope();

  // ── Filters ───────────────────────────────────────────────────────────────
  // Same five controls, same placement and same look as /timesheets: LLC, Home,
  // Caregiver (free text), Status, From / To. They NARROW the home-scoped queue
  // and can never widen it — every one is applied to `rows`, which is already
  // scoped to this reviewer's homes both in the query and again on arrival.
  const [fLlc, setFLlc] = useState("all");
  const [fHome, setFHome] = useState("all");
  const [fCaregiver, setFCaregiver] = useState("");
  const [fStatus, setFStatus] = useState("pending");
  const [fFrom, setFFrom] = useState("");
  const [fTo, setFTo] = useState("");

  // Only the Rejected / All views need the wider fetch; Pending issues exactly
  // the query it always did, so the default view is unchanged end to end.
  const wantsRejected = fStatus !== "pending";
  const statuses = wantsRejected ? api.ALL_APPROVAL_STATUSES : api.PENDING_APPROVAL_STATUSES;

  // The home set is part of the cache key — a scoped viewer must never read a
  // wider viewer's cached queue out of the query cache. The status set joins it
  // for the same reason: the two fetches return different row sets.
  const homeKey = allowedFacilityIds === null ? "all" : [...allowedFacilityIds].sort().join(",");

  const { data: fetchedRows = [], isLoading: isFetching } = useQuery({
    queryKey: ["timecard_approval_pending", homeKey, wantsRejected ? "with_rejected" : "pending"],
    queryFn: () => api.loadPendingApprovals({ facilityIds: allowedFacilityIds, statuses }),
    enabled: isReady,
  });
  // Second pass over the already-scoped fetch: a row we cannot attribute to one
  // of this reviewer's homes never renders, whatever the query returned.
  const rows = useMemo(
    () => scopeRowsToHomes(fetchedRows, allowedFacilityIds),
    [fetchedRows, allowedFacilityIds],
  );
  const isLoading = !isReady || isFetching;
  const refetch = () => qc.invalidateQueries({ queryKey: ["timecard_approval_pending"] });

  // Filter options come from the rows this reviewer actually holds, so a scoped
  // viewer's LLC / Home pickers list only their own homes.
  const llcOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.llcName).filter(Boolean))).sort(),
    [rows],
  );
  const homeOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.homeName).filter(Boolean))).sort(),
    [rows],
  );

  // LLC / Home / Caregiver / date scope, then the Status view on top of it.
  const scoped = useMemo(() => {
    const q = fCaregiver.trim().toLowerCase();
    return rows.filter((r) => {
      if (fLlc !== "all" && r.llcName !== fLlc) return false;
      if (fHome !== "all" && r.homeName !== fHome) return false;
      if (q && !(r.caregiverName || "").toLowerCase().includes(q)) return false;
      if (fFrom && r.workDate < fFrom) return false;
      if (fTo && r.workDate > fTo) return false;
      return true;
    });
  }, [rows, fLlc, fHome, fCaregiver, fFrom, fTo]);

  // Pending and All render everything the fetch returned for the scope; Rejected
  // narrows to cards with an OUTSTANDING rejection — sent back and not corrected
  // since — whether the row still reads 'rejected' or has been put back to
  // 'pending' with its rejection intact.
  const visible = useMemo(
    () => (fStatus === "rejected" ? scoped.filter((r) => r.rejectionOutstanding) : scoped),
    [scoped, fStatus],
  );

  const filtersActive =
    fLlc !== "all" || fHome !== "all" || !!fCaregiver.trim() || fStatus !== "pending" || !!fFrom || !!fTo;
  const clearFilters = () => {
    setFLlc("all"); setFHome("all"); setFCaregiver(""); setFStatus("pending"); setFFrom(""); setFTo("");
  };

  const [busyId, setBusyId] = useState(null);
  const [previewRow, setPreviewRow] = useState(null); // read-only preview drawer
  const [editRow, setEditRow] = useState(null);       // audited view/edit modal
  const [rejectRow, setRejectRow] = useState(null);   // reject-with-comment dialog
  const [rejecting, setRejecting] = useState(false);
  const [adjRow, setAdjRow] = useState(null);         // payroll adjustment dialog
  const [dlDaily, setDlDaily] = useState(() => new Set()); // by timecard id

  // Every header count is taken from the FILTERED set, never the whole queue —
  // "27 Pending" over a three-card view is a lie a reviewer acts on.
  const prevPeriodCount = useMemo(() => visible.filter((r) => r.periodKind === "previous").length, [visible]);
  const noteCount = useMemo(() => visible.filter((r) => r.hasNote || r.hasSleep).length, [visible]);
  const overtimeCount = useMemo(() => visible.filter((r) => r.tc.overtime_hours > 0).length, [visible]);
  const rejectedCount = useMemo(() => visible.filter((r) => r.rejectionOutstanding).length, [visible]);
  // …and the count's LABEL follows the Status view, so the number is never read
  // as a pending count while the view is showing something else.
  const countNoun = fStatus === "rejected" ? "Rejected" : fStatus === "all" ? "Timecards" : "Pending";

  const handleApprove = async (row) => {
    // The button is already disabled for a blocked row; this is the second
    // latch, so a stale row (approved from the preview drawer, or a board edited
    // in another tab) cannot slip past the screen. The database refuses it
    // regardless — this only makes the refusal read the same either way.
    if (row?.boardCheck?.blocked) {
      toast({ title: "Cannot approve", description: row.boardCheck.message, variant: "destructive" });
      return;
    }
    setBusyId(row.id);
    try {
      await api.setTimecardStatus(row.id, "approved", user);
      toast({ title: "Approved", description: `${row.caregiverName} · ${api.fmtDate(row.workDate)}` });
      refetch();
    } catch (error) {
      toast({ title: "Could not approve", description: String(error?.message || error), variant: "destructive" });
    } finally { setBusyId(null); }
  };

  // Reject uses the SAME shared flow as Timesheets: required comment, sets
  // status='rejected' (reviewer-side note), emails the caregiver when an address
  // exists, and creates the follow-up task (see lib/timecardReject).
  const openRejectFor = (id) => {
    const r = rows.find((x) => x.id === id);
    if (r) setRejectRow(r);
  };
  const submitReject = async (comment, reasonCode) => {
    if (!rejectRow) return;
    setRejecting(true);
    try {
      const res = await rejectTimecard({ tc: rejectRow.tc, row: rejectRow, comment, reasonCode, user });
      toast({
        title: "Timecard rejected",
        description: !res.emailed
          ? "No email on file — caregiver not notified. Follow-up task created (flagged NO EMAIL)."
          : res.linked
            ? "Caregiver emailed with a link to correct it, and a follow-up task was created."
            : "Caregiver emailed, but NO LINK could be issued — they cannot resubmit yet. Follow-up task flagged NO LINK.",
      });
      setRejectRow(null);
      refetch();
    } catch (error) {
      toast({ title: "Reject failed", description: String(error?.message || error), variant: "destructive" });
    } finally { setRejecting(false); }
  };

  // Signed daily timecard PDF for one card — reuses the same edge-function
  // wrapper the Timesheets row action uses. A convenience only; reading a card no
  // longer requires it (see the inline preview drawer).
  const openSigned = (url) => { if (url) window.open(url, "_blank", "noopener,noreferrer"); };
  const downloadDaily = async (row) => {
    const id = row?.tc?.id;
    if (!id || dlDaily.has(id)) return;
    setDlDaily((prev) => { const n = new Set(prev); n.add(id); return n; });
    try {
      const res = await api.renderDailyTimesheetPdf(id);
      if (res?.ok && res.signed_url) openSigned(res.signed_url);
      else toast({ title: "Could not generate PDF", description: api.timesheetPdfErrorText(res?.error), variant: "destructive" });
    } catch (e) {
      toast({ title: "Could not generate PDF", description: String(e?.message || e), variant: "destructive" });
    } finally {
      setDlDaily((prev) => { const n = new Set(prev); n.delete(id); return n; });
    }
  };

  return (
    <TimecardApprovalGuard>
      <PageHeader
        title="Timecard Approval"
        description={seesAllHomes
          ? "Review and approve caregiver timecards across every open pay period"
          : "Review and approve timecards for your homes, across every open pay period"}
      >
        <Badge variant="outline" className="gap-2">
          <Clock className="w-3 h-3" />
          {visible.length} {countNoun}
        </Badge>
        {fStatus !== "rejected" && rejectedCount > 0 && (
          <Badge variant="outline" className="gap-2 bg-red-100 text-red-800 border-red-200 dark:bg-red-950 dark:text-red-300">
            <Undo2 className="w-3 h-3" />
            {rejectedCount} rejected, awaiting correction
          </Badge>
        )}
        {prevPeriodCount > 0 && (
          <Badge variant="outline" className="gap-2 bg-red-100 text-red-800 border-red-200 dark:bg-red-950 dark:text-red-300">
            <History className="w-3 h-3" />
            {prevPeriodCount} pending from a previous period
          </Badge>
        )}
        {noteCount > 0 && (
          <Badge variant="outline" className="gap-2 bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950 dark:text-amber-300">
            <FileText className="w-3 h-3" />
            {noteCount} with notes
          </Badge>
        )}
        {overtimeCount > 0 && (
          <Badge variant="outline" className="gap-2 bg-amber-100 text-amber-800 border-amber-200">
            <AlertTriangle className="w-3 h-3" />
            {overtimeCount} Overtime
          </Badge>
        )}
      </PageHeader>

      {/* Filters — the same five controls as /timesheets, in the same order and
          the same card, directly under the header and above the cards. */}
      <Card>
        <CardContent className="p-3 flex flex-wrap items-end gap-2">
          <div className="min-w-[150px]"><Label className="text-xs">LLC</Label>
            <Select value={fLlc} onValueChange={setFLlc}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All LLCs</SelectItem>{llcOptions.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="min-w-[150px]"><Label className="text-xs">Home</Label>
            <Select value={fHome} onValueChange={setFHome}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All homes</SelectItem>{homeOptions.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="min-w-[160px]"><Label className="text-xs">Caregiver</Label>
            <Input value={fCaregiver} onChange={e => setFCaregiver(e.target.value)} placeholder="Search name…" />
          </div>
          <div className="min-w-[150px]"><Label className="text-xs">Status</Label>
            <Select value={fStatus} onValueChange={setFStatus}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{STATUS_FILTERS.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" value={fFrom} onChange={e => setFFrom(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" value={fTo} onChange={e => setFTo(e.target.value)} /></div>
        </CardContent>
      </Card>

      {/* Say plainly that the counts above describe a NARROWED view, and give the
          one click back to the full queue. */}
      {!isLoading && filtersActive && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            Showing <b className="text-foreground">{visible.length}</b> of {rows.length} timecard{rows.length === 1 ? "" : "s"} in your queue.
          </span>
          <Button size="sm" variant="ghost" className="h-6 px-2" onClick={clearFilters}>
            <RotateCcw className="w-3 h-3 mr-1" />Clear filters
          </Button>
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
        </div>
      ) : visible.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-64">
          <CheckCircle className="w-12 h-12 text-green-500 mb-3" />
          <p className="text-lg font-semibold text-foreground">
            {filtersActive ? "Nothing matches these filters" : "All Caught Up!"}
          </p>
          <p className="text-sm text-muted-foreground">
            {filtersActive
              ? "No timecard in your queue matches the filters above."
              : `No timecards pending approval${seesAllHomes ? "" : " at your homes"} in any open pay period.`}
          </p>
          {filtersActive && (
            <Button size="sm" variant="outline" className="mt-3" onClick={clearFilters}>
              <RotateCcw className="w-3 h-3 mr-1" />Clear filters
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {visible.map((row) => {
            const tc = row.tc;
            const isPrev = row.periodKind === "previous";
            const busy = busyId === row.id;
            const hrs = hoursFor(tc);
            // Sent back and not corrected since. This card needs a different
            // shape: the reviewer has to see WHAT was said, BY WHOM and WHEN
            // before deciding, and its primary action is to reject it again —
            // which is what re-issues the caregiver a live correction link.
            const rejected = row.rejectionOutstanding;
            // The schedule board does not put this caregiver at this home on
            // this date, so the database will refuse the approval — see
            // lib/timecardBoardGuard.js. Approve is withheld here and the whole
            // sentence renders on the card, above the buttons.
            const boardBlocked = !!row.boardCheck?.blocked;
            return (
              <Card
                key={row.id}
                className={`hover:shadow-lg transition-shadow ${
                  rejected
                    ? "border-red-400 dark:border-red-700 bg-red-50/40 dark:bg-red-950/20"
                    : isPrev ? "border-red-300 dark:border-red-800" : ""
                }`}
              >
                <CardContent className="pt-6">
                  <div className="flex items-start justify-between gap-4 max-md:flex-col max-md:items-stretch">
                    <div className="flex-1 space-y-4 min-w-0">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 shrink-0 rounded-full bg-blue-100 flex items-center justify-center text-sm font-bold text-blue-700">
                          {(row.caregiverName || "?").substring(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => setPreviewRow(row)}
                              className="font-medium text-foreground text-left hover:underline focus:underline focus:outline-none"
                              title="Open the full timecard preview (no download)"
                            >
                              {row.caregiverName}
                            </button>
                            <DoubleShiftBadge tc={tc} />
                            {/* Rejected reads FIRST and loudest. Two wordings,
                                because the row can carry an outstanding
                                rejection while its status has already been put
                                back to 'pending' — both mean "sent back, not
                                corrected", and neither may be mistaken for a
                                normal pending card. */}
                            {rejected && (
                              <Badge variant="destructive" className="gap-1 font-bold">
                                <Undo2 className="w-3 h-3" />
                                {row.statusKey === "rejected" ? "Rejected" : "Rejected — awaiting correction"}
                              </Badge>
                            )}
                            {/* Rejected once, corrected and resubmitted since:
                                history, not an action item — muted, and it never
                                claims the card is still rejected. */}
                            {row.wasRejected && !rejected && (
                              <Badge variant="outline" className="gap-1 text-muted-foreground">
                                <History className="w-3 h-3" />Previously rejected
                              </Badge>
                            )}
                            {row.signatureName && (
                              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                                <PenLine className="w-3 h-3" />{row.signatureName}
                              </span>
                            )}
                            {/* FIX 4 — a free-text note (caregiver / dispute / self-report)
                                floats the card up and carries an amber bold badge. */}
                            {row.hasNote && (
                              <Badge className="gap-1 font-bold bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950 dark:text-amber-300">
                                <FileText className="w-3 h-3" />Note
                              </Badge>
                            )}
                            {/* A sleep disclosure is a COMPLIANCE item, not a comment —
                                its own distinct badge. */}
                            {row.hasSleep && (
                              <Badge className="gap-1 font-bold bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-950 dark:text-purple-300">
                                <Moon className="w-3 h-3" />Sleep disclosure
                              </Badge>
                            )}
                            {tc.overtime_hours > 0 && (
                              <Badge className="bg-amber-100 text-amber-800 border-amber-200 text-xs">
                                Overtime Approval Needed
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {row.homeName}{row.llcName ? ` · ${row.llcName}` : ""}
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                        <div>
                          <p className="text-muted-foreground">Work Date</p>
                          <p className="font-medium">{api.fmtDate(row.workDate)}</p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Pay Period</p>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="font-medium">
                              {row.period ? `${api.fmtDate(row.period.period_start)} – ${api.fmtDate(row.period.period_end)}` : "No pay period"}
                            </p>
                            {isPrev && (
                              <Badge className="bg-red-100 text-red-800 border-red-200 dark:bg-red-950 dark:text-red-300 text-[10px]">
                                Previous period
                              </Badge>
                            )}
                          </div>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Clock In / Out</p>
                          <p className="font-medium">
                            {api.fmtTime(tc.clock_in) || "—"} – {api.fmtTime(tc.clock_out) || "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Hours</p>
                          <p className="text-lg font-bold">{hrs == null ? "—" : `${hrs.toFixed(1)} hrs`}</p>
                        </div>
                      </div>

                      {/* What the office told the caregiver, who said it and
                          when. Without this a reviewer cannot tell whether to
                          send the card back for the same reason a second time. */}
                      {row.wasRejected && (
                        <div className={`p-3 rounded-lg border ${
                          rejected
                            ? "bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900"
                            : "bg-muted/50 border-border"
                        }`}>
                          <p className={`text-sm font-medium ${rejected ? "text-red-900 dark:text-red-200" : "text-foreground"}`}>
                            {rejected ? "Rejected — caregiver has not resubmitted" : "Previously rejected — corrected and resubmitted since"}
                          </p>
                          {row.rejectionNote && (
                            <p className={`text-sm whitespace-pre-wrap ${rejected ? "text-red-800 dark:text-red-300" : "text-muted-foreground"}`}>
                              {row.rejectionNote}
                            </p>
                          )}
                          <p className="text-xs text-muted-foreground mt-1">
                            {row.rejectedByName ? `By ${row.rejectedByName}` : "By the office"}
                            {row.rejectedAt ? ` · ${api.fmtDateTime(row.rejectedAt)}` : ""}
                          </p>
                        </div>
                      )}

                      {/* Above the caregiver's own note, because it decides
                          whether this card can be approved at all. */}
                      {boardBlocked && <BoardBlockNotice boardCheck={row.boardCheck} />}

                      {tc.caregiver_note && (
                        <div className="bg-blue-50 dark:bg-blue-950/30 p-3 rounded-lg border border-blue-200 dark:border-blue-900">
                          <p className="text-sm font-medium text-blue-900 dark:text-blue-200">Caregiver note</p>
                          <p className="text-sm text-blue-800 dark:text-blue-300">{tc.caregiver_note}</p>
                        </div>
                      )}
                    </div>

                    {/* FIX 1 — the full Timesheets action set: View, Approve, Reject,
                        Edit, and the timecard document (signed PDF). */}
                    <div className="flex flex-col gap-2 max-md:grid max-md:grid-cols-2">
                      <Button size="sm" variant="outline" onClick={() => setPreviewRow(row)} title="Preview the full timecard on screen (no download)">
                        <Eye className="w-4 h-4 mr-1" />View
                      </Button>
                      {/* On a card that was sent back and never corrected, REJECT
                          AGAIN is the primary action, so it sits first: the
                          original correction link has long expired, and re-running
                          the unchanged reject flow (lib/timecardReject) is what
                          issues the caregiver a fresh one. Approve stays available
                          either way — the order changes, the actions do not. */}
                      {rejected && (
                        <Button
                          size="sm" variant="destructive" onClick={() => openRejectFor(row.id)} disabled={busy}
                          title="Reject again and send the caregiver a fresh correction link"
                        >
                          <Undo2 className="w-4 h-4 mr-1" />Reject Again
                        </Button>
                      )}
                      {/* Reject stays available on a blocked card — it is one of
                          the two resolutions the message names. Only Approve is
                          withheld. */}
                      <Button
                        size="sm" onClick={() => handleApprove(row)}
                        disabled={busy || boardBlocked}
                        title={boardBlocked ? row.boardCheck.message : undefined}
                        className="bg-green-600 hover:bg-green-700"
                      >
                        <CheckCircle className="w-4 h-4 mr-1" />Approve
                      </Button>
                      {!rejected && (
                        <Button size="sm" variant="destructive" onClick={() => openRejectFor(row.id)} disabled={busy}>
                          <XCircle className="w-4 h-4 mr-1" />
                          {row.wasRejected ? "Reject Again" : "Reject"}
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => setEditRow(row)}>
                        <PenLine className="w-4 h-4 mr-1" />Edit
                      </Button>
                      {/* Bonus / deduction against this caregiver's NET payout.
                          Gated on canCreatePayrollAdjustment, NOT canViewPayRates:
                          an adjustment amount is an EXPENSE (a Lyft ride, a TB
                          test), not a wage, and the Home Director / Team Lead is
                          the one who knows SSC paid it. They still see no rate,
                          gross or net anywhere. canAdjustRow also home-scopes it,
                          belt-and-braces — this queue's rows are already scoped. */}
                      {canAdjustRow(row) && (
                        <Button
                          size="sm" variant="outline" onClick={() => setAdjRow(row)}
                          title="Add a bonus or deduction to this caregiver's payout"
                          aria-label={`Add a payroll adjustment for ${row.caregiverName}`}
                        >
                          <Wallet className="w-4 h-4 mr-1" />Adjustment
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => downloadDaily(row)} disabled={dlDaily.has(tc.id)} title="Download the signed daily timecard PDF">
                        {dlDaily.has(tc.id) ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <FileDown className="w-4 h-4 mr-1" />}
                        PDF
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* FIX 2 — inline preview drawer, shared with Timesheets: full signed
          timecard on screen, zero downloads. */}
      <TimesheetDrawer
        row={previewRow}
        onClose={() => setPreviewRow(null)}
        onApprove={(id) => { const r = rows.find((x) => x.id === id); setPreviewRow(null); if (r) handleApprove(r); }}
        onReject={(id) => { setPreviewRow(null); openRejectFor(id); }}
        onDownloadDaily={downloadDaily}
        dlDaily={dlDaily}
      />
      {editRow && <TimecardDetailModal row={editRow} onClose={() => setEditRow(null)} onSaved={() => { setEditRow(null); refetch(); }} />}
      {adjRow && canAdjustRow(adjRow) && (
        <PayrollAdjustmentDialog
          row={adjRow}
          onClose={() => setAdjRow(null)}
          onSaved={() => {
            setAdjRow(null);
            // Refresh the outstanding list so a second dialog open shows the new row.
            qc.invalidateQueries({ queryKey: ["adjustment-outstanding"] });
          }}
        />
      )}
      <RejectTimecardDialog
        row={rejectRow}
        open={!!rejectRow}
        submitting={rejecting}
        onClose={() => { if (!rejecting) setRejectRow(null); }}
        onConfirm={submitReject}
      />
    </TimecardApprovalGuard>
  );
}
