import React, { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator,
  SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { roleAssigneeValue, roleOptionLabel, parseAssigneeValue } from "@/lib/followUpAssignment";

/**
 * Reassign a follow-up. Same three-section picker as the composer — People (all
 * users) and Roles (functional roles) — with either/or write behaviour: the
 * result is a specific user OR a role, never both. The current assignee (user or
 * role) is excluded. The snooze counter is NOT reset.
 */
export default function ReassignModal({
  open, onOpenChange, users, roleOptions = [], currentAssigneeId, currentAssigneeRole, onReassign, busy,
}) {
  const [value, setValue] = useState("");

  const people = useMemo(
    () => (users || [])
      .filter(u => u.id !== currentAssigneeId)
      .sort((a, b) =>
        String(a.full_name || a.email || "").localeCompare(String(b.full_name || b.email || ""))),
    [users, currentAssigneeId]
  );

  // Exclude the currently-assigned role — reassigning to the same role is a no-op.
  const roles = useMemo(
    () => (roleOptions || []).filter(r => r !== currentAssigneeRole),
    [roleOptions, currentAssigneeRole]
  );

  const handleReassign = () => {
    if (!value) return;
    onReassign(parseAssigneeValue(value, null));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Reassign follow-up</DialogTitle></DialogHeader>
        <div className="space-y-2">
          <Label className="text-xs">New assignee</Label>
          <Select value={value} onValueChange={setValue}>
            <SelectTrigger><SelectValue placeholder="Select a user or role" /></SelectTrigger>
            <SelectContent>
              {people.length === 0 && roles.length === 0 ? (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">No eligible assignees</div>
              ) : (
                <>
                  {people.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>People</SelectLabel>
                      {people.map(u => (
                        <SelectItem key={u.id} value={u.id}>{u.full_name || u.email}</SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {roles.length > 0 && (
                    <>
                      {people.length > 0 && <SelectSeparator />}
                      <SelectGroup>
                        <SelectLabel>Roles</SelectLabel>
                        {roles.map(role => (
                          <SelectItem key={role} value={roleAssigneeValue(role)}>
                            {roleOptionLabel(role)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </>
                  )}
                </>
              )}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">The snooze count carries over to the new assignee.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleReassign} disabled={!value || busy}>
            {busy ? "Reassigning…" : "Reassign"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
