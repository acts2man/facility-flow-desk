import React, { useEffect, useState } from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { CalendarOff, AlertTriangle } from "lucide-react";
import { formatNoticeDates, formatNoticeDate, reasonLabel } from "@/lib/unavailability";
import { MIN_REASON_LEN, isValidOverrideReason } from "@/lib/unavailabilityOverride";

// Shown when the database refuses a shift because the caregiver has an APPROVED
// unavailability notice covering that day.
//
// This is not the old warn-before-you-try dialog. The write has ALREADY been
// attempted and refused by trg_block_schedule_unavailability; everything below
// explains that refusal and collects what the trigger needs to accept a retry.
//
// The two required fields are deliberate friction, and each one is required for
// a different reason:
//   • the reason has a 10-character floor because
//     chk_unavailability_override_reason enforces exactly that in the table — a
//     shorter one would be rejected by the DB anyway, so the counter here is the
//     honest version of a constraint that exists regardless;
//   • the checkbox has no database counterpart at all. It exists because the
//     caregiver TOLD US they were off and the office AGREED. Overriding that
//     without having spoken to them is the actual harm this feature can do, and
//     a checkbox naming the person is the cheapest way to make somebody stop and
//     think about whether that conversation happened.
//
// Controlled by the parent via a `request` object:
//   { name, serviceDate, notice }  — notice is the covering time_off row, or
//                                    null when it could not be re-read.
// onConfirm(reason) / onCancel() both close it.
export default function UnavailabilityBlockDialog({ request, onConfirm, onCancel }) {
  const [reason, setReason] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [touched, setTouched] = useState(false);

  useEffect(() => { setReason(""); setAgreed(false); setTouched(false); }, [request]);

  if (!request) return null;

  const name = request.name || "This caregiver";
  const notice = request.notice || null;
  const noticeRange = notice ? formatNoticeDates(notice.starts_on, notice.ends_on) : null;
  const noticeReason = notice ? reasonLabel(notice.reason) : null;
  const serviceDateLabel = formatNoticeDate(request.serviceDate) || request.serviceDate || "";

  const trimmed = reason.trim();
  const reasonOk = isValidOverrideReason(reason);
  const canConfirm = reasonOk && agreed;

  const confirm = () => {
    if (!canConfirm) { setTouched(true); return; }
    onConfirm(trimmed);
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarOff className="h-5 w-5 text-amber-600" />
            This caregiver is off that day
          </DialogTitle>
        </DialogHeader>

        {/* The facts, as separate labelled rows — a scheduler has to be able to
            read the notice dates and the date they are scheduling at a glance
            and see that they differ. */}
        <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1.5 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/40">
          <dt className="text-muted-foreground">Caregiver</dt>
          <dd className="font-medium">{name}</dd>

          <dt className="text-muted-foreground">Notice dates</dt>
          <dd className="font-medium">{noticeRange || "—"}</dd>

          <dt className="text-muted-foreground">Notice reason</dt>
          <dd className="font-medium">{noticeReason || "Not given"}</dd>

          <dt className="text-muted-foreground">Scheduling for</dt>
          <dd className="font-medium">{serviceDateLabel || "—"}</dd>
        </dl>

        <p className="flex items-start gap-2 text-sm font-medium text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            They submitted this notice and the office approved it. Only override this if you
            have already spoken with them and they agreed to work.
          </span>
        </p>

        <div className="space-y-1.5">
          <Label htmlFor="override-reason" className="text-xs">Why are you overriding?</Label>
          <Textarea
            id="override-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Spoke with them by phone — they agreed to cover this shift"
            autoFocus
          />
          <div className="flex items-center justify-between text-[11px]">
            {touched && !reasonOk ? (
              <span className="flex items-center gap-1 text-red-600">
                <AlertTriangle className="h-3 w-3" />
                At least {MIN_REASON_LEN} characters.
              </span>
            ) : (
              <span className="text-muted-foreground">Recorded on the shift and on the override report.</span>
            )}
            <span className={trimmed.length < MIN_REASON_LEN ? "text-muted-foreground" : "text-emerald-600"}>
              {trimmed.length}/{MIN_REASON_LEN}
            </span>
          </div>
        </div>

        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={agreed}
            onCheckedChange={(v) => setAgreed(v === true)}
            className="mt-0.5"
            aria-label={`I confirm ${name} has agreed to work this shift`}
          />
          <span>I confirm <span className="font-medium">{name}</span> has agreed to work this shift</span>
        </label>
        {touched && !agreed && (
          <p className="-mt-2 flex items-center gap-1 text-[11px] text-red-600">
            <AlertTriangle className="h-3 w-3" />
            Confirm you have spoken with them.
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button variant="destructive" onClick={confirm} disabled={!canConfirm}>
            Override and schedule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
