import React, { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { Lock, Trash2 } from "lucide-react";
import { PIN_LENGTH } from "@/lib/pinLockedDocTypes";
import { viewPinLockedDoc, deletePinLockedDoc, describePinError } from "@/lib/pinLockedDocsApi";

/**
 * View / delete buttons for a PIN-locked resident document (ach_cc_form).
 * The row has no file_url; the file opens only after the edge function checks
 * the PIN and returns a signed link that works for 60 seconds.
 *
 *   showDelete   also render a delete button (PIN required)
 *   onDeleted    called after a successful delete
 */
export default function PinLockedDocActions({
  documentId,
  showDelete = false,
  onDeleted,
  viewClassName,
  deleteClassName,
}) {
  const { toast } = useToast();
  const [mode, setMode] = useState(null); // "view" | "delete" | null
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState("");
  const [busy, setBusy] = useState(false);

  const close = () => { setMode(null); setPin(""); setPinError(""); };

  const submit = async () => {
    if (pin.length !== PIN_LENGTH) {
      setPinError(`PIN must be ${PIN_LENGTH} digits`);
      return;
    }
    // Open the tab now, inside the click, so pop-up blockers allow it; point it
    // at the signed link once the server answers.
    const tab = mode === "view" ? window.open("", "_blank") : null;
    setBusy(true);
    setPinError("");
    try {
      const res = mode === "view"
        ? await viewPinLockedDoc(documentId, pin)
        : await deletePinLockedDoc(documentId, pin);
      if (!res?.success) {
        tab?.close();
        setPinError(describePinError(res));
        return;
      }
      if (mode === "view") {
        if (tab) {
          tab.opener = null;
          tab.location.href = res.signed_url;
        } else {
          window.open(res.signed_url, "_blank", "noopener,noreferrer");
        }
      } else {
        toast({ title: "Document deleted" });
        onDeleted?.();
      }
      close();
    } catch (err) {
      tab?.close();
      setPinError(err?.message || "Request failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setMode("view"); }}
        className={viewClassName}
        title="Locked: PIN required to view"
      >
        <Lock className="w-3.5 h-3.5" />
      </button>
      {showDelete && (
        <button
          type="button"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); setMode("delete"); }}
          className={deleteClassName}
          title="Delete (PIN required)"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
      <Dialog open={mode !== null} onOpenChange={(v) => { if (!v) close(); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock className="w-4 h-4" />
              {mode === "delete" ? "Delete Locked Document" : "Open Locked Document"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {mode === "delete"
                ? "Enter your Sensitive Document PIN to permanently delete this file."
                : "Enter your Sensitive Document PIN. The link works for 60 seconds."}
            </p>
            <Input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={PIN_LENGTH}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, PIN_LENGTH))}
              onKeyDown={(e) => e.key === "Enter" && submit()}
              className="font-mono text-center text-lg tracking-widest"
              autoFocus
            />
            {pinError && <p className="text-sm text-destructive">{pinError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close}>Cancel</Button>
            <Button
              variant={mode === "delete" ? "destructive" : "default"}
              onClick={submit}
              disabled={busy || pin.length !== PIN_LENGTH}
            >
              {busy ? "Checking..." : mode === "delete" ? "Delete" : "Open"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
