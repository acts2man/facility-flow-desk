import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { Lock } from "lucide-react";
import { isSensitiveDocType } from "@/lib/sensitiveDocTypes";

/**
 * SensitiveDocLink — drop-in replacement for an <a href={fileUrl} target="_blank">
 * that gates the open action behind the existing SSN PIN flow when the
 * document type is flagged as sensitive (isSensitiveDocType).
 *
 *   Non-sensitive type  → renders a plain anchor; opens like normal.
 *   Sensitive type      → renders a button; click triggers getSSNPinStatus
 *                         (role check + PIN status) then a PIN modal that
 *                         calls verifySSNPin({ pin, resident_id, document_id }).
 *                         On success the file opens in a new tab and the
 *                         backend writes a SSNAccessLog row (action="reveal",
 *                         resident_id, document_id). Failed PIN / lockout
 *                         are handled and logged by verifySSNPin exactly
 *                         like the W-9 view flow.
 *
 * No new PIN, no new log table — same gate as SSN access.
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
    if (!status?.can_access) {
      toast({ title: "You don't have permission to view this document.", variant: "destructive" });
      return;
    }
    if (!status.has_pin) {
      toast({
        title: "PIN required",
        description: "Set your SSN access PIN in your profile before viewing this document.",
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
    if (!/^\d{4}$/.test(pin)) {
      setPinError("PIN must be 4 digits");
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
      if (res?.data?.error) throw new Error(res.data.error);
      window.open(fileUrl, "_blank", "noopener,noreferrer");
      setOpen(false);
      setPin("");
    } catch (err) {
      const msg = err?.response?.data?.error || err?.message || "Error";
      if (msg === "INVALID_PIN") {
        const remaining = err?.response?.data?.attempts_remaining;
        setPinError(`Incorrect PIN. ${remaining ?? 0} attempts remaining.`);
      } else if (msg === "LOCKED") {
        setPinError("Locked due to too many failed attempts. Try again in 15 minutes.");
      } else if (msg === "PIN_NOT_SET") {
        setPinError("Set your SSN access PIN in your profile first.");
      } else {
        setPinError(msg);
      }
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
              Enter Your 4-Digit PIN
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
              maxLength={4}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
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
            <Button onClick={submitPin} disabled={verifying || pin.length !== 4}>
              {verifying ? "Verifying..." : "Submit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
