import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Drawer, DrawerContent, DrawerHeader, DrawerFooter, DrawerTitle, DrawerDescription,
} from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { useActor } from "@/hooks/useActor";
import FollowUpRoutePicker from "@/components/pipeline/FollowUpRoutePicker";
import { routeFromLead, routeBlocker, routeLabel } from "@/lib/leadFollowupRouting";
import { fetchLeadFollowupTargets, previewLeadFollowup, setLeadFollowup } from "@/lib/leadFollowupRoutingApi";

// Mobile-first bottom sheet for logging a "Working Update" on a lead.
// Captures a free-text note, an optional short reason, and an optional
// "check back" date. On save it inserts a lead_event(working_update),
// bumps lead.last_activity_at (touch-to-extend SLA), and sets lead.snooze_until
// to the picked follow-up date (or null when none) so the card shows a calm
// "Follow-up <date>" badge instead of going red.
// With a check-back date it also makes a follow-up task for the chosen
// department, role or person (default: the placement department), through
// lead_followup_set (migration 20261215213000). No date cancels any open one.
export default function WorkingUpdateSheet({ open, onOpenChange, lead, onSaved }) {
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [checkBack, setCheckBack] = useState("");
  const [route, setRoute] = useState(() => routeFromLead(lead));
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actorUserId, actorRole } = useActor();

  useEffect(() => {
    if (open) {
      setNote("");
      setReason("");
      setCheckBack("");
      setRoute(routeFromLead(lead));
    }
  }, [open, lead?.id]);

  const targetsQ = useQuery({
    queryKey: ["lead-followup-targets"],
    queryFn: fetchLeadFollowupTargets,
    enabled: open && !!checkBack,
    staleTime: 5 * 60 * 1000,
  });
  const blocker = routeBlocker(route, checkBack);

  const mutation = useMutation({
    mutationFn: async () => {
      // Dry run first: a refusal (nobody holds that role, past date) stops
      // the save before anything is written.
      await previewLeadFollowup(lead.id, checkBack || null, note.trim(), route);
      const now = new Date().toISOString();
      await base44.entities.LeadEvent.create({
        lead_id: lead.id,
        event_type: "working_update",
        detail: note.trim(),
        reason_code: reason.trim() || null,
        actor_user_id: actorUserId,
        actor_role: actorRole,
        occurred_at: now,
      });
      // snooze_until is a Postgres `date` column. When the user picked a
      // follow-up date, save the bare YYYY-MM-DD from the date input (a datetime
      // string would be rejected by a date column). When they did NOT pick one,
      // clear it to null — no follow-up means the lead is actively being worked.
      const leadUpdate = {
        last_activity_at: now,
        snooze_until: checkBack || null,
      };
      await base44.entities.Lead.update(lead.id, leadUpdate);
      return setLeadFollowup(lead.id, checkBack || null, note.trim(), route);
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["lead", lead.id] });
      qc.invalidateQueries({ queryKey: ["lead-events"] });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      const n = res?.created || 0;
      toast({
        title: "Working update saved",
        description: n > 0
          ? `Follow-up sent to ${routeLabel(route, targetsQ.data?.people)} (${n} ${n === 1 ? "person" : "people"}).`
          : undefined,
      });
      onOpenChange(false);
      onSaved?.();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="max-h-[90vh]">
        <DrawerHeader>
          <DrawerTitle>Working Update</DrawerTitle>
          <DrawerDescription>
            {lead ? `${lead.first_name} ${lead.last_name}` : ""}
          </DrawerDescription>
        </DrawerHeader>

        <div className="px-4 pb-2 space-y-4 overflow-y-auto">
          <div>
            <Label className="text-base">Update note</Label>
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What happened / what's next…"
              className="mt-1.5 min-h-[100px] text-base"
              autoFocus
            />
          </div>
          <div>
            <Label className="text-base">Reason (optional)</Label>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. left voicemail, awaiting docs"
              className="mt-1.5 h-12 text-base"
            />
          </div>
          <div>
            <Label className="text-base">Check back on (optional)</Label>
            <Input
              type="date"
              value={checkBack}
              onChange={(e) => setCheckBack(e.target.value)}
              className="mt-1.5 h-12 text-base"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Sets a calm "Snoozed until" chip and pauses the SLA color.
            </p>
          </div>
          {checkBack && (
            <FollowUpRoutePicker
              route={route}
              onChange={setRoute}
              targets={targetsQ.data}
              loading={targetsQ.isLoading}
            />
          )}
          {targetsQ.isError && checkBack && (
            <p className="text-sm text-destructive">Could not load the choices. Saving will use: {routeLabel(route)}.</p>
          )}
        </div>

        <DrawerFooter>
          <Button
            size="lg"
            className="h-12 text-base"
            disabled={!note.trim() || !!blocker || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? "Saving…" : "Save update"}
          </Button>
          <Button size="lg" variant="outline" className="h-12 text-base" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
