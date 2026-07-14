import React, { useState } from "react";
import { Loader2, UserCheck, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import { STATUS_CONFIG, TICKET_PRIORITIES } from "./supportConstants";
import { updateTicketFields, notifySupport } from "./supportApi";

const STATUS_OPTIONS = Object.entries(STATUS_CONFIG).map(([value, cfg]) => ({
  value,
  label: cfg.label,
}));

export default function AdminControlBar({ ticket, user, onUpdated, toast }) {
  const [savingField, setSavingField] = useState(null); // 'status' | 'priority' | 'assign'
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolutionSummary, setResolutionSummary] = useState(ticket.resolution_summary || "");
  const [resolving, setResolving] = useState(false);

  const assignedToMe = ticket.assigned_to && ticket.assigned_to === user?.id;

  const runUpdate = async (fields, fieldKey, successMsg, onSuccess) => {
    setSavingField(fieldKey);
    try {
      await updateTicketFields(ticket.id, fields);
      if (successMsg) toast({ title: successMsg });
      // Fire notifications only after the update actually succeeds. These are
      // fire-and-forget — not awaited, no error surfaced.
      if (onSuccess) onSuccess();
      await onUpdated();
    } catch (err) {
      toast({
        title: "Update failed",
        description: err?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSavingField(null);
    }
  };

  // Status changes notify the reporter; escalations additionally ping managers.
  // Priority and assignment changes deliberately send nothing.
  const handleStatusChange = (v) =>
    runUpdate({ status: v }, "status", "Status updated", () => {
      notifySupport("reporter_update", ticket.id);
      if (v === "escalated") notifySupport("manager_escalation", ticket.id);
    });

  const handleResolve = async () => {
    setResolving(true);
    try {
      // status='resolved'; resolved_at is stamped by a DB trigger, never here.
      await updateTicketFields(ticket.id, {
        status: "resolved",
        resolution_summary: resolutionSummary.trim() || null,
      });
      toast({ title: "Ticket marked resolved" });
      // Resolving is a status change → notify the reporter (fire-and-forget).
      notifySupport("reporter_update", ticket.id);
      setResolveOpen(false);
      await onUpdated();
    } catch (err) {
      toast({
        title: "Couldn't resolve ticket",
        description: err?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setResolving(false);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3 sm:p-4">
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-end gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">Status</Label>
          <Select
            value={ticket.status}
            onValueChange={handleStatusChange}
            disabled={savingField === "status"}
          >
            <SelectTrigger className="w-full sm:w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">Priority</Label>
          <Select
            value={ticket.priority}
            onValueChange={(v) => runUpdate({ priority: v }, "priority", "Priority updated")}
            disabled={savingField === "priority"}
          >
            <SelectTrigger className="w-full sm:w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TICKET_PRIORITIES.map((p) => (
                <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-2 sm:ml-auto">
          <Button
            variant="outline"
            onClick={() => runUpdate({ assigned_to: user?.id }, "assign", "Assigned to you")}
            disabled={savingField === "assign" || assignedToMe}
          >
            {savingField === "assign" ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <UserCheck className="w-4 h-4 mr-2" />
            )}
            {assignedToMe ? "Assigned to you" : "Assign to me"}
          </Button>

          <Button
            onClick={() => {
              setResolutionSummary(ticket.resolution_summary || "");
              setResolveOpen(true);
            }}
            disabled={ticket.status === "resolved" || ticket.status === "closed"}
          >
            <CheckCircle2 className="w-4 h-4 mr-2" />
            Mark Resolved
          </Button>
        </div>
      </div>

      <Dialog open={resolveOpen} onOpenChange={setResolveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark ticket resolved</DialogTitle>
            <DialogDescription>
              Optionally add a short summary of how this was resolved. This is saved on the ticket.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="resolution-summary">Resolution summary</Label>
            <Textarea
              id="resolution-summary"
              value={resolutionSummary}
              onChange={(e) => setResolutionSummary(e.target.value)}
              placeholder="What was the fix / outcome? (optional)"
              rows={4}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolveOpen(false)} disabled={resolving}>
              Cancel
            </Button>
            <Button onClick={handleResolve} disabled={resolving}>
              {resolving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Resolve Ticket
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
