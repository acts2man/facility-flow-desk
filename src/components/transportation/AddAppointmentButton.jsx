// The ONE "Add Appointment" button for a resident's PCP & Transportation tab. Both the staff tab
// (src/components/residents/TransportationTab.jsx) and the Administrator Overseer's copy
// (src/components/overseer/resident/OverseerTransportTab.jsx) render this component, so the transportation steps below
// are shown first on every Add Appointment click, from either tab, and the wording lives in one place.
//
// Continue runs the tab's own onAdd (which opens that tab's appointment form, unchanged). Cancel runs nothing.
// Screen only: nothing here reads or writes data.
import React, { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// Owner wording (Troy, 2026-12-03). "ModivCare" is spelled as he wrote it.
export const TRANSPORT_STEPS_INTRO = "If we need to schedule transportation, follow these steps:";
export const TRANSPORT_STEPS = [
  "Can a family member take them?",
  "Are they capable of taking ModivCare or Regional Transit?",
  "Can the overseer or caregiver take the resident to the appointment?",
  "Reach out to Team Lead to confirm if acceptable to schedule Lyft/Uber and for further instructions.",
];

export function TransportStepsText() {
  return (
    <div className="space-y-2 text-sm text-foreground">
      <p>{TRANSPORT_STEPS_INTRO}</p>
      <ol className="list-decimal space-y-1 pl-5">
        {TRANSPORT_STEPS.map((s) => <li key={s}>{s}</li>)}
      </ol>
    </div>
  );
}

export default function AddAppointmentButton({ onAdd }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <Plus className="w-4 h-4 mr-1.5" />Add Appointment
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Before you add an appointment</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div><TransportStepsText /></div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setOpen(false); onAdd?.(); }}>Continue</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
