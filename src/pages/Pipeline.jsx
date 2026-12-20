import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import { format, addDays } from "date-fns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import LeadFormDialog from "@/components/leads/LeadFormDialog";
import PipelineCard from "@/components/pipeline/PipelineCard";
import PlacedCard from "@/components/pipeline/PlacedCard";
import PendingActivationCard from "@/components/pipeline/PendingActivationCard";
import ConvertToResidentDialog from "@/components/leads/ConvertToResidentDialog";
import PlacedLeadsDialog from "@/components/pipeline/PlacedLeadsDialog";
import WorkingUpdateSheet from "@/components/pipeline/WorkingUpdateSheet";
import ReasonPickerSheet from "@/components/pipeline/ReasonPickerSheet";
import PipelineWorkList from "@/components/pipeline/PipelineWorkList";
import PipelineFocus from "@/components/pipeline/PipelineFocus";
import {
  MAIN_STAGES, SIDE_LANES, STAGE_MAP, REASON_LABELS,
  normalizeStatus, SIDE_LANE_KEYS,
} from "@/lib/assessmentPipeline";
import { useActor } from "@/hooks/useActor";
import { useToast } from "@/components/ui/use-toast";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { canSkipToPlaced } from "@/lib/permissions";
import { checkStageMove } from "@/lib/stageMoveGate";
import { deletePendingActivationResident } from "@/lib/residentCleanup";
import { useAuth } from "@/lib/AuthContext";
import { isMCLongTermLead, canUseMcLtTrack } from "@/lib/mcLongTermTrack";
import { useMcLtTrackList } from "@/hooks/useMcLtTrackList";
import { getPendingActivationResidents } from "@/lib/pendingActivations";
import { fetchOutsideLeadIds } from "@/lib/outsidePlacementsApi";
import { useIsMobile } from "@/hooks/use-mobile";

// The three pipeline views. Work list is the default; Board is the original
// horizontal Kanban, preserved unchanged.
const PIPELINE_VIEWS = [
  { key: "worklist", label: "Work list" },
  { key: "focus", label: "Focus" },
  { key: "board", label: "Board" },
];
const VIEW_KEYS = new Set(PIPELINE_VIEWS.map((v) => v.key));

export default function Pipeline() {
  const [view, setView] = useState(() => {
    if (typeof window === "undefined") return "worklist";
    const saved = window.localStorage.getItem("pipeline_view");
    return VIEW_KEYS.has(saved) ? saved : "worklist";
  });
  // Phones show the Board one stage at a time: tap a stage, scroll its cards up and down.
  const isPhone = useIsMobile();
  const [phoneStage, setPhoneStage] = useState("lead");
  const changeView = (v) => {
    setView(v);
    try { window.localStorage.setItem("pipeline_view", v); } catch { /* ignore */ }
  };
  const [dialogOpen, setDialogOpen] = useState(false);
  const [placedDialogOpen, setPlacedDialogOpen] = useState(false);
  const [convertLeadOpen, setConvertLeadOpen] = useState(false);
  const [convertTarget, setConvertTarget] = useState(null);
  const [updateLead, setUpdateLead] = useState(null);          // lead for Working Update sheet
  const [laneMove, setLaneMove] = useState(null);              // { lead, laneKey } pending reason
  const [draggingLead, setDraggingLead] = useState(null);
  const [dragOverKey, setDragOverKey] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);   // { kind:"lead"|"resident", ... } pending delete-confirm
  const qc = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();
  const { actorUserId, actorRole, user } = useActor();
  // Same role tier that gates the lead-detail "Skip to Placed" button. Gates the
  // trash on every pipeline card (lead cards and Pending-Activation residents).
  const canDeleteCards = canSkipToPlaced(actorRole, user?.role);

  const { data: leads = [], isLoading } = useQuery({
    queryKey: ["leads"],
    queryFn: () => base44.entities.Lead.list("-created_date"),
  });

  const { data: leadEvents = [] } = useQuery({
    queryKey: ["lead-events"],
    queryFn: () => base44.entities.LeadEvent.list("-occurred_at"),
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list("-created_date"),
  });
  const { data: assignments = [] } = useQuery({
    queryKey: ["assignments"],
    queryFn: () => base44.entities.Assignment.list(),
  });
  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["billing-profiles"],
    queryFn: () => base44.entities.BillingProfile.list(),
  });
  const { data: placementDecisions = [] } = useQuery({
    queryKey: ["placement-decisions"],
    queryFn: () => base44.entities.PlacementDecision.list(),
  });
  const { data: beds = [] } = useQuery({ queryKey: ["beds"], queryFn: () => base44.entities.Bed.list() });
  const { data: rooms = [] } = useQuery({ queryKey: ["rooms"], queryFn: () => base44.entities.Room.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });

  // ----- MasterCare Long-Term track (PR 3) -----------------------------------
  //
  // The SAME gate the lead page computes (src/pages/LeadDetail.jsx): the
  // effective, impersonation-aware PRIMARY functional role from useAuth(), run
  // through canUseMcLtTrack(), and isMCLongTermLead() per lead. Both halves must
  // hold, exactly as on the card.
  //
  // A login outside the five roles makes NO request here — not the track read,
  // and not even the payer-alias list, which is only needed to tell which leads
  // are MasterCare Long-Term. For an allowed login the alias list is the query
  // key the lead page already uses, so it is normally served from cache.
  //
  // The track itself is read ONCE for the whole page, over every lead, and the
  // result is handed to the Board, the Work list and Focus. Filtering and
  // sorting happen downstream of it, so they never cause a second request.
  const { functionalRole: mcLtFunctionalRole } = useAuth();
  // Leads placed at an outside facility (Outside Placements) are never converted to a resident here, so they are left
  // out of the Placed column's "waiting to convert" list.
  const { data: outsideLeadIds } = useQuery({
    queryKey: ["outside-placements", "lead-ids"],
    queryFn: fetchOutsideLeadIds,
    staleTime: 60_000,
  });
  const awaitsConversion = (l) => !l.converted_resident_id && !outsideLeadIds?.has(l.id);
  const mcLtRoleOk = canUseMcLtTrack(mcLtFunctionalRole);

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
    enabled: mcLtRoleOk,
  });

  // Every MasterCare Long-Term lead on the page, whether or not it has a track.
  // Sorted and joined so the memo (and therefore the query key) is stable.
  const mcLtLeadIds = useMemo(() => {
    if (!mcLtRoleOk || payerAliases.length === 0) return [];
    return leads.filter((l) => isMCLongTermLead(l, payerAliases)).map((l) => l.id).sort();
  }, [mcLtRoleOk, leads, payerAliases]);

  const mcLtLeadIdSet = useMemo(() => new Set(mcLtLeadIds), [mcLtLeadIds]);
  const { byLead: mcLtByLead } = useMcLtTrackList(mcLtLeadIds, mcLtRoleOk);

  // Latest working_update per lead, and latest hold/closed reason per lead.
  // leadEvents is sorted newest-first, so the first hit per lead is the latest.
  const { latestUpdateByLead, laneReasonByLead } = useMemo(() => {
    const updates = {};
    const reasons = {};
    for (const ev of leadEvents) {
      if (ev.event_type === "working_update" && !updates[ev.lead_id]) {
        updates[ev.lead_id] = ev;
      }
      if ((ev.event_type === "hold" || ev.event_type === "closed_lost") && !reasons[ev.lead_id]) {
        const label = REASON_LABELS[ev.reason_code] || ev.reason_code;
        reasons[ev.lead_id] = ev.reason_code === "other" && ev.detail ? ev.detail : label;
      }
    }
    return { latestUpdateByLead: updates, laneReasonByLead: reasons };
  }, [leadEvents]);

  // Bucket every lead into a main column or side lane (normalizing legacy codes).
  const leadsByStage = useMemo(() => {
    const map = {};
    for (const s of [...MAIN_STAGES, ...SIDE_LANES]) map[s.key] = [];
    for (const l of leads) {
      const key = normalizeStatus(l.status);
      (map[key] || (map[key] = [])).push(l);
    }
    return map;
  }, [leads]);

  // ----- Mutations -----------------------------------------------------------

  // Move a lead between MAIN columns: set status + reset stage/activity clocks,
  // clear any snooze, and log a stage_change event.
  const stageMoveMutation = useMutation({
    mutationFn: async ({ lead, toStage }) => {
      const now = new Date().toISOString();
      const fromStage = normalizeStatus(lead.status);
      await base44.entities.Lead.update(lead.id, {
        status: toStage,
        stage_entered_at: now,
        last_activity_at: now,
        snooze_until: null,
      });
      await base44.entities.LeadEvent.create({
        lead_id: lead.id,
        event_type: "stage_change",
        from_stage: fromStage,
        to_stage: toStage,
        actor_user_id: actorUserId,
        actor_role: actorRole,
        occurred_at: now,
      });
    },
    onSuccess: (_, { lead, toStage }) => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["lead-events"] });
      toast({ title: `Moved to ${STAGE_MAP[toStage]?.label}` });
      // Placed opens the conversion and activation wizard on the lead page.
      if (toStage === "placed") navigate(`/leads/${lead.id}?convert=1`);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Move a lead INTO a side lane (reason already collected). Logs a hold /
  // closed_lost event; defaults recheck_due_date to +90d for On Hold.
  const laneMoveMutation = useMutation({
    mutationFn: async ({ lead, laneKey, reason_code, detail }) => {
      const now = new Date().toISOString();
      const update = { status: laneKey, last_activity_at: now };
      if (laneKey === "on_hold_recheck" && !lead.recheck_due_date) {
        update.recheck_due_date = format(addDays(new Date(), 90), "yyyy-MM-dd");
      }
      await base44.entities.Lead.update(lead.id, update);
      await base44.entities.LeadEvent.create({
        lead_id: lead.id,
        event_type: laneKey === "on_hold_recheck" ? "hold" : "closed_lost",
        reason_code,
        detail: detail || null,
        actor_user_id: actorUserId,
        actor_role: actorRole,
        occurred_at: now,
      });
    },
    onSuccess: (_, { laneKey }) => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["lead-events"] });
      setLaneMove(null);
      toast({ title: `Moved to ${STAGE_MAP[laneKey]?.label}` });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Lead cards (every column except Pending Activation) are bare leads — no
  // facility/room/bed/occupancy/billing exists until Convert to Resident runs —
  // so this is a plain Lead.delete with no child cleanup, the same path the
  // lead-detail trash uses.
  const deleteLeadMutation = useMutation({
    mutationFn: (leadId) => base44.entities.Lead.delete(leadId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      setDeleteTarget(null);
      toast({ title: "Lead removed from pipeline" });
    },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  // Pending Activation cards are RESIDENTS (post-Convert), so deleting one must
  // unwind the bed → assignment → billing → resident → source-lead chain. The
  // client-side cascade lives in src/lib/residentCleanup.js; on success refresh
  // every affected column.
  const deleteResidentMutation = useMutation({
    mutationFn: ({ resident, assignment }) => deletePendingActivationResident({ resident, assignment }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["assignments"] });
      qc.invalidateQueries({ queryKey: ["beds"] });
      qc.invalidateQueries({ queryKey: ["billing-profiles"] });
      setDeleteTarget(null);
      toast({ title: "Resident removed from pipeline" });
    },
    onError: (err) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const isDeleting = deleteLeadMutation.isPending || deleteResidentMutation.isPending;

  // ----- Move handlers (shared by drag-drop and the Move-to menu) ------------

  const handleMoveStage = async (lead, toStage) => {
    if (normalizeStatus(lead.status) === toStage) return;
    try {
      const block = await checkStageMove(lead, toStage);
      if (block) {
        toast({ title: "Can't move this lead yet", description: block, variant: "destructive" });
        return;
      }
    } catch (err) {
      toast({ title: "Couldn't check this move", description: err.message, variant: "destructive" });
      return;
    }
    stageMoveMutation.mutate({ lead, toStage });
  };
  const handleMoveLane = (lead, laneKey) => {
    setLaneMove({ lead, laneKey });
  };
  const handleDropOn = (columnKey) => {
    setDragOverKey(null);
    const lead = draggingLead;
    setDraggingLead(null);
    if (!lead || normalizeStatus(lead.status) === columnKey) return;
    if (SIDE_LANE_KEYS.has(columnKey)) handleMoveLane(lead, columnKey);
    else handleMoveStage(lead, columnKey);
  };

  // Pending Activation: membership comes from the SHARED predicate in
  // src/lib/pendingActivations.js — the same source the Pending Activations page
  // and the Resident Services Coordinator dashboard card use, so all three
  // screens always list the same residents. This block used to carry its own
  // copy of the check, which omitted the PRE_ACTIVATION_STATUSES gate and keyed
  // the billing exclusion off `billing_setup_complete` instead of an active
  // billing profile. Residents who had transferred from a bed-lease home into an
  // in-house home therefore resurfaced here as "Pending Activation" with an
  // Activate button, though they were active and already billing.
  //
  // Only the DISPLAY fields are resolved here: bed / room / facility come from
  // the Assignment -> Bed -> Room -> Facility chain (the architectural source of
  // truth for placement), which is what the card renders.
  const pendingActivationResidents = useMemo(() => {
    const bedMap = Object.fromEntries(beds.map((b) => [b.id, b]));
    const roomMap = Object.fromEntries(rooms.map((r) => [r.id, r]));
    const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f]));
    return getPendingActivationResidents(residents, assignments, billingProfiles, facilities)
      .map((resident) => {
        const activeAssignment = assignments.find((a) => a.resident_id === resident.id && a.status === "active");
        const bed = bedMap[activeAssignment.bed_id];
        const room = bed ? roomMap[bed.room_id] : null;
        const facility = room ? facilityMap[room.facility_id] : null;
        return {
          resident,
          assignment: activeAssignment,
          bed,
          room,
          facility,
          activationScore: resident.activation_score ?? 0,
        };
      });
  }, [residents, assignments, beds, rooms, facilities, billingProfiles]);

  // Reusable renderer for a Pending Activation card — identical wiring to the
  // Board column, so the Work list section behaves exactly as today.
  const renderPendingCard = (item) => (
    <PendingActivationCard
      key={item.resident.id}
      resident={item.resident}
      assignment={item.assignment}
      room={item.room}
      facility={item.facility}
      activationScore={item.activationScore}
      canDelete={canDeleteCards}
      onDelete={(r) => setDeleteTarget({ kind: "resident", resident: r, assignment: item.assignment })}
      onActivate={(residentId) => {
        const hasSetup = billingProfiles.some(
          (p) => p.resident_id === residentId && p.billing_setup_complete === true,
        );
        navigate(hasSetup ? `/residents/${residentId}` : `/activation/${residentId}`);
      }}
    />
  );

  const placedCount = leadsByStage["placed"]?.length || 0;
  const closedCount = leadsByStage["closed_lost"]?.length || 0;

  // Shared column shell with drop target wiring.
  const Column = ({ stage, children, count, subtitle }) => (isPhone && stage.key !== phoneStage) ? null : (
    <div
      className={`flex flex-col gap-2 ${isPhone ? "w-full" : "w-64"} shrink-0 rounded-lg p-1 transition-colors ${
        dragOverKey === stage.key ? "bg-primary/5 ring-2 ring-primary/40" : ""
      }`}
      onDragOver={(e) => { e.preventDefault(); if (draggingLead) setDragOverKey(stage.key); }}
      onDragLeave={() => setDragOverKey((k) => (k === stage.key ? null : k))}
      onDrop={() => handleDropOn(stage.key)}
    >
      <div className="flex items-center justify-between px-1">
        <span className={`text-xs font-semibold px-2 py-1 rounded-full ${stage.color}`}>{stage.label}</span>
        <span className="text-xs text-muted-foreground font-medium">{count}</span>
      </div>
      {subtitle && <p className="text-xs text-muted-foreground px-1">{subtitle}</p>}
      <div className="flex flex-col gap-2 min-h-[120px]">{children}</div>
    </div>
  );

  const renderLeadCard = (lead) => (
    <PipelineCard
      key={lead.id}
      lead={lead}
      latestUpdate={latestUpdateByLead[lead.id]}
      laneReason={laneReasonByLead[lead.id]}
      isMcLt={mcLtLeadIdSet.has(lead.id)}
      mcLtEntry={mcLtByLead.get(lead.id)}
      onWorkingUpdate={setUpdateLead}
      onMoveStage={handleMoveStage}
      onMoveLane={handleMoveLane}
      onDragStart={setDraggingLead}
      onDragEnd={() => { setDraggingLead(null); setDragOverKey(null); }}
      canDelete={canDeleteCards}
      onDelete={(l) => setDeleteTarget({ kind: "lead", lead: l })}
    />
  );

  const emptyState = (
    <div className="rounded-lg border-2 border-dashed border-border h-20 flex items-center justify-center">
      <span className="text-xs text-muted-foreground">Empty</span>
    </div>
  );

  return (
    <div>
      <PageHeader title="Placement Pipeline" description="Lead → placement, with touch-to-extend SLAs">
        <div className="flex items-center gap-2">
          {placedCount > 0 && (
            <Badge
              className="bg-emerald-100 text-emerald-700 border-0 cursor-pointer hover:bg-emerald-200 transition-colors"
              onClick={() => setPlacedDialogOpen(true)}
            >
              {placedCount} Placed
            </Badge>
          )}
          {closedCount > 0 && <Badge className="bg-red-100 text-red-600 border-0">{closedCount} Closed</Badge>}
          <Button size="sm" onClick={() => setDialogOpen(true)}>
            <Plus className="w-4 h-4 mr-2" />New Lead
          </Button>
        </div>
      </PageHeader>

      {/* View switcher: Work list (default) | Focus | Board */}
      <div className="mb-4 inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
        {PIPELINE_VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            onClick={() => changeView(v.key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
              view === v.key
                ? "bg-background shadow-sm text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {v.label}
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : view === "worklist" ? (
        <PipelineWorkList
          leads={leads}
          laneReasonByLead={laneReasonByLead}
          mcLtLeadIdSet={mcLtLeadIdSet}
          mcLtByLead={mcLtByLead}
          onMoveStage={handleMoveStage}
          onMoveLane={handleMoveLane}
          pendingCount={pendingActivationResidents.length}
          pendingActivationNode={
            pendingActivationResidents.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                {pendingActivationResidents.map(renderPendingCard)}
              </div>
            ) : null
          }
        />
      ) : view === "focus" ? (
        <PipelineFocus
          leads={leads}
          laneReasonByLead={laneReasonByLead}
          mcLtLeadIdSet={mcLtLeadIdSet}
          mcLtByLead={mcLtByLead}
          onMoveStage={handleMoveStage}
          onMoveLane={handleMoveLane}
        />
      ) : (
        <div className={isPhone ? "pb-4" : "overflow-x-auto pb-4"}>
          {isPhone && (
            <div className="mb-3 grid grid-cols-3 gap-1.5" role="tablist" aria-label="Pipeline stage">
              {[
                ...MAIN_STAGES.map((st) => ({
                  stage: st,
                  count: st.key === "placed"
                    ? (leadsByStage[st.key] || []).filter(awaitsConversion).length
                    : (leadsByStage[st.key] || []).length,
                })),
                { stage: { key: "__pending_activation__", label: "Pending Activation" }, count: pendingActivationResidents.length },
                ...SIDE_LANES.map((st) => ({ stage: st, count: (leadsByStage[st.key] || []).length })),
              ].map(({ stage: st, count }) => (
                <button
                  key={st.key}
                  type="button"
                  role="tab"
                  aria-selected={phoneStage === st.key}
                  onClick={() => setPhoneStage(st.key)}
                  className={`flex min-h-11 flex-col items-start justify-center rounded-lg border px-2 py-1.5 text-left transition-colors ${
                    phoneStage === st.key
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border bg-card text-foreground active:bg-accent"
                  }`}
                >
                  <span className="text-[11px] font-medium leading-tight">{st.label}</span>
                  <span className="text-sm font-bold leading-tight">{count}</span>
                </button>
              ))}
            </div>
          )}
          <div className={isPhone ? "" : "flex gap-3 min-w-max items-start"}>
            {/* Main flow columns */}
            {MAIN_STAGES.map((stage) => {
              const stageLeads = leadsByStage[stage.key] || [];
              if (stage.key === "placed") {
                const placedWithoutAssignment = stageLeads.filter(awaitsConversion);
                return (
                  <Column key={stage.key} stage={stage} count={placedWithoutAssignment.length}>
                    {placedWithoutAssignment.map((lead) => (
                      <PlacedCard
                        key={lead.id}
                        lead={lead}
                        decision={placementDecisions.find((d) => d.lead_id === lead.id)}
                        onConvert={(l) => { setConvertTarget(l); setConvertLeadOpen(true); }}
                        canDelete={canDeleteCards}
                        onDelete={(l) => setDeleteTarget({ kind: "lead", lead: l })}
                      />
                    ))}
                    {placedWithoutAssignment.length === 0 && emptyState}
                  </Column>
                );
              }
              return (
                <Column
                  key={stage.key}
                  stage={stage}
                  count={stageLeads.length}
                  subtitle={`SLA: ${stage.slaHours}h${stage.optional ? " · optional" : ""}`}
                >
                  {stageLeads.map(renderLeadCard)}
                  {stageLeads.length === 0 && emptyState}
                </Column>
              );
            })}

            {/* Pending Activation (operational hand-off, not a pipeline stage) */}
            <Column
              stage={{ key: "__pending_activation__", label: "Pending Activation", color: "bg-amber-100 text-amber-700" }}
              count={pendingActivationResidents.length}
              subtitle="SLA: 24h"
            >
              {pendingActivationResidents.map((item) => (
                <PendingActivationCard
                  key={item.resident.id}
                  resident={item.resident}
                  assignment={item.assignment}
                  room={item.room}
                  facility={item.facility}
                  activationScore={item.activationScore}
                  canDelete={canDeleteCards}
                  onDelete={(r) => setDeleteTarget({ kind: "resident", resident: r, assignment: item.assignment })}
                  onActivate={(residentId) => {
                    const hasSetup = billingProfiles.some(
                      (p) => p.resident_id === residentId && p.billing_setup_complete === true,
                    );
                    navigate(hasSetup ? `/residents/${residentId}` : `/activation/${residentId}`);
                  }}
                />
              ))}
              {pendingActivationResidents.length === 0 && emptyState}
            </Column>

            {/* Visual divider separating side lanes from the main flow */}
            {!isPhone && <div className="self-stretch border-l border-dashed border-border mx-1" />}

            {/* Side lanes */}
            {SIDE_LANES.map((lane) => {
              const laneLeads = leadsByStage[lane.key] || [];
              return (
                <Column key={lane.key} stage={lane} count={laneLeads.length}>
                  {laneLeads.map(renderLeadCard)}
                  {laneLeads.length === 0 && emptyState}
                </Column>
              );
            })}
          </div>
        </div>
      )}

      <LeadFormDialog open={dialogOpen} onOpenChange={setDialogOpen} />

      <WorkingUpdateSheet
        open={!!updateLead}
        onOpenChange={(v) => { if (!v) setUpdateLead(null); }}
        lead={updateLead}
      />

      <ReasonPickerSheet
        open={!!laneMove}
        onOpenChange={(v) => { if (!v) setLaneMove(null); }}
        laneKey={laneMove?.laneKey}
        lead={laneMove?.lead}
        isPending={laneMoveMutation.isPending}
        onConfirm={({ reason_code, detail }) =>
          laneMoveMutation.mutate({ lead: laneMove.lead, laneKey: laneMove.laneKey, reason_code, detail })
        }
      />

      <PlacedLeadsDialog
        open={placedDialogOpen}
        onOpenChange={setPlacedDialogOpen}
        leads={leadsByStage["placed"] || []}
      />

      <ConvertToResidentDialog
        open={convertLeadOpen}
        onOpenChange={(v) => { setConvertLeadOpen(v); if (!v) setConvertTarget(null); }}
        lead={convertTarget}
      />

      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(o) => { if (!o && !isDeleting) setDeleteTarget(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove from pipeline?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.kind === "resident" ? (
                <>This permanently deletes {deleteTarget.resident?.first_name} {deleteTarget.resident?.last_name}, releases their bed, removes any billing setup, and deletes the original lead. This cannot be undone.</>
              ) : (
                <>This permanently deletes {deleteTarget?.lead?.first_name} {deleteTarget?.lead?.last_name}&apos;s lead. This cannot be undone.</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (deleteTarget?.kind === "resident") {
                  deleteResidentMutation.mutate({ resident: deleteTarget.resident, assignment: deleteTarget.assignment });
                } else if (deleteTarget?.lead) {
                  deleteLeadMutation.mutate(deleteTarget.lead.id);
                }
              }}
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isDeleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
