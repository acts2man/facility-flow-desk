import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Loader2, Search, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/PageHeader";
import CheckRow from "@/components/insurancecheck/CheckRow";
import SpotCheckDialog from "@/components/insurancecheck/SpotCheckDialog";
import PcpFollowupsPanel from "@/components/insurancecheck/PcpFollowupsPanel";
import { useWeeklyInsuranceCheckVisibility } from "@/hooks/useWeeklyInsuranceCheckVisibility";
import {
  STATUS_FILTERS, worklistCounts, filterWorklist, worklistWeek, explainCheckError,
} from "@/lib/weeklyInsuranceCheck";
import {
  fetchWorklist, fetchWeekChecks, fetchUserNames, fetchIsSpotChecker, fetchLapseDates,
} from "@/lib/weeklyInsuranceCheckApi";

// ── Weekly Anthem Insurance Check (/weekly-insurance-check) ──────────────────
// Every resident in scope is checked on the Anthem portal once per week
// (Monday–Sunday, Pacific; due Friday) with a screenshot as proof.
//
// Who is listed, the week, the due date and each row's status all come from
// public.get_weekly_insurance_worklist(); nothing about the week is worked out
// in the browser. Saving uploads the screenshot to the private bucket
// insurance-check-proofs, then calls record_weekly_insurance_check(), which
// re-checks role, scope, screenshot and the one-check-per-week rule.
//
// "Verified active" needs the required checklist and a PCP answer; a PCP that
// does not match or can't be verified raises a Resident Services task in the
// database (see 20261023160843_weekly_insurance_check_checklist_pcp.sql). Open
// PCP follow-ups are listed above the worklist (PcpFollowupsPanel).
//
// "Lapsed" saves the lapse start date: it reuses the resident's open
// coverage_lapse_event or creates one (paused_billing false), then records the
// check linked to it. No billing profile is touched; pausing billing stays on
// the Insurance tab's Mark Coverage Lapsed dialog (LAPSED_NOTE).
//
// ACCESS: Layout refuses roles outside canRecordWeeklyInsuranceCheck. During
// launch the page is also hidden behind app_config
// 'weekly_insurance_check_visible_to' (see src/lib/weeklyInsuranceCheck.js).

function NotAvailable() {
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <ShieldCheck className="mx-auto mb-3 w-10 h-10 text-muted-foreground" />
      <h1 className="text-lg font-semibold">Not available yet</h1>
      <p className="mt-1 text-sm text-muted-foreground">The Weekly Insurance Check isn&apos;t open to your login yet.</p>
    </div>
  );
}

export default function WeeklyInsuranceCheck() {
  const { visible, isLoading: visibilityLoading } = useWeeklyInsuranceCheckVisibility();
  const qc = useQueryClient();
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");

  const worklistQuery = useQuery({
    queryKey: ["weekly-insurance-worklist"],
    queryFn: fetchWorklist,
    enabled: visible,
  });
  const rows = worklistQuery.data || [];
  const week = worklistWeek(rows);

  const checksQuery = useQuery({
    queryKey: ["weekly-insurance-checks", week?.weekStart],
    queryFn: () => fetchWeekChecks(week.weekStart),
    enabled: visible && !!week?.weekStart,
  });
  const checks = checksQuery.data || [];

  const namesQuery = useQuery({
    queryKey: ["weekly-insurance-names", checks.map((c) => c.checked_by).sort().join(",")],
    queryFn: () => fetchUserNames(checks.map((c) => c.checked_by)),
    enabled: visible && checks.length > 0,
  });

  const lapseIds = checks.map((c) => c.lapse_event_id).filter(Boolean).sort();
  const lapseDatesQuery = useQuery({
    queryKey: ["weekly-insurance-lapse-dates", lapseIds.join(",")],
    queryFn: () => fetchLapseDates(lapseIds),
    enabled: visible && lapseIds.length > 0,
  });

  const spotCheckerQuery = useQuery({
    queryKey: ["weekly-insurance-spot-checker"],
    queryFn: fetchIsSpotChecker,
    enabled: visible,
  });

  // This week's check to show on each row: the counting one for done rows,
  // otherwise the resident's latest (checks arrive newest first).
  const checkFor = useMemo(() => {
    const byId = new Map(checks.map((c) => [c.id, c]));
    const latest = new Map();
    for (const c of checks) if (!latest.has(c.resident_id)) latest.set(c.resident_id, c);
    return (row) => (row.week_check_id && byId.get(row.week_check_id)) || latest.get(row.resident_id) || null;
  }, [checks]);

  const counts = worklistCounts(rows);
  const shown = filterWorklist(rows, { status, search });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["weekly-insurance-worklist"] });
    qc.invalidateQueries({ queryKey: ["weekly-insurance-checks"] });
    qc.invalidateQueries({ queryKey: ["weekly-insurance-pcp-followups"] });
  };

  if (visibilityLoading) {
    return <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading...</div>;
  }
  if (!visible) return <NotAvailable />;

  const overdue = !!week?.overdue && counts.open > 0;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Weekly Insurance Check"
        description="Check each resident on the Anthem portal and attach a screenshot. One check per resident per week."
      >
        {spotCheckerQuery.data === true && <SpotCheckDialog weekStart={week?.weekStart} onChanged={refresh} />}
      </PageHeader>

      {worklistQuery.isLoading && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading this week&apos;s list...</div>
      )}
      {worklistQuery.error && (
        <p className="text-sm text-red-600">{explainCheckError(worklistQuery.error)}</p>
      )}

      {week && (
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 rounded-lg border bg-card p-4">
          <div className="text-2xl font-semibold" data-testid="wic-counter">{counts.done} of {counts.total} done</div>
          <div className={overdue ? "font-medium text-red-600" : "text-muted-foreground"} data-testid="wic-due">
            {overdue ? "Overdue: was due " : "Due "}{format(parseISO(week.dueDate), "EEEE, MMM d")}
          </div>
          <div className="text-sm text-muted-foreground">
            Week of {format(parseISO(week.weekStart), "MMM d")} · {counts.unable} unable to verify · {counts.reopened} reopened
          </div>
        </div>
      )}

      <PcpFollowupsPanel />

      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-2 top-2.5 w-4 h-4 text-muted-foreground" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search resident, home or Medi-Cal #" className="pl-8" />
          </div>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by status">
            {STATUS_FILTERS.map((f) => (
              <Button
                key={f.value}
                type="button"
                size="sm"
                variant={status === f.value ? "default" : "outline"}
                onClick={() => setStatus(f.value)}
              >
                {f.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      {rows.length > 0 && shown.length === 0 && (
        <p className="text-sm text-muted-foreground">No residents match.</p>
      )}

      <div className="space-y-2">
        {shown.map((row) => (
          <CheckRow
            key={row.resident_id}
            row={row}
            check={checkFor(row)}
            names={namesQuery.data}
            lapseDates={lapseDatesQuery.data}
            onSaved={refresh}
          />
        ))}
      </div>
    </div>
  );
}
