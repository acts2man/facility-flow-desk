import React, { useState, useEffect, useMemo } from "react";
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
import { STATUS_CONFIG, TICKET_PRIORITIES, statusLabelForViewer } from "./supportConstants";
import { updateTicketFields, assignTicket, fetchAssignableAdmins, fetchUserProfilesByIds, notifySupport } from "./supportApi";

// This bar is admin-only, so status labels use the admin perspective
// (waiting_on_user → "Waiting on reporter").
const STATUS_OPTIONS = Object.keys(STATUS_CONFIG).map((value) => ({
  value,
  label: statusLabelForViewer(value, { isAdmin: true }),
}));

const UNASSIGNED = "__unassigned__";

export default function AdminControlBar({ ticket, user, onUpdated, toast }) {
  const [savingField, setSavingField] = useState(null); // 'status' | 'priority' | 'assign'
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolutionSummary, setResolutionSummary] = useState(ticket.resolution_summary || "");
  const [resolving, setResolving] = useState(false);

  const assignedToMe = ticket.assigned_to && ticket.assigned_to === user?.id;

  // Assignable admins (for the assignee dropdown).
  const [admins, setAdmins] = useState([]);
  const [adminsLoading, setAdminsLoading] = useState(true);
  const [adminsError, setAdminsError] = useState(false);
  // Name of the current assignee — resolved so the dropdown can display an
  // assignee even if they're not in the active-admin list (e.g. deactivated).
  const [assigneeName, setAssigneeName] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setAdminsLoading(true);
    setAdminsError(false);
    fetchAssignableAdmins()
      .then((list) => { if (!cancelled) setAdmins(list); })
      .catch(() => { if (!cancelled) setAdminsError(true); })
      .finally(() => { if (!cancelled) setAdminsLoading(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!ticket.assigned_to) { setAssigneeName(null); return undefined; }
    let cancelled = false;
    fetchUserProfilesByIds([ticket.assigned_to])
      .then((m) => { if (!cancelled) setAssigneeName(m[ticket.assigned_to]?.full_name || null); })
      .catch(() => { /* best-effort — falls back to a generic label */ });
    return () => { cancelled = true; };
  }, [ticket.assigned_to]);

  // Dropdown options: active admins, plus the current assignee if they aren't an
  // active admin (so the current value always renders).
  const assigneeOptions = useMemo(() => {
    const opts = admins.map((a) => ({ value: a.id, label: a.name }));
    if (ticket.assigned_to && !opts.some((o) => o.value === ticket.assigned_to)) {
      opts.unshift({ value: ticket.assigned_to, label: assigneeName || "Currently assigned" });
    }
    return opts;
  }, [admins, ticket.assigned_to, assigneeName]);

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

  // Assign / unassign via the dedicated supportApi helper (which reuses the
  // whitelisted update path, keeping DB audit/triggers intact). Assignment
  // changes deliberately send no notification (matches prior behavior).
  const handleAssign = async (userId) => {
    setSavingField("assign");
    try {
      await assignTicket(ticket.id, userId);
      toast({ title: userId ? "Ticket assigned" : "Assignment cleared" });
      await onUpdated();
    } catch (err) {
      toast({
        title: "Couldn't update assignment",
        description: err?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSavingField(null);
    }
  };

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

        <div className="space-y-1.5 sm:ml-auto">
          <Label className="text-xs text-muted-foreground">Assignee</Label>
          <div className="flex items-center gap-2">
            <Select
              value={ticket.assigned_to || UNASSIGNED}
              onValueChange={(v) => handleAssign(v === UNASSIGNED ? null : v)}
              disabled={savingField === "assign" || adminsLoading}
            >
              <SelectTrigger className="w-full sm:w-52">
                <SelectValue placeholder={adminsLoading ? "Loading…" : "Unassigned"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
                {assigneeOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Quick self-assign affordance (dropdown is the primary control). */}
            <Button
              variant="outline"
              size="icon"
              title={assignedToMe ? "Assigned to you" : "Assign to me"}
              aria-label={assignedToMe ? "Assigned to you" : "Assign to me"}
              onClick={() => handleAssign(user?.id)}
              disabled={savingField === "assign" || assignedToMe || !user?.id}
            >
              {savingField === "assign"
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : <UserCheck className="w-4 h-4" />}
            </Button>
          </div>
          {adminsError && (
            <p className="text-[11px] text-destructive">Couldn't load admins — self-assign still works.</p>
          )}
        </div>

        <div className="flex items-end">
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
