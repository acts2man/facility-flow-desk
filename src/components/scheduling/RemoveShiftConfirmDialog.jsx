import React from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Trash2 } from "lucide-react";

// Confirmation gate for removing a scheduled shift from the board. Deleting an
// assignment is destructive and has no undo on this screen, so a single stray
// click (or a mis-aimed tap on a tiny chip icon) must never delete a shift on
// its own. This names the caregiver, home, and date so the person confirming
// knows exactly what is about to be removed.
export default function RemoveShiftConfirmDialog({
  open,
  onOpenChange,
  caregiverName,
  homeLabel,
  dateLabel,
  onConfirm,
  busy = false,
}) {
  return (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v && !busy) onOpenChange?.(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-red-700">
            <Trash2 className="h-5 w-5" />
            Remove this shift?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-left">
              <p className="text-sm text-muted-foreground">
                This permanently removes the scheduled shift. It cannot be undone
                from this screen.
              </p>
              <div className="rounded-md border-l-4 border-red-600 bg-red-50 px-3 py-2 text-sm dark:bg-red-500/10">
                <div className="font-semibold text-red-900 dark:text-red-200">
                  {caregiverName || "Unassigned"}
                </div>
                <div className="mt-0.5 text-red-800 dark:text-red-300">
                  {homeLabel || "—"}
                </div>
                <div className="text-red-800 dark:text-red-300">
                  {dateLabel || "—"}
                </div>
              </div>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" onClick={() => onOpenChange?.(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            className="bg-red-600 text-white hover:bg-red-700"
            onClick={() => onConfirm?.()}
            disabled={busy}
          >
            {busy ? "Removing…" : "Remove shift"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
