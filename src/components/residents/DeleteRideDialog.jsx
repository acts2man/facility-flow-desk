import React from "react";
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogFooter,
  AlertDialogTitle, AlertDialogDescription, AlertDialogAction, AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import {
  rideDeleteDetails, RIDE_DELETE_CONFIRM_LABEL, RIDE_DELETE_KEEP_LABEL,
} from "@/lib/rideDeleteConfirm";

/**
 * "Delete this ride?" - the confirm in front of the trash icon on the Transportation tab.
 *
 * Nothing is deleted until the person presses "Delete ride". Pressing "Keep ride", Escape, or tapping outside only closes it.
 * Keyboard focus starts on "Keep ride" (Radix AlertDialog focuses the cancel button), so an Enter key press cannot delete.
 *
 * ride: the ride the person tapped, or null (closed). onConfirm(ride) runs once on "Delete ride". onClose() runs on every close.
 */
export default function DeleteRideDialog({ ride, resident, onConfirm, onClose }) {
  const details = rideDeleteDetails(ride, resident);
  return (
    <AlertDialog open={!!ride} onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{details.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p className="text-foreground" data-testid="delete-ride-summary">
                <span className="font-semibold">{details.residentName}</span>
                {" - "}
                <span>{details.dateLabel}</span>
                {" at "}
                <span>{details.timeLabel}</span>
              </p>
              {details.hasCharge && (
                <p>This ride was charged to the resident's PNI account. Deleting it removes that charge too.</p>
              )}
              <p>A record of who deleted it is kept.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{RIDE_DELETE_KEEP_LABEL}</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => onConfirm(ride)}
          >
            {RIDE_DELETE_CONFIRM_LABEL}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
