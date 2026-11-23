import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { BILLING_PROFILE_OPERATIONAL_KEY } from "@/lib/billingProfileOperational";
import { fetchOperationalBillingProfiles } from "@/lib/billingProfileOperationalApi";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, AlertTriangle, AlertCircle, Wrench } from "lucide-react";
import QueuedInvoiceFlush from "@/components/invoice/QueuedInvoiceFlush";
import AutomationHealthMonitor from "@/components/system/AutomationHealthMonitor";
import BillingAlertsSection from "@/components/system/BillingAlertsSection";
import PayPortalClientErrors from "@/components/system/PayPortalClientErrors";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import PageHeader from "@/components/PageHeader";
import { calcRecuperativeStatus, calcRecuperativeDays, RECUPERATIVE_STATUS_LABELS } from "@/lib/recuperative";
import { format } from "date-fns";
import { useToast } from "@/components/ui/use-toast";
import {
  OPERATIONS_ROLE,
  rolesForFromAssignments,
  operationsRoutingHealth,
  operationsRoutingMessage,
} from "@/lib/taskErrorFound";
import {
  configMapFromRows,
  taskRoutingHealth,
  taskRoutingIssueMessage,
} from "@/lib/taskDepartments";

function IssueRow({ level, title, detail, onFix }) {
  const colors = {
    error:   "border-l-red-500   bg-red-50",
    warning: "border-l-amber-500 bg-amber-50",
    info:    "border-l-blue-500  bg-blue-50",
  };
  const iconColors = { error: "text-red-500", warning: "text-amber-500", info: "text-blue-500" };
  const Icon = level === "error" ? AlertCircle : AlertTriangle;
  return (
    <div className={`border-l-4 rounded-r-lg px-4 py-3 flex items-start gap-3 ${colors[level]}`}>
      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconColors[level]}`} />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {detail && <p className="text-xs text-muted-foreground mt-0.5">{detail}</p>}
      </div>
      {onFix && (
        <Button size="sm" variant="outline" className="shrink-0 h-7 text-xs gap-1" onClick={onFix}>
          <Wrench className="w-3 h-3" />Fix
        </Button>
      )}
    </div>
  );
}

function HealthSection({ title, issues, emptyMessage }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          {issues.length === 0
            ? <ShieldCheck className="w-4 h-4 text-emerald-500" />
            : <AlertTriangle className="w-4 h-4 text-amber-500" />}
          {title}
          {issues.length > 0 && (
            <Badge className="ml-auto bg-red-100 text-red-700 border-0">{issues.length}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {issues.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-2">{emptyMessage}</p>
        ) : (
          <div className="space-y-2">
            {issues.map((issue, i) => (
              <IssueRow key={i} level={issue.level} title={issue.title} detail={issue.detail} onFix={issue.onFix} />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function SystemHealth() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [fixDialogData, setFixDialogData] = useState(null); // single fix
  const [fixAllOpen, setFixAllOpen] = useState(false);

  const { data: residents = [] }       = useQuery({ queryKey: ["residents", "all"],            queryFn: () => base44.entities.Resident.list() });
  const { data: assignments = [] }     = useQuery({ queryKey: ["assignments"],          queryFn: () => base44.entities.Assignment.list() });
  const { data: beds = [] }            = useQuery({ queryKey: ["all-beds"],             queryFn: () => base44.entities.Bed.list() });
  const { data: rooms = [] }           = useQuery({ queryKey: ["all-rooms"],            queryFn: () => base44.entities.Room.list() });
  const { data: facilities = [] }      = useQuery({ queryKey: ["facilities"],           queryFn: () => base44.entities.Facility.list() });
  // Limited-data view, not the base table -- see src/lib/billingProfileOperational.js.
  const { data: billingProfiles = [] } = useQuery({ queryKey: BILLING_PROFILE_OPERATIONAL_KEY, queryFn: fetchOperationalBillingProfiles });
  const { data: timeLogs = [] }        = useQuery({ queryKey: ["all-timelogs"],         queryFn: () => base44.entities.TimeLog.list("-clock_in_time") });
  // Error Found routing: the same two reads the Tasks page routes off.
  const { data: activeUsers = [] }     = useQuery({ queryKey: ["active-users"],          queryFn: () => base44.entities.User.filter({ is_active: true }) });
  const { data: functionalAssignments = [] } = useQuery({ queryKey: ["functional-assignments"], queryFn: () => base44.entities.FunctionalAssignment.list() });
  // Department / insurance task routing: the app_config seats the Tasks page
  // resolves against (src/lib/taskDepartments.js).
  const { data: appConfigRows = [] }   = useQuery({ queryKey: ["app-config"],            queryFn: () => base44.entities.AppConfig.list() });
  // MasterCare billing profiles with NO Anthem policy on file. They are
  // excluded from the monthly verification on purpose (nothing to verify
  // against) and listed here so the missing policy gets entered.
  const { data: mastercareNoAnthem = [] } = useQuery({
    queryKey: ["insurance-verification-targets", "no-anthem"],
    queryFn: async () => {
      try {
        const rows = await base44.entities.VInsuranceVerificationTargets.filter({ has_anthem: false });
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
  });

  // Every routing seat must name an active user. An unset or inactive seat
  // sends new tasks to the platform owner — never dropped, always flagged.
  const taskRoutingIssues = useMemo(() => {
    const config = configMapFromRows(Array.isArray(appConfigRows) ? appConfigRows : []);
    return taskRoutingHealth({ config, users: Array.isArray(activeUsers) ? activeUsers : [] })
      .filter((r) => r.status !== "ok")
      .map((r) => ({
        level: r.status === "unconfigured" ? "error" : "warning",
        title: r.status === "unconfigured"
          ? `${r.label} has no ${r.seat}`
          : `${r.label}: ${r.seat} is not an active user`,
        detail: taskRoutingIssueMessage(r),
      }));
  }, [appConfigRows, activeUsers]);

  const anthemDataQuality = useMemo(
    () => (Array.isArray(mastercareNoAnthem) ? mastercareNoAnthem : []).map((v) => ({
      level: "warning",
      title: `${v.resident_name || "Resident"} — ${v.payer_alias || "MasterCare"} profile with no Anthem policy on file`,
      detail: "No insurance policy in status active or renewed named Anthem Blue Cross (Medi-Cal). This profile gets no monthly verification task until one is entered on the resident's Insurance tab.",
    })),
    [mastercareNoAnthem],
  );

  // Healthy = EXACTLY ONE active holder of the operations token. Zero means
  // reports fall back to the platform owner; two or more means everyone is
  // alerted but nobody owns it. Same predicate as the Tasks page banner.
  const routingIssues = useMemo(() => {
    const rolesFor = rolesForFromAssignments(Array.isArray(functionalAssignments) ? functionalAssignments : []);
    const health = operationsRoutingHealth(Array.isArray(activeUsers) ? activeUsers : [], rolesFor);
    const message = operationsRoutingMessage(
      health,
      (u) => `${u?.first_name || ""} ${u?.last_name || ""}`.trim() || u?.email || u?.id,
    );
    if (!message) return [];
    return [{
      level: health.status === "unassigned" ? "error" : "warning",
      title: health.status === "unassigned"
        ? `Possible corrections have no Operations recipient`
        : `Possible-correction routing has ${health.holders.length} owners`,
      detail: message,
    }];
  }, [activeUsers, functionalAssignments]);

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const bedMap      = useMemo(() => Object.fromEntries(beds.map(b => [b.id, b])),      [beds]);
  const roomMap     = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])),     [rooms]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  // ── 1. Residents with active assignment but orphaned facility ────────────
  const orphanedFacility = useMemo(() => {
    return assignments
      .filter(a => a.status === "active")
      .filter(a => {
        const bed  = bedMap[a.bed_id];
        const room = bed ? roomMap[bed.room_id] : null;
        return !room || !facilityMap[room.facility_id];
      })
      .map(a => {
        const r = residentMap[a.resident_id];
        return {
          level: "error",
          title: `${r ? `${r.first_name} ${r.last_name}` : "Unknown resident"} — no facility found`,
          detail: `Assignment ID: ${a.id} · Bed ID: ${a.bed_id}`,
        };
      });
  }, [assignments, bedMap, roomMap, facilityMap, residentMap]);

  // ── 2a. Residents with multiple active assignments ───────────────────────
  const conflictingResidents = useMemo(() => {
    const activeByResident = {};
    assignments.filter(a => a.status === "active").forEach(a => {
      if (!activeByResident[a.resident_id]) activeByResident[a.resident_id] = [];
      activeByResident[a.resident_id].push(a);
    });
    return Object.entries(activeByResident)
      .filter(([, list]) => list.length > 1)
      .map(([residentId, list]) => {
        const r = residentMap[residentId];
        const residentName = r ? `${r.first_name} ${r.last_name}` : "Unknown resident";
        const sorted = [...list].sort((a, b) => (b.start_date || "").localeCompare(a.start_date || ""));
        return {
          level: "error",
          title: `${residentName} — ${list.length} active assignments`,
          detail: `Resident has duplicate active assignments. Click Fix to close all but the most recent.`,
          fixData: { residentName, assignments: sorted, residentId },
        };
      });
  }, [assignments, residentMap]);

  // ── 2b. Beds with conflicting active assignments ──────────────────────────
  const conflictingBeds = useMemo(() => {
    const activeByBed = {};
    assignments.filter(a => a.status === "active" || a.status === "reserved").forEach(a => {
      if (!activeByBed[a.bed_id]) activeByBed[a.bed_id] = [];
      activeByBed[a.bed_id].push(a);
    });
    return Object.entries(activeByBed)
      .filter(([, list]) => list.length > 1)
      .map(([bedId, list]) => {
        const bed  = bedMap[bedId];
        const room = bed ? roomMap[bed.room_id] : null;
        const fac  = room ? facilityMap[room.facility_id] : null;
        return {
          level: "error",
          title: `Conflicting assignments — Bed ${bed?.bed_label || bedId}`,
          detail: `${fac?.name || "Unknown"} · Room ${room?.room_number || "?"} · ${list.length} active assignments`,
        };
      });
  }, [assignments, bedMap, roomMap, facilityMap]);

  // ── 3. Billing profiles without a valid resident ─────────────────────────
  const orphanedBilling = useMemo(() => {
    return billingProfiles
      .filter(p => p.status === "active" && !residentMap[p.resident_id])
      .map(p => ({
        level: "warning",
        title: `Billing profile "${p.payer_name}" has no linked resident`,
        detail: `Profile ID: ${p.id} · Resident ID: ${p.resident_id}`,
      }));
  }, [billingProfiles, residentMap]);

  // ── 4. Recuperative profiles near/over limit ───────────────────────────────────
   const recoupIssues = useMemo(() => {
    return billingProfiles
      .filter(p => p.billing_type === "recuperative" && p.status === "active")
      .map(p => {
      const status = calcRecuperativeStatus(p, billingProfiles);
      const days   = calcRecuperativeDays(p, billingProfiles);
        const r      = residentMap[p.resident_id];
        const name   = r ? `${r.first_name} ${r.last_name}` : "Unknown resident";
        if (status === "normal") return null;
         return {
           level: status === "exceeded" || status === "critical" ? "error" : "warning",
           title: `${name} — ${RECUPERATIVE_STATUS_LABELS[status]}`,
          detail: `${days} days since recoup start · Payer: ${p.payer_name}`,
        };
      })
      .filter(Boolean)
      .sort((a, b) => (a.level === "error" ? -1 : 1) - (b.level === "error" ? -1 : 1));
  }, [billingProfiles, residentMap]);

  // ── 5. Missing billing profiles ──────────────────────────────────────────
  const missingBilling = useMemo(() => {
    return assignments
      .filter(a => a.status === "active")
      .filter(a => !billingProfiles.some(p => p.resident_id === a.resident_id && p.status === "active"))
      .map(a => {
        const r = residentMap[a.resident_id];
        return {
          level: "warning",
          title: `${r ? `${r.first_name} ${r.last_name}` : "Unknown"} — no active billing profile`,
          detail: "Resident has an active assignment but no billing set up",
        };
      });
  }, [assignments, billingProfiles, residentMap]);

  // ── 6. Open time logs ─────────────────────────────────────────────────────
  const openLogs = useMemo(() => {
    return timeLogs
      .filter(l => !l.clock_out_time)
      .map(l => {
        const hours = (Date.now() - new Date(l.clock_in_time)) / 3600000;
        return {
          level: hours > 12 ? "error" : "info",
          title: `Open time log — ${hours.toFixed(1)}h with no clock-out`,
          detail: `TimeLog ID: ${l.id} · Facility: ${facilityMap[l.facility_id]?.name || l.facility_id}`,
        };
      });
  }, [timeLogs, facilityMap]);

  // ── Fix: close all duplicate assignments keeping most recent ─────────────
  const closeAssignmentDuplicates = async (assignmentList) => {
    const toClose = assignmentList.slice(1); // index 0 = most recent = keep
    for (const a of toClose) {
      await base44.entities.Assignment.update(a.id, {
        status: "completed",
        end_date: format(new Date(), "yyyy-MM-dd"),
      });
    }
  };

  const fixOneMutation = useMutation({
    mutationFn: ({ assignments: list }) => closeAssignmentDuplicates(list),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assignments"] });
      setFixDialogData(null);
      toast({ title: "Duplicate assignments closed", description: "Only the most recent was kept." });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const fixAllMutation = useMutation({
    mutationFn: async () => {
      for (const conflict of conflictingResidents) {
        await closeAssignmentDuplicates(conflict.fixData.assignments);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assignments"] });
      setFixAllOpen(false);
      toast({ title: "All duplicates fixed", description: `Resolved ${conflictingResidents.length} conflict(s).` });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const totalIssues = orphanedFacility.length + conflictingResidents.length + conflictingBeds.length + orphanedBilling.length + recoupIssues.length + missingBilling.length + openLogs.length;

  return (
    <div>
      <PageHeader
        title="System Health"
        description="Data integrity checks and automated flags"
      >
        {totalIssues === 0 ? (
          <Badge className="bg-emerald-100 text-emerald-700 border-0">All clear</Badge>
        ) : (
          <Badge className="bg-red-100 text-red-700 border-0">{totalIssues} issue{totalIssues !== 1 ? "s" : ""}</Badge>
        )}
      </PageHeader>

      <AutomationHealthMonitor />

      <BillingAlertsSection />

      <PayPortalClientErrors />

      <QueuedInvoiceFlush />

      <div className="grid gap-4">
        {/* Conflicting Assignments section with Fix All button */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              {conflictingResidents.length === 0 && orphanedFacility.length === 0 && conflictingBeds.length === 0
                ? <ShieldCheck className="w-4 h-4 text-emerald-500" />
                : <AlertTriangle className="w-4 h-4 text-amber-500" />}
              Conflicting / Orphaned Assignments
              {(conflictingResidents.length + orphanedFacility.length + conflictingBeds.length) > 0 && (
                <Badge className="bg-red-100 text-red-700 border-0">{conflictingResidents.length + orphanedFacility.length + conflictingBeds.length}</Badge>
              )}
              {conflictingResidents.length > 1 && (
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto h-7 text-xs gap-1 border-red-300 text-red-700 hover:bg-red-50"
                  onClick={() => setFixAllOpen(true)}
                >
                  <Wrench className="w-3 h-3" />Fix All ({conflictingResidents.length})
                </Button>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {conflictingResidents.length === 0 && orphanedFacility.length === 0 && conflictingBeds.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-2">No assignment integrity issues found.</p>
            ) : (
              <div className="space-y-2">
                {[...orphanedFacility,
                  ...conflictingResidents.map(issue => ({
                    ...issue,
                    onFix: () => setFixDialogData(issue.fixData),
                  })),
                  ...conflictingBeds,
                ].map((issue, i) => (
                  <IssueRow key={i} level={issue.level} title={issue.title} detail={issue.detail} onFix={issue.onFix} />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <HealthSection
          title="Billing Profile Integrity"
          issues={[...orphanedBilling, ...missingBilling]}
          emptyMessage="All active residents have billing profiles."
        />
        <HealthSection
          title="Recuperative Tracking"
          issues={recoupIssues}
          emptyMessage="No recuperative profiles near the 90-day limit."
        />
        <HealthSection
          title="Open Time Logs"
          issues={openLogs}
          emptyMessage="All time logs have clock-out times."
        />
        <HealthSection
          title="Possible Correction Routing"
          issues={routingIssues}
          emptyMessage={`Exactly one active user holds the "${OPERATIONS_ROLE}" role — possible corrections route to Operations.`}
        />
        <HealthSection
          title="Department & Insurance Task Routing"
          issues={taskRoutingIssues}
          emptyMessage="Every department default and the insurance verification default name an active user."
        />
        <HealthSection
          title="Insurance Verification Coverage"
          issues={anthemDataQuality}
          emptyMessage="Every active MasterCare billing profile has an Anthem policy on file — all are covered by the monthly verification."
        />
      </div>

      {/* Fix single conflict dialog */}
      <Dialog open={!!fixDialogData} onOpenChange={() => setFixDialogData(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Fix Duplicate Assignments — {fixDialogData?.residentName}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              The <span className="font-semibold text-foreground">most recent</span> assignment will be kept active; all others will be marked <span className="font-semibold">completed</span>.
            </p>
            <div className="space-y-2">
              {fixDialogData?.assignments.map((a, i) => {
                const bed  = beds.find(b => b.id === a.bed_id);
                const room = bed ? rooms.find(r => r.id === bed.room_id) : null;
                const fac  = room ? facilities.find(f => f.id === room.facility_id) : null;
                return (
                  <div key={a.id} className={`rounded-lg border px-3 py-2 text-sm flex items-center gap-2 ${i === 0 ? "border-emerald-400 bg-emerald-50" : "border-red-300 bg-red-50"}`}>
                    <Badge className={`text-xs border-0 ${i === 0 ? "bg-emerald-100 text-emerald-700" : "bg-red-100 text-red-700"}`}>
                      {i === 0 ? "Keep" : "Close"}
                    </Badge>
                    <span>{fac?.name || "Unknown"} · Room {room?.room_number || "?"} · Bed {bed?.bed_label || "?"}</span>
                    <span className="text-muted-foreground ml-auto text-xs">{a.start_date || "No date"}</span>
                  </div>
                );
              })}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFixDialogData(null)}>Cancel</Button>
            <Button
              onClick={() => fixOneMutation.mutate(fixDialogData)}
              disabled={fixOneMutation.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {fixOneMutation.isPending ? "Fixing..." : "Close Duplicates"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Fix All dialog */}
      <Dialog open={fixAllOpen} onOpenChange={setFixAllOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Fix All Duplicate Assignments</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              This will resolve <span className="font-semibold text-foreground">{conflictingResidents.length} residents</span> with duplicate active assignments. For each resident, only the most recent assignment will be kept active.
            </p>
            <div className="space-y-1 max-h-60 overflow-y-auto">
              {conflictingResidents.map((conflict, i) => (
                <div key={i} className="text-sm px-3 py-2 rounded-lg bg-muted flex items-center justify-between">
                  <span className="font-medium">{conflict.fixData.residentName}</span>
                  <span className="text-xs text-muted-foreground">{conflict.fixData.assignments.length} assignments → 1 kept</span>
                </div>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFixAllOpen(false)}>Cancel</Button>
            <Button
              onClick={() => fixAllMutation.mutate()}
              disabled={fixAllMutation.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {fixAllMutation.isPending ? "Fixing..." : `Fix All ${conflictingResidents.length} Conflicts`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}