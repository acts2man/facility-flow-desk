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
import {
  Clock, AlertTriangle, CheckCircle, XCircle, PenLine, History,
  Eye, FileDown, Loader2, FileText, Moon, Wallet,
} from "lucide-react";
import * as api from "@/lib/timesheetsData";
import { rejectTimecard } from "@/lib/timecardReject";
import RejectTimecardDialog from "@/components/timesheets/RejectTimecardDialog";
import TimecardDetailModal from "@/components/timesheets/TimecardDetailModal";
import { TimesheetDrawer } from "@/components/timesheets/timesheetView";
import DoubleShiftBadge from "@/components/workforce/DoubleShiftBadge";
import PayrollAdjustmentDialog from "@/components/workforce/PayrollAdjustmentDialog";

// Hours from the clocked span (Pacific wall-clock, DST-safe, overnight-aware).
function hoursFor(tc) {
  const min = api.wallSpanMinutes(tc.clock_in, tc.clock_out);
  return min == null ? null : min / 60;
}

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

  // The home set is part of the cache key — a scoped viewer must never read a
  // wider viewer's cached queue out of the query cache.
  const homeKey = allowedFacilityIds === null ? "all" : [...allowedFacilityIds].sort().join(",");

  const { data: fetchedRows = [], isLoading: isFetching } = useQuery({
    queryKey: ["timecard_approval_pending", homeKey],
    queryFn: () => api.loadPendingApprovals({ facilityIds: allowedFacilityIds }),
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

  const [busyId, setBusyId] = useState(null);
  const [previewRow, setPreviewRow] = useState(null); // read-only preview drawer
  const [editRow, setEditRow] = useState(null);       // audited view/edit modal
  const [rejectRow, setRejectRow] = useState(null);   // reject-with-comment dialog
  const [rejecting, setRejecting] = useState(false);
  const [adjRow, setAdjRow] = useState(null);         // payroll adjustment dialog
  const [dlDaily, setDlDaily] = useState(() => new Set()); // by timecard id

  const prevPeriodCount = useMemo(() => rows.filter((r) => r.periodKind === "previous").length, [rows]);
  const noteCount = useMemo(() => rows.filter((r) => r.hasNote || r.hasSleep).length, [rows]);
  const overtimeCount = useMemo(() => rows.filter((r) => r.tc.overtime_hours > 0).length, [rows]);

  const handleApprove = async (row) => {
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
          {rows.length} Pending
        </Badge>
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

      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-64">
          <CheckCircle className="w-12 h-12 text-green-500 mb-3" />
          <p className="text-lg font-semibold text-foreground">All Caught Up!</p>
          <p className="text-sm text-muted-foreground">
            No timecards pending approval{seesAllHomes ? "" : " at your homes"} in any open pay period.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {rows.map((row) => {
            const tc = row.tc;
            const isPrev = row.periodKind === "previous";
            const busy = busyId === row.id;
            const hrs = hoursFor(tc);
            return (
              <Card key={row.id} className={`hover:shadow-lg transition-shadow ${isPrev ? "border-red-300 dark:border-red-800" : ""}`}>
                <CardContent className="pt-6">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 space-y-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center text-sm font-bold text-blue-700">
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

                      {tc.caregiver_note && (
                        <div className="bg-blue-50 dark:bg-blue-950/30 p-3 rounded-lg border border-blue-200 dark:border-blue-900">
                          <p className="text-sm font-medium text-blue-900 dark:text-blue-200">Caregiver note</p>
                          <p className="text-sm text-blue-800 dark:text-blue-300">{tc.caregiver_note}</p>
                        </div>
                      )}
                    </div>

                    {/* FIX 1 — the full Timesheets action set: View, Approve, Reject,
                        Edit, and the timecard document (signed PDF). */}
                    <div className="flex flex-col gap-2">
                      <Button size="sm" variant="outline" onClick={() => setPreviewRow(row)} title="Preview the full timecard on screen (no download)">
                        <Eye className="w-4 h-4 mr-1" />View
                      </Button>
                      <Button size="sm" onClick={() => handleApprove(row)} disabled={busy} className="bg-green-600 hover:bg-green-700">
                        <CheckCircle className="w-4 h-4 mr-1" />Approve
                      </Button>
                      <Button size="sm" variant="destructive" onClick={() => openRejectFor(row.id)} disabled={busy}>
                        <XCircle className="w-4 h-4 mr-1" />Reject
                      </Button>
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
