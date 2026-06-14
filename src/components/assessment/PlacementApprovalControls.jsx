import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { Clock, Check, X, Send } from "lucide-react";
import { useActor } from "@/hooks/useActor";
import { useAuth } from "@/lib/AuthContext";
import { hasPermission } from "@/lib/permissions";

// Managers/admins who may approve/deny/override a placement. Reuses the app's
// hasPermission (which grants the manager roles + platform admin) and trims
// it_department so the set is exactly executive_director / office_manager /
// compliance_manager / app_manager / admin.
export function useIsPlacementApprover() {
  const { functionalRole, user } = useAuth();
  return functionalRole !== "it_department" && hasPermission(functionalRole, user?.role, "manage_users");
}

// Approval controls for a Decision-stage lead: submit-for-approval (requester),
// a pending indicator, and approve/deny (managers only). Used on the lead's
// Placement review card and in the Pending placement approvals list.
export default function PlacementApprovalControls({ lead, onDone }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actorUserId, actorRole, user } = useActor();
  const isApprover = useIsPlacementApprover();
  const [denyOpen, setDenyOpen] = useState(false);
  const [denyNote, setDenyNote] = useState("");

  const actorName = user?.full_name || user?.email || "Unknown";
  const status = lead?.approval_status;

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["lead", lead.id] });
    qc.invalidateQueries({ queryKey: ["leads"] });
    qc.invalidateQueries({ queryKey: ["lead-events"] });
    qc.invalidateQueries({ queryKey: ["lead-events", lead.id] });
    qc.invalidateQueries({ queryKey: ["pending-placement-approvals"] });
    onDone?.();
  };

  const fail = (label) => (err) => {
    console.error(`${label} failed:`, err);
    toast({ title: `Couldn't ${label}`, description: err?.message || String(err), variant: "destructive" });
  };

  const submitMut = useMutation({
    mutationFn: async () => {
      const now = new Date().toISOString();
      await base44.entities.Lead.update(lead.id, {
        approval_status: "pending", approval_requested_by: actorName, approval_requested_at: now, last_activity_at: now,
      });
      await base44.entities.LeadEvent.create({
        lead_id: lead.id, event_type: "approval_requested", actor_user_id: actorUserId, actor_role: actorRole, occurred_at: now,
      });
    },
    onSuccess: () => { invalidate(); toast({ title: "Submitted for approval" }); },
    onError: fail("submit"),
  });

  const approveMut = useMutation({
    mutationFn: async () => {
      const now = new Date().toISOString();
      await base44.entities.Lead.update(lead.id, {
        approval_status: "approved", approval_decided_by: actorName, approval_decided_at: now, last_activity_at: now,
      });
      await base44.entities.LeadEvent.create({
        lead_id: lead.id, event_type: "approval_granted", actor_user_id: actorUserId, actor_role: actorRole, occurred_at: now,
      });
    },
    onSuccess: () => { invalidate(); toast({ title: "Approved" }); },
    onError: fail("approve"),
  });

  const denyMut = useMutation({
    mutationFn: async () => {
      const now = new Date().toISOString();
      const note = denyNote.trim();
      await base44.entities.Lead.update(lead.id, {
        approval_status: "denied", approval_decided_by: actorName, approval_decided_at: now, approval_note: note, last_activity_at: now,
      });
      await base44.entities.LeadEvent.create({
        lead_id: lead.id, event_type: "approval_denied", detail: note, actor_user_id: actorUserId, actor_role: actorRole, occurred_at: now,
      });
    },
    onSuccess: () => { setDenyOpen(false); setDenyNote(""); invalidate(); toast({ title: "Denied" }); },
    onError: fail("deny"),
  });

  // Submit shown on a Decision-stage lead that isn't already pending/approved.
  const canSubmit = lead?.status === "decision" && status !== "approved" && status !== "pending";

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canSubmit && (
        <Button size="sm" onClick={() => submitMut.mutate()} disabled={submitMut.isPending}>
          <Send className="w-3.5 h-3.5 mr-1.5" />Submit for approval
        </Button>
      )}
      {status === "pending" && (
        <Badge className="bg-amber-100 text-amber-800 border-0 gap-1">
          <Clock className="w-3 h-3" />Pending approval
        </Badge>
      )}
      {isApprover && status === "pending" && (
        <>
          <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white" onClick={() => approveMut.mutate()} disabled={approveMut.isPending}>
            <Check className="w-3.5 h-3.5 mr-1.5" />Approve
          </Button>
          <Button size="sm" variant="destructive" onClick={() => setDenyOpen(true)}>
            <X className="w-3.5 h-3.5 mr-1.5" />Deny
          </Button>
        </>
      )}

      <Dialog open={denyOpen} onOpenChange={setDenyOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Deny placement approval</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Reason for denial (required):</p>
          <Textarea value={denyNote} onChange={(e) => setDenyNote(e.target.value)} placeholder="Explain why this placement is being denied…" rows={4} className="text-base" />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDenyOpen(false)}>Cancel</Button>
            <Button variant="destructive" disabled={!denyNote.trim() || denyMut.isPending} onClick={() => denyMut.mutate()}>
              {denyMut.isPending ? "Denying…" : "Deny"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
