import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import LeadFormDialog from "@/components/leads/LeadFormDialog";
import PipelineCard from "@/components/pipeline/PipelineCard";
import CloseLostDialog from "@/components/pipeline/CloseLostDialog";
import PlacedCard from "@/components/pipeline/PlacedCard";
import PendingActivationCard from "@/components/pipeline/PendingActivationCard";
import ConvertToResidentDialog from "@/components/leads/ConvertToResidentDialog";
import { ACTIVE_STAGES, STAGE_MAP } from "@/lib/assessmentPipeline";
import { format } from "date-fns";
import { useToast } from "@/components/ui/use-toast";
import PlacementDecisionForm from "@/components/assessment/PlacementDecisionForm";
import PlacedLeadsDialog from "@/components/pipeline/PlacedLeadsDialog";

export default function Pipeline() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [closeLostTarget, setCloseLostTarget] = useState(null);
  const [advancingId, setAdvancingId] = useState(null);
  const [placementLead, setPlacementLead] = useState(null); // lead needing placement decision
  const [placedDialogOpen, setPlacedDialogOpen] = useState(false);
  const [convertLeadOpen, setConvertLeadOpen] = useState(false);
  const [convertTarget, setConvertTarget] = useState(null); // lead to convert to resident
  const qc = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();

  // Stages that require opening a form/scheduler on the lead detail page
  // rather than just advancing status directly
  const FORM_REQUIRED_STAGES = new Set([
    "new",                // needs Schedule Pre-Assessment
    "pre_assess_scheduled", // needs Complete Pre-Assessment form
    "pre_assess_complete",  // needs Schedule In-Person
    "in_person_scheduled",  // needs Complete In-Person form
    "in_person_complete",   // needs Schedule Facility Tour
    "facility_tour",        // needs Record Decision
  ]);

  const skipTourMutation = useMutation({
    mutationFn: ({ id }) =>
      base44.entities.Lead.update(id, {
        status: "decision_pending",
        stage_entered_at: new Date().toISOString(),
        notes: "Facility tour skipped — advanced directly to Decision Pending.",
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      toast({ title: "Tour skipped → Decision Pending" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const { data: leads = [], isLoading } = useQuery({
    queryKey: ["leads"],
    queryFn: () => base44.entities.Lead.list("-created_date"),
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

  const { data: beds = [] } = useQuery({
    queryKey: ["beds"],
    queryFn: () => base44.entities.Bed.list(),
  });

  const { data: rooms = [] } = useQuery({
    queryKey: ["rooms"],
    queryFn: () => base44.entities.Room.list(),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  // Advance lead to next stage — sets new status + timestamps stage_entered_at
  const advanceMutation = useMutation({
    mutationFn: ({ id, nextStage }) =>
      base44.entities.Lead.update(id, {
        status: nextStage,
        stage_entered_at: new Date().toISOString(),
      }),
    onSuccess: (_, { nextStage }) => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      setAdvancingId(null);
      toast({ title: `Advanced to: ${STAGE_MAP[nextStage]?.label}` });
    },
    onError: (err) => {
      setAdvancingId(null);
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const closeLostMutation = useMutation({
    mutationFn: ({ id, reason, notes }) =>
      base44.entities.Lead.update(id, {
        status: "closed_lost",
        stage_entered_at: new Date().toISOString(),
        notes: notes || undefined,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      setCloseLostTarget(null);
      toast({ title: "Lead marked as Closed Lost" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleAdvance = (lead, nextStage) => {
    // Stages that require filling out a form/schedule — send them to the lead detail page
    if (FORM_REQUIRED_STAGES.has(lead.status)) {
      navigate(`/leads/${lead.id}`);
      return;
    }
    // Decision Pending → Placed requires the PlacementDecisionForm inline
    if (lead.status === "decision_pending" && nextStage === "placed") {
      setPlacementLead(lead);
      return;
    }
    setAdvancingId(lead.id);
    advanceMutation.mutate({ id: lead.id, nextStage });
  };

  const handleCloseLost = (lead) => {
    setCloseLostTarget(lead);
  };

  const handleConfirmClose = ({ reason, notes }) => {
    closeLostMutation.mutate({ id: closeLostTarget.id, reason, notes });
  };

  // Group leads by stage — show active pipeline columns + placed/closed_lost counts
  const leadsByStage = useMemo(() => {
    const map = {};
    for (const s of ACTIVE_STAGES) map[s.key] = [];
    // Also bucket terminal states
    map["placed"] = [];
    map["closed_lost"] = [];
    for (const l of leads) {
      if (map[l.status] !== undefined) map[l.status].push(l);
      else map["new"] = [...(map["new"] || []), l];
    }
    return map;
  }, [leads]);

  // Pending Activation: residents with active assignment but activation < 100%
  // AND whose Activation Wizard has not yet been run. Once the wizard finishes
  // it sets BillingProfile.billing_setup_complete=true on the primary profile;
  // those residents drop out of the column (post-activation RSC follow-up is
  // surfaced via /pending-activations and the pending_activation SystemAlerts).
  const pendingActivationResidents = useMemo(() => {
    const bedMap = Object.fromEntries(beds.map(b => [b.id, b]));
    const roomMap = Object.fromEntries(rooms.map(r => [r.id, r]));
    const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));

    return residents
      .map(resident => {
        const activeAssignment = assignments.find(a => a.resident_id === resident.id && a.status === "active");
        if (!activeAssignment) return null;

        // Wizard-already-run signal: any BillingProfile for this resident with
        // billing_setup_complete === true. Set by ActivationWizard.handleActivate
        // at the end of a successful run.
        const hasBillingSetupComplete = billingProfiles.some(
          p => p.resident_id === resident.id && p.billing_setup_complete === true
        );
        if (hasBillingSetupComplete) return null;

        const bed = bedMap[activeAssignment.bed_id];
        const room = bed ? roomMap[bed.room_id] : null;
        const facility = room ? facilityMap[room.facility_id] : null;

        // Use activation_score from Resident record (calculated by backfill/sweep)
        // Treat null as incomplete (0) so they appear in the queue
        const activationScore = resident.activation_score ?? 0;

        return {
          resident,
          assignment: activeAssignment,
          bed,
          room,
          facility,
          activationScore,
        };
      })
      .filter(item => item && item.activationScore < 100);
  }, [residents, assignments, beds, rooms, facilities, billingProfiles]);

  const placedCount = leadsByStage["placed"]?.length || 0;
  const closedCount = leadsByStage["closed_lost"]?.length || 0;

  return (
    <div>
      <PageHeader title="Placement Pipeline" description="Assessment stages from lead to placement">
        <div className="flex items-center gap-2">
          {placedCount > 0 && (
            <Badge
              className="bg-emerald-100 text-emerald-700 border-0 cursor-pointer hover:bg-emerald-200 transition-colors"
              onClick={() => setPlacedDialogOpen(true)}
            >
              {placedCount} Placed
            </Badge>
          )}
          {closedCount > 0 && <Badge className="bg-red-100 text-red-600 border-0">{closedCount} Closed Lost</Badge>}
          <Button size="sm" onClick={() => setDialogOpen(true)}>
            <Plus className="w-4 h-4 mr-2" />New Lead
          </Button>
        </div>
      </PageHeader>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : (
        <div className="overflow-x-auto pb-4">
          <div className="flex gap-3 min-w-max">
            {ACTIVE_STAGES.map(stage => {
              const stageLeads = leadsByStage[stage.key] || [];
              return (
                <div key={stage.key} className="flex flex-col gap-2 w-64">
                  {/* Column header */}
                  <div className="flex items-center justify-between px-1">
                    <span className={`text-xs font-semibold px-2 py-1 rounded-full ${stage.color}`}>
                      {stage.label}
                    </span>
                    <span className="text-xs text-muted-foreground font-medium">
                      {stageLeads.length}
                    </span>
                  </div>

                  {/* SLA info for this column */}
                  {stage.slaHours && (
                    <p className="text-xs text-muted-foreground px-1">SLA: {stage.slaHours}h</p>
                  )}

                  {/* Cards */}
                  <div className="flex flex-col gap-2 min-h-[120px]">
                    {stageLeads.map(lead => (
                      <PipelineCard
                        key={lead.id}
                        lead={lead}
                        onAdvance={handleAdvance}
                        onCloseLost={handleCloseLost}
                        onSkipTour={(lead) => skipTourMutation.mutate({ id: lead.id })}
                        isAdvancing={advancingId === lead.id}
                      />
                    ))}
                    {stageLeads.length === 0 && (
                      <div className="rounded-lg border-2 border-dashed border-border h-20 flex items-center justify-center">
                        <span className="text-xs text-muted-foreground">Empty</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Placed column: status="placed" AND converted_resident_id is null */}
            <div className="flex flex-col gap-2 w-64">
              {(() => {
                const placedWithoutAssignment = (leadsByStage["placed"] || []).filter(lead => {
                  // Only show placed leads that have NOT been converted to a resident
                  return !lead.converted_resident_id;
                });
                return (
                  <>
                    <div className="flex items-center justify-between px-1">
                      <span className="text-xs font-semibold px-2 py-1 rounded-full bg-emerald-100 text-emerald-700">
                        Placed
                      </span>
                      <span className="text-xs text-muted-foreground font-medium">
                        {placedWithoutAssignment.length}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground px-1">SLA: 4h</p>
                    <div className="flex flex-col gap-2 min-h-[120px]">
                      {placedWithoutAssignment.map(lead => {
                        const decision = placementDecisions.find(d => d.lead_id === lead.id);
                        return (
                          <PlacedCard
                            key={lead.id}
                            lead={lead}
                            decision={decision}
                            onConvert={(l) => { setConvertTarget(l); setConvertLeadOpen(true); }}
                          />
                        );
                      })}
                      {placedWithoutAssignment.length === 0 && (
                        <div className="rounded-lg border-2 border-dashed border-border h-20 flex items-center justify-center">
                          <span className="text-xs text-muted-foreground">Empty</span>
                        </div>
                      )}
                    </div>
                  </>
                );
              })()}
            </div>

            {/* Pending Activation column */}
            <div className="flex flex-col gap-2 w-64">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-semibold px-2 py-1 rounded-full bg-amber-100 text-amber-700">
                  Pending Activation
                </span>
                <span className="text-xs text-muted-foreground font-medium">
                  {pendingActivationResidents.length}
                </span>
              </div>
              <p className="text-xs text-muted-foreground px-1">SLA: 24h</p>
              <div className="flex flex-col gap-2 min-h-[120px]">
                {pendingActivationResidents.map(item => (
                  <PendingActivationCard
                    key={item.resident.id}
                    resident={item.resident}
                    assignment={item.assignment}
                    room={item.room}
                    facility={item.facility}
                    activationScore={item.activationScore}
                    onActivate={(residentId) => {
                      // Defensive route choice: if a wizard-complete resident
                      // somehow lands here (e.g., stale cache before the memo
                      // filter re-runs), open their account rather than
                      // reopening the wizard. Filter above normally prevents
                      // this from being reachable.
                      const hasSetup = billingProfiles.some(
                        p => p.resident_id === residentId && p.billing_setup_complete === true
                      );
                      navigate(hasSetup ? `/residents/${residentId}` : `/activation/${residentId}`);
                    }}
                  />
                ))}
                {pendingActivationResidents.length === 0 && (
                  <div className="rounded-lg border-2 border-dashed border-border h-20 flex items-center justify-center">
                    <span className="text-xs text-muted-foreground">Empty</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <LeadFormDialog open={dialogOpen} onOpenChange={setDialogOpen} />

      {placementLead && (
        <PlacementDecisionForm
          open={!!placementLead}
          onOpenChange={(v) => { if (!v) setPlacementLead(null); }}
          leadId={placementLead.id}
          existing={null}
          onDecisionMade={() => setPlacementLead(null)}
        />
      )}

      <PlacedLeadsDialog
        open={placedDialogOpen}
        onOpenChange={setPlacedDialogOpen}
        leads={leadsByStage["placed"] || []}
      />

      <CloseLostDialog
        lead={closeLostTarget}
        open={!!closeLostTarget}
        onOpenChange={(v) => !v && setCloseLostTarget(null)}
        onConfirm={handleConfirmClose}
        isPending={closeLostMutation.isPending}
      />

      <ConvertToResidentDialog
        open={convertLeadOpen}
        onOpenChange={(v) => { setConvertLeadOpen(v); if (!v) setConvertTarget(null); }}
        lead={convertTarget}
      />
    </div>
  );
}