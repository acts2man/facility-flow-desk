import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { Lock } from "lucide-react";
import { isSensitiveDocType } from "@/lib/sensitiveDocTypes";
import { PIN_LENGTH, PIN_RE, pinDigits, PIN_NOT_SET_MESSAGE, PIN_WRONG_LENGTH_MESSAGE, canOpenLockedDocType } from "@/lib/pinPolicy";
import { describePinError } from "@/lib/pinLockedDocsApi";
import StorageLink from "@/components/ui/StorageLink";
import { openStorageFile } from "@/lib/storageUrls";

/**
 * SensitiveDocLink — drop-in replacement for an <a href={fileUrl} target="_blank">
 * that gates the open action behind the app's one PIN (pinPolicy.js) when the
 * document type is flagged as sensitive (isSensitiveDocType).
 *
 *   Non-sensitive type  → renders a StorageLink (an anchor that signs the link at click time once the file's
 *                         bucket is private; identical to a plain anchor while it is public).
 *   Sensitive type      → renders a button; click triggers getSSNPinStatus
 *                         (role check + PIN status) then a PIN modal that
 *                         calls verifySSNPin({ pin, resident_id, document_id }).
 *                         On success the file opens in a new tab and the
 *                         backend writes a SSNAccessLog row (action="reveal",
 *                         resident_id, document_id). Failed PIN / lockout
 *                         are handled and logged by verifySSNPin exactly
 *                         like the W-9 view flow.
 *
 * Same PIN and same shared 5-try / 15-minute lockout as every other PIN gate.
 */
export default function SensitiveDocLink({
  documentType,
  documentId,
  residentId,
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
    setVerifying(true);
    setPinError("");
    try {
      const res = await base44.functions.invoke("verifySSNPin", {
        pin,
        resident_id: residentId,
        document_id: documentId,
      });
      if (res?.data?.error) {
        setPinError(describePinError(res.data));
        return;
      }
      // Same call as before while the bucket is public (window.open with noopener); signs the link first once the
      // bucket is private. The PIN gate above is untouched.
      openStorageFile(fileUrl);
      setOpen(false);
      setPin("");
    } catch (err) {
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
