import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Clock, CheckCircle, CheckCircle2, XCircle, History, PenLine, Loader2 } from "lucide-react";
import * as api from "@/lib/timesheetsData";
import { rejectTimecard } from "@/lib/timecardReject";
import RejectTimecardDialog from "@/components/timesheets/RejectTimecardDialog";
import DoubleShiftBadge from "@/components/workforce/DoubleShiftBadge";
import { todayLA } from "@/lib/dateLA";

// A pay period label, e.g. "Jul 11 – Jul 24, 2026".
function periodLabel(p) {
  return p ? `${api.fmtDate(p.period_start)} – ${api.fmtDate(p.period_end)}` : "No pay period";
}

export default function TimecardApproval() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  // ALL pending timecards, across EVERY pay period — never scoped to one period,
  // so a caregiver-signed card left pending in a prior period can never hide.
  const { data, isLoading } = useQuery({
    queryKey: ["pending_approvals"],
    queryFn: api.loadPendingApprovals,
  });
  const rows = data?.rows || [];
  const periods = data?.periods || [];

  // Reference period = the pay period covering today. Pending cards whose period
  // differs are flagged so a reviewer working the current period still sees them.
  const currentPeriod = useMemo(() => api.pickDefaultPeriod(periods, todayLA()), [periods]);
  const currentStart = currentPeriod?.period_start || null;

  const isOutside = (r) => !!(currentStart && (!r.period || r.period.period_start !== currentStart));
  const isPrior = (r) => !!(currentStart && r.workDate && r.workDate < currentStart);

  const outsideCount = useMemo(() => rows.filter(isOutside).length, [rows, currentStart]);
  const priorCount = useMemo(() => rows.filter(isPrior).length, [rows, currentStart]);

  const refetch = () => qc.invalidateQueries({ queryKey: ["pending_approvals"] });

  // Approve — stamps approved_by/approved_at via the shared data-layer helper.
  const [busyId, setBusyId] = useState(null);
  const approve = async (r) => {
    setBusyId(r.id);
    try {
      await api.setTimecardStatus(r.id, "approved", user);
      toast({ title: "Approved", description: `${r.caregiverName} · ${api.fmtDate(r.workDate)}` });
      refetch();
    } catch (e) {
      toast({ title: "Approve failed", description: String(e?.message || e), variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  };

  // Reject — reuses the Timesheets reject flow (required comment → rejection +
  // caregiver email + follow-up task). Never invents a bespoke "denied" status.
  const [rejectRow, setRejectRow] = useState(null);
  const [rejecting, setRejecting] = useState(false);
  const submitReject = async (comment) => {
    if (!rejectRow) return;
    setRejecting(true);
    try {
      const res = await rejectTimecard({ tc: rejectRow.tc, row: rejectRow, comment, user });
      toast({
        title: "Timesheet rejected",
        description: res.emailed
          ? "Caregiver emailed and a follow-up task was created."
          : "No email on file — caregiver not notified. Follow-up task created (flagged NO EMAIL).",
      });
      setRejectRow(null);
      refetch();
    } catch (e) {
      toast({ title: "Reject failed", description: String(e?.message || e), variant: "destructive" });
    } finally {
      setRejecting(false);
    }
  };

  return (
    <PayrollAccessGuard requireAction="write">
      <PageHeader
        title="Timecard Approval"
        description="Review and approve caregiver timecards awaiting approval — across every open pay period."
      >
        <Badge variant="outline" className="gap-2">
          <Clock className="w-3 h-3" />
          {rows.length} Pending
        </Badge>
        {outsideCount > 0 && (
          <Badge
            variant="outline"
            className="gap-2 bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950 dark:text-amber-300"
          >
            <History className="w-3 h-3" />
            {priorCount === outsideCount
              ? `${outsideCount} pending from a previous period`
              : `${outsideCount} pending from another period`}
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
          <p className="text-sm text-muted-foreground">No timecards pending approval in any pay period.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {currentPeriod && (
            <p className="text-sm text-muted-foreground">
              Current pay period:{" "}
              <span className="font-medium text-foreground">{periodLabel(currentPeriod)}</span>. Pending timecards
              from every period are listed below, each labeled with the period it belongs to.
            </p>
          )}

          {rows.map((r) => {
            const outside = isOutside(r);
            return (
              <Card
                key={r.id}
                className={`hover:shadow-lg transition-shadow ${outside ? "border-amber-300 dark:border-amber-800" : ""}`}
              >
                <CardContent className="pt-6">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 space-y-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-blue-100 dark:bg-blue-950 flex items-center justify-center text-sm font-bold text-blue-700 dark:text-blue-300">
                          {(r.caregiverName || "?").substring(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="font-medium text-foreground">{r.caregiverName}</p>
                            <DoubleShiftBadge tc={r.tc} />
                          </div>
                          <p className="text-sm text-muted-foreground">
                            {r.homeName}
                            {r.llcName ? ` · ${r.llcName}` : ""}
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                        <div>
                          <p className="text-muted-foreground">Work date</p>
                          <p className="font-medium">{api.fmtDate(r.workDate)}</p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Pay period</p>
                          <p className="font-medium flex items-center gap-1.5 flex-wrap">
                            {periodLabel(r.period)}
                            {outside && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-200 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800">
                                <History className="w-2.5 h-2.5" />
                                {isPrior(r) ? "Previous period" : "Other period"}
                              </span>
                            )}
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Clock in / out</p>
                          <p className="font-medium">{api.submittedSpan(r)}</p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Signature</p>
                          <p className="font-medium flex items-center gap-1">
                            {r.signatureName ? (
                              <>
                                <PenLine className="w-3.5 h-3.5 text-muted-foreground" />
                                {r.signatureName}
                              </>
                            ) : (
                              <span className="text-muted-foreground">Not signed</span>
                            )}
                          </p>
                        </div>
                      </div>

                      {r.tc?.caregiver_note && (
                        <div className="bg-blue-50 dark:bg-blue-950/40 p-3 rounded-lg border border-blue-200 dark:border-blue-900">
                          <p className="text-sm font-medium text-blue-900 dark:text-blue-200">Caregiver note</p>
                          <p className="text-sm text-blue-800 dark:text-blue-300">{r.tc.caregiver_note}</p>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col gap-2">
                      <Button
                        size="sm"
                        onClick={() => approve(r)}
                        disabled={busyId === r.id}
                        className="bg-green-600 hover:bg-green-700"
                      >
                        {busyId === r.id ? (
                          <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-4 h-4 mr-1" />
                        )}
                        Approve
                      </Button>
                      <Button size="sm" variant="destructive" onClick={() => setRejectRow(r)} disabled={busyId === r.id}>
                        <XCircle className="w-4 h-4 mr-1" />
                        Reject
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <RejectTimecardDialog
        row={rejectRow}
        open={!!rejectRow}
        submitting={rejecting}
        onClose={() => {
          if (!rejecting) setRejectRow(null);
        }}
        onConfirm={submitReject}
      />
    </PayrollAccessGuard>
  );
}
