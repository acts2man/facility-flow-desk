import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { Lock } from "lucide-react";
import { isSensitiveDocType } from "@/lib/sensitiveDocTypes";
import { PIN_LENGTH, PIN_RE, pinDigits, PIN_NOT_SET_MESSAGE, PIN_WRONG_LENGTH_MESSAGE, canOpenLockedDocType } from "@/lib/pinPolicy";
import { describePinError, viewPinLockedDoc } from "@/lib/pinLockedDocsApi";
import StorageLink from "@/components/ui/StorageLink";

/**
 * SensitiveDocLink — drop-in replacement for an <a href={fileUrl} target="_blank">
 * that gates the open action behind the app's one PIN (pinPolicy.js) when the
 * document type is flagged as sensitive (isSensitiveDocType).
 *
 *   Non-sensitive type  → renders a StorageLink (an anchor that signs the link at click time once the file's
 *                         bucket is private; identical to a plain anchor while it is public).
 *   Sensitive type      → renders a button; click triggers getSSNPinStatus
 *                         (role check + PIN status) then a PIN modal that
 *                         asks the sensitive-doc-access edge function to view
 *                         the document. The server re-checks the PIN and the
 *                         caller's role for THIS document type, logs the open,
 *                         and returns a 60-second signed link. The stored file
 *                         link itself no longer opens from a browser: the file
 *                         is locked in storage (migration 20261216003000).
 *
 * Same PIN and same shared 5-try / 15-minute lockout as every other PIN gate.
 */
export default function SensitiveDocLink({
  documentType,
  documentId,
  residentId: _residentId, // kept for callers; the server reads the resident from the document row
  fileUrl,
  className,
  children,
  title,
  ...anchorProps
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState("");
  const [verifying, setVerifying] = useState(false);

  const sensitive = isSensitiveDocType(documentType);

  if (!sensitive) {
    // No link stored: keep the old (inert) anchor so the row still renders exactly as before.
    if (!fileUrl) {
      return (
        <a
          href={fileUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={className}
          title={title}
          {...anchorProps}
        >
          {children}
        </a>
      );
    }
    return (
      <StorageLink
        value={fileUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
        title={title}
        {...anchorProps}
      >
        {children}
      </StorageLink>
    );
  }

  const startGate = async (e) => {
    e.preventDefault?.();
    e.stopPropagation?.();

    // Check role + PIN status before opening the modal — mirrors SSNField.
    let status;
    try {
      const res = await base44.functions.invoke("getSSNPinStatus", {});
      status = res?.data;
    } catch (err) {
      toast({ title: "Could not check PIN status", description: err.message, variant: "destructive" });
      return;
    }
    // Cheema packet / Social Security Card carry an SSN, so a Team Lead may open them;
    // ACH / Credit Card forms and staff ACH files stay locked to her (canOpenLockedDocType).
    if (!canOpenLockedDocType(status, documentType)) {
      toast({ title: "You don't have permission to view this document.", variant: "destructive" });
      return;
    }
    if (!status.has_pin) {
      toast({
        title: "PIN required",
        description: PIN_NOT_SET_MESSAGE,
        variant: "destructive",
      });
      return;
    }
    if (status.locked) {
      const until = status.locked_until ? new Date(status.locked_until).toLocaleTimeString() : "";
      toast({ title: "PIN locked", description: until ? `Try again at ${until}.` : "Try again later.", variant: "destructive" });
      return;
    }
    setPin("");
    setPinError("");
    setOpen(true);
  };

  const submitPin = async () => {
    if (!PIN_RE.test(pin)) {
      setPinError(PIN_WRONG_LENGTH_MESSAGE);
      return;
    }
    // Open the tab now, inside the click, so pop-up blockers allow it; point it at the signed link
    // once the server answers.
    const tab = window.open("", "_blank");
    setVerifying(true);
    setPinError("");
    try {
      const res = await viewPinLockedDoc(documentId, pin);
      if (!res?.success) {
        tab?.close();
        setPinError(describePinError(res));
        return;
      }
      if (tab) {
        try { tab.opener = null; } catch { /* the navigation below still works */ }
        tab.location.href = res.signed_url;
      } else {
        window.open(res.signed_url, "_blank", "noopener,noreferrer");
      }
      setOpen(false);
      setPin("");
    } catch (err) {
      tab?.close();
      setPinError(err?.message || "Error");
    } finally {
      setVerifying(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={startGate}
        className={className}
        title={title || "PIN required to view"}
      >
        {children}
      </button>
      <Dialog open={open} onOpenChange={(v) => { if (!v) { setOpen(false); setPin(""); setPinError(""); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock className="w-4 h-4" />
              Enter Your {PIN_LENGTH}-Digit PIN
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              This document contains sensitive information. Enter your PIN to view.
            </p>
            <Input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={PIN_LENGTH}
              value={pin}
              onChange={(e) => setPin(pinDigits(e.target.value))}
              onKeyDown={(e) => e.key === "Enter" && submitPin()}
              className="font-mono text-center text-lg tracking-widest"
              autoFocus
            />
            {pinError && <p className="text-sm text-destructive">{pinError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setOpen(false); setPin(""); setPinError(""); }}>
              Cancel
            </Button>
            <Button onClick={submitPin} disabled={verifying || pin.length !== PIN_LENGTH}>
              {verifying ? "Verifying..." : "Submit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
