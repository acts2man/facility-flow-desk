import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Clock, AlertTriangle, CheckCircle, XCircle, PenLine, History } from "lucide-react";
import * as api from "@/lib/timesheetsData";
import { classifyPeriod } from "@/lib/payPeriodClassify";
import { todayLA } from "@/lib/dateLA";
import DoubleShiftBadge from "@/components/workforce/DoubleShiftBadge";

// FIX 2 — the pending queue must span ALL open pay periods, never just the one a
// user happens to be viewing. A caregiver-signed card carries status='pending'
// (there is no 'submitted' status in this DB — the old query matched nothing,
// which is exactly why four signed cards read as "0 Pending / All Caught Up").
// We query every unapproved status across every date, then tag each row with the
// pay period its work_date falls in so a straggler from a prior period is
// impossible to miss.
const PENDING_STATUSES = ["pending", "submitted"];

// Hours from the clocked span (Pacific wall-clock, DST-safe, overnight-aware).
function hoursFor(tc) {
  const min = api.wallSpanMinutes(tc.clock_in, tc.clock_out);
  return min == null ? null : min / 60;
}

async function loadPendingApprovals() {
  const [timecards, staff, facilities, llcSenders, payPeriods] = await Promise.all([
    base44.entities.Timecard.filter({ status: { $in: PENDING_STATUSES } }, "-work_date", 5000),
    base44.entities.Staff.list("first_name", 3000),
    base44.entities.Facility.list("display_name", 2000),
    base44.entities.LlcSender.list("llc_id", 500),
    api.getPayPeriods(),
  ]);

  const staffById = {};
  (staff || []).forEach((s) => {
    staffById[s.id] = `${s.first_name || ""} ${s.last_name || ""}`.trim() || s.email || "(unknown)";
  });
  const facById = {};
  (facilities || []).forEach((f) => { facById[f.id] = f; });
  const llcNameById = {};
  (llcSenders || []).forEach((l) => { if (l.llc_id && l.display_name) llcNameById[l.llc_id] = l.display_name; });

  const periods = (payPeriods || []).slice().sort((a, b) => String(a.period_start).localeCompare(String(b.period_start)));
  const periodFor = (workDate) =>
    periods.find((p) => p.period_start <= workDate && p.period_end >= workDate) || null;

  const rows = (timecards || []).map((tc) => {
    const fac = facById[tc.facility_id] || {};
    const period = periodFor(tc.work_date);
    const kind = period ? classifyPeriod(period) : (tc.work_date && tc.work_date < todayLA() ? "previous" : null);
    return {
      tc,
      id: tc.id,
      caregiverName: tc.staff_id ? (staffById[tc.staff_id] || "(unknown)") : "(unassigned)",
      homeName: fac.display_name || "(home)",
      llcName: llcNameById[fac.llc_id] || null,
      workDate: tc.work_date,
      period,
      periodKind: kind, // 'current' | 'previous' | 'next' | null
      hours: hoursFor(tc),
      signatureName: tc.signature_name || null,
    };
  });

  // Overdue stragglers (a previous, closed period) sort to the very top, then
  // newest work_date first.
  rows.sort((a, b) => {
    const ap = a.periodKind === "previous" ? 0 : 1;
    const bp = b.periodKind === "previous" ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return String(b.workDate).localeCompare(String(a.workDate));
  });
  return rows;
}

export default function TimecardApproval() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["timecard_approval_pending"],
    queryFn: loadPendingApprovals,
  });

  const [busyId, setBusyId] = useState(null);
  const refetch = () => qc.invalidateQueries({ queryKey: ["timecard_approval_pending"] });

  const prevPeriodCount = useMemo(() => rows.filter((r) => r.periodKind === "previous").length, [rows]);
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

  const handleDeny = async (row) => {
    const reason = prompt("Enter denial reason:");
    if (!reason) return;
    setBusyId(row.id);
    try {
      await base44.entities.Timecard.update(row.id, { status: "rejected", denied_reason: reason });
      toast({ title: "Denied", description: `${row.caregiverName} · ${api.fmtDate(row.workDate)}` });
      refetch();
    } catch (error) {
      toast({ title: "Could not deny", description: String(error?.message || error), variant: "destructive" });
    } finally { setBusyId(null); }
  };

  return (
    <PayrollAccessGuard requireAction="write">
      <PageHeader
        title="Timecard Approval"
        description="Review and approve caregiver timecards across every open pay period"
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
          <p className="text-sm text-muted-foreground">No timecards pending approval in any open pay period.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {rows.map((row) => {
            const tc = row.tc;
            const isPrev = row.periodKind === "previous";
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
                            <p className="font-medium text-foreground">{row.caregiverName}</p>
                            <DoubleShiftBadge tc={tc} />
                            {row.signatureName && (
                              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                                <PenLine className="w-3 h-3" />{row.signatureName}
                              </span>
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
                          <p className="text-lg font-bold">{row.hours == null ? "—" : `${row.hours.toFixed(1)} hrs`}</p>
                        </div>
                      </div>

                      {tc.caregiver_note && (
                        <div className="bg-blue-50 dark:bg-blue-950/30 p-3 rounded-lg border border-blue-200 dark:border-blue-900">
                          <p className="text-sm font-medium text-blue-900 dark:text-blue-200">Notes</p>
                          <p className="text-sm text-blue-800 dark:text-blue-300">{tc.caregiver_note}</p>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col gap-2">
                      <Button size="sm" onClick={() => handleApprove(row)} disabled={busyId === row.id} className="bg-green-600 hover:bg-green-700">
                        <CheckCircle className="w-4 h-4 mr-1" />
                        Approve
                      </Button>
                      <Button size="sm" variant="destructive" onClick={() => handleDeny(row)} disabled={busyId === row.id}>
                        <XCircle className="w-4 h-4 mr-1" />
                        Deny
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </PayrollAccessGuard>
  );
}
