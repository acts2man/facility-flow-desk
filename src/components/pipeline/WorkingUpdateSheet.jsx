import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Drawer, DrawerContent, DrawerHeader, DrawerFooter, DrawerTitle, DrawerDescription,
} from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { useActor } from "@/hooks/useActor";

// Mobile-first bottom sheet for logging a "Working Update" on a lead.
// Captures a free-text note, an optional short reason, and an optional
// "check back" date. On save it inserts a lead_event(working_update),
// bumps lead.last_activity_at (touch-to-extend SLA), and sets lead.snooze_until
// to the picked follow-up date (or null when none) so the card shows a calm
// "Follow-up <date>" badge instead of going red.
export default function WorkingUpdateSheet({ open, onOpenChange, lead, onSaved }) {
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [checkBack, setCheckBack] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actorUserId, actorRole } = useActor();

  useEffect(() => {
    if (open) {
      setNote("");
      setReason("");
      setCheckBack("");
    }
  }, [open, lead?.id]);

  const mutation = useMutation({
    mutationFn: async () => {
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
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["lead", lead.id] });
      qc.invalidateQueries({ queryKey: ["lead-events"] });
      toast({ title: "Working update saved" });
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
        </div>

        <DrawerFooter>
          <Button
            size="lg"
            className="h-12 text-base"
            disabled={!note.trim() || mutation.isPending}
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
