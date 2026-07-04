import React, { useState, useEffect } from "react";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Ban } from "lucide-react";
import { formatDoNotReadmitSetAt } from "@/lib/doNotReadmit";

// Confirmation phrase the user must type verbatim to unlock the override. Kept
// distinct and deliberate so bypassing a do-not-readmit flag can never be a
// single mis-click.
const CONFIRM_PHRASE = "READMIT";

// Blocking warning shown when someone tries to admit / re-admit / assign a
// resident flagged do-not-readmit. It does NOT hard-block: an explicit override
// ("Proceed anyway") is available, but only after typing CONFIRM_PHRASE, so the
// bypass is deliberate and visible. onProceed fires only once the phrase matches.
export default function DoNotReadmitGuardDialog({
  open,
  onOpenChange,
  resident,
  onProceed,
  onCancel,
  actionLabel = "Proceed anyway",
  proceeding = false,
}) {
  const [confirmText, setConfirmText] = useState("");

  // Reset the typed phrase whenever the dialog opens/closes so a prior override
  // can't leak into the next resident.
  useEffect(() => {
    if (!open) setConfirmText("");
  }, [open]);

  const name = resident
    ? (resident.full_name || `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "This resident")
    : "This resident";
  const reason = resident?.do_not_readmit_reason || null;
  const setAt = formatDoNotReadmitSetAt(resident?.do_not_readmit_set_at);
  const setBy = resident?.do_not_readmit_set_by || null;
  const canProceed = confirmText.trim().toUpperCase() === CONFIRM_PHRASE && !proceeding;

  const handleCancel = () => {
    onCancel?.();
    onOpenChange?.(false);
  };

  return (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v) handleCancel(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-red-700">
            <Ban className="h-5 w-5" />
            Do Not Readmit — {name}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-left">
              <div className="rounded-md border-l-4 border-red-600 bg-red-50 px-3 py-2">
                <p className="text-sm font-semibold text-red-900">
                  {reason || "This resident is flagged do-not-readmit. No reason was recorded."}
                </p>
                {(setAt || setBy) && (
                  <p className="mt-1 text-xs font-medium text-red-700">
                    {setAt ? `Flag set ${setAt}` : "Flag set (date unknown)"}
                    {setBy ? ` by ${setBy}` : ""}
                  </p>
                )}
              </div>
              <p className="text-sm text-muted-foreground">
                Admitting or assigning this resident overrides an active
                do-not-readmit flag. To continue, type{" "}
                <span className="font-semibold text-foreground">{CONFIRM_PHRASE}</span>{" "}
                below.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="dnr-confirm">Type {CONFIRM_PHRASE} to override</Label>
          <Input
            id="dnr-confirm"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder={CONFIRM_PHRASE}
            autoComplete="off"
          />
        </div>

        <AlertDialogFooter>
          <Button variant="outline" onClick={handleCancel} disabled={proceeding}>
            Cancel
          </Button>
          <Button
            className="bg-red-600 text-white hover:bg-red-700"
            disabled={!canProceed}
            onClick={() => onProceed?.()}
          >
            {proceeding ? "Working…" : actionLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
