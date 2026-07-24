// DO NOT REHIRE — permanent hard-block controls for a staff member.
//
// This module renders two things on the staff profile:
//   • <DoNotRehireBanner/>  — a persistent, NON-dismissible red banner shown at
//     the top of a flagged staff member's profile (reason + who + when).
//   • <DoNotRehireControl/> — the button that SETS or CLEARS the flag. Both
//     actions REQUIRE a typed reason; both are gated to canSetDoNotRehire()
//     (Executive Director, Office Manager, app_manager). Home Directors and Team
//     Leads never see the clear control — that is the entire point.
//
// Setting the flag also forces status = 'inactive' in the same write. The
// database is the real enforcer (block_reactivate_do_not_rehire /
// block_schedule_for_do_not_rehire triggers); this UI is the friendly layer.
import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { Ban, ShieldAlert } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { canSetDoNotRehire } from "@/lib/permissions";
import { logActivity } from "@/lib/activityLog";
import { formatDateTimePT } from "@/lib/timezone";
import { getFutureAssignmentCountForStaff } from "@/lib/doNotRehireData";

// Resolve the display name of whoever set the flag (do_not_rehire_by is a uuid).
// Falls back gracefully — the banner must render even if the lookup fails.
function useSetterName(userId) {
  const { data } = useQuery({
    queryKey: ["user-profile-name", userId],
    queryFn: () => base44.entities.User.filter({ id: userId }).then((r) => r[0] || null),
    enabled: !!userId,
  });
  if (!userId) return null;
  if (!data) return null;
  const name = `${data.first_name || ""} ${data.last_name || ""}`.trim();
  return name || data.display_name || data.email || null;
}

/**
 * Persistent red "DO NOT REHIRE" banner. Renders nothing when the staff member
 * is not flagged. Not dismissible by design.
 */
export function DoNotRehireBanner({ staff }) {
  const setterName = useSetterName(staff?.do_not_rehire_by);
  if (!staff?.do_not_rehire) return null;

  const when = staff.do_not_rehire_at ? formatDateTimePT(staff.do_not_rehire_at) : null;
  return (
    <div
      role="alert"
      className="mb-6 rounded-lg border-2 border-red-600 bg-red-50 px-4 py-3 text-red-900"
    >
      <div className="flex items-start gap-3">
        <Ban className="w-6 h-6 shrink-0 text-red-600 mt-0.5" />
        <div className="min-w-0">
          <p className="text-base font-bold tracking-wide text-red-700">DO NOT REHIRE</p>
          <p className="text-sm mt-1">
            This person is permanently flagged. They cannot be scheduled, cannot be
            reactivated, and do not appear in staff pickers.
          </p>
          {staff.do_not_rehire_reason && (
            <p className="text-sm mt-2">
              <span className="font-semibold">Reason:</span> {staff.do_not_rehire_reason}
            </p>
          )}
          <p className="text-xs mt-2 text-red-700/80">
            Flagged{setterName ? ` by ${setterName}` : ""}{when ? ` on ${when}` : ""}.
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * Set/Clear control. Only rendered for canSetDoNotRehire roles. When the staff
 * member is flagged, shows a gated "Clear" action; otherwise a "Flag" action.
 * Both require a typed reason before the write is allowed.
 */
export function DoNotRehireControl({ staff, onChanged }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole, actualUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const allowed = canSetDoNotRehire(functionalRole, user?.role);

  const isFlagged = !!staff?.do_not_rehire;

  // How many FUTURE shifts this person still holds. Flagging never deletes them —
  // the dialog states the number plainly so a human removes them by hand.
  const { data: futureShifts = 0 } = useQuery({
    queryKey: ["dnr-future-shifts", staff?.id],
    queryFn: () => getFutureAssignmentCountForStaff(staff.id),
    enabled: !!staff?.id && open && !isFlagged,
  });

  if (!allowed || !staff) return null;

  const close = () => {
    if (saving) return;
    setOpen(false);
    setReason("");
  };

  const submit = async () => {
    const trimmed = reason.trim();
    if (!trimmed) {
      toast({ title: "Reason required", description: "A typed reason is required.", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      if (isFlagged) {
        // CLEAR — requires reason, written to the audit log.
        await base44.entities.Staff.update(staff.id, {
          do_not_rehire: false,
          do_not_rehire_reason: null,
          do_not_rehire_by: null,
          do_not_rehire_at: null,
        });
        logActivity({
          action_type: "do_not_rehire_cleared",
          entity_type: "Staff",
          entity_id: staff.id,
          description: `Cleared DO NOT REHIRE for ${staff.first_name} ${staff.last_name}. Reason: ${trimmed}`,
          user_email: actualUser?.email || user?.email || "",
        });
        toast({ title: "DO NOT REHIRE cleared" });
      } else {
        // SET — requires reason; also forces status inactive in the same write.
        await base44.entities.Staff.update(staff.id, {
          do_not_rehire: true,
          do_not_rehire_reason: trimmed,
          do_not_rehire_by: actualUser?.id || user?.id || null,
          do_not_rehire_at: new Date().toISOString(),
          status: "inactive",
        });
        logActivity({
          action_type: "do_not_rehire_set",
          entity_type: "Staff",
          entity_id: staff.id,
          description: `Flagged ${staff.first_name} ${staff.last_name} as DO NOT REHIRE. Reason: ${trimmed}`,
          user_email: actualUser?.email || user?.email || "",
        });
        toast({ title: "Flagged DO NOT REHIRE", description: "Staff set to inactive and blocked from scheduling." });
      }
      await qc.invalidateQueries({ queryKey: ["staff", staff.id] });
      await qc.invalidateQueries({ queryKey: ["all-staff"] });
      onChanged?.();
      setOpen(false);
      setReason("");
    } catch (err) {
      toast({ title: "Action failed", description: err?.message || String(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {isFlagged ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setOpen(true)}
          className="gap-1.5 border-red-300 text-red-700 hover:bg-red-50"
        >
          <ShieldAlert className="w-3.5 h-3.5" /> Clear DO NOT REHIRE
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setOpen(true)}
          className="gap-1.5 border-red-300 text-red-700 hover:bg-red-50"
        >
          <Ban className="w-3.5 h-3.5" /> Flag DO NOT REHIRE
        </Button>
      )}

      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{isFlagged ? "Clear DO NOT REHIRE flag" : "Flag as DO NOT REHIRE"}</DialogTitle>
            <DialogDescription>
              {isFlagged
                ? "Clearing this flag lets the staff member be scheduled and reactivated again. A typed reason is required and is written to the audit log."
                : "This is a permanent hard block. The staff member will be set to inactive, cannot be scheduled, cannot be reactivated, and will not appear in any staff picker. A typed reason is required."}
            </DialogDescription>
          </DialogHeader>

          {!isFlagged && futureShifts > 0 && (
            <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
              <p className="font-semibold">
                {futureShifts} future shift{futureShifts === 1 ? "" : "s"} still scheduled.
              </p>
              <p className="mt-0.5">
                Flagging does <span className="font-semibold">not</span> remove existing shifts — these {futureShifts === 1 ? "shift" : "shifts"} stay
                on the board (marked red as "Needs attention") and must be removed manually.
              </p>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="dnr-reason">Reason <span className="text-red-600">*</span></Label>
            <Textarea
              id="dnr-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={isFlagged ? "Why is this flag being removed?" : "Why must this person never be rehired?"}
              rows={4}
              autoFocus
            />
          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={close} disabled={saving}>Cancel</Button>
            <Button
              onClick={submit}
              disabled={saving || !reason.trim()}
              className={isFlagged ? "" : "bg-red-600 hover:bg-red-700 text-white"}
            >
              {saving ? "Saving…" : isFlagged ? "Clear flag" : "Flag DO NOT REHIRE"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
