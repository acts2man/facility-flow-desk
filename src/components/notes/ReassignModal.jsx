import React, { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usersWithReadAccess } from "@/lib/notesAccess";

/**
 * Reassign a follow-up. Assignee list is filtered by READ access on the note's
 * type. The snooze counter is NOT reset (enforced server-side); this modal just
 * picks the new assignee.
 */
export default function ReassignModal({ open, onOpenChange, noteType, users, currentAssigneeId, onReassign, busy }) {
  const [assignee, setAssignee] = useState("");
  const eligible = useMemo(
    () => usersWithReadAccess(users, noteType).filter(u => u.id !== currentAssigneeId),
    [users, noteType, currentAssigneeId]
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Reassign follow-up</DialogTitle></DialogHeader>
        <div className="space-y-2">
          <Label className="text-xs">New assignee</Label>
          <Select value={assignee} onValueChange={setAssignee}>
            <SelectTrigger><SelectValue placeholder="Select a user" /></SelectTrigger>
            <SelectContent>
              {eligible.length === 0 ? (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">No eligible users</div>
              ) : eligible.map(u => (
                <SelectItem key={u.id} value={u.id}>
                  {u.full_name || u.email}{u.functional_role ? ` · ${u.functional_role}` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">The snooze count carries over to the new assignee.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => assignee && onReassign(assignee)} disabled={!assignee || busy}>
            {busy ? "Reassigning…" : "Reassign"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
