import React, { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Lock } from "lucide-react";
import { PIN_LENGTH, pinDigits } from "@/lib/pinPolicy";

/**
 * The app's ONE PIN prompt (6 digits — src/lib/pinPolicy.js).
 *
 * Extracted verbatim from SSNField so every PIN-gated surface — resident SSN,
 * staff SSN, and the Administrative Personnel secrets — shows the same dialog,
 * the same copy, and the same error line. Purely presentational: it owns only
 * the transient PIN input, and hands the entered PIN to `onSubmit`. It never
 * calls a backend and never sees a revealed value.
 *
 * The PIN is cleared whenever the dialog closes, so it is never left in state
 * behind a closed dialog.
 *
 * Props:
 *   open         — bool
 *   onOpenChange — (bool) => void.  Called with false on Cancel / dismiss.
 *   description  — the line above the input ("Enter your PIN to view this SSN.")
 *   error        — error text to render under the input (or falsy)
 *   submitting   — bool; disables the button and swaps its label
 *   onSubmit     — (pin: string) => void.  Fired on Enter or the submit button.
 *   submitLabel  — default "Submit"
 *   busyLabel    — default "Verifying..."
 *   canSubmit    — optional extra precondition (e.g. a value field is filled)
 *   children     — optional extra fields rendered below the PIN input, for the
 *                  "PIN + new value" case.
 */
export default function PinPromptDialog({
  open,
  onOpenChange,
  description,
  error,
  submitting = false,
  onSubmit,
  submitLabel = "Submit",
  busyLabel = "Verifying...",
  canSubmit = true,
  children,
}) {
  const [pin, setPin] = useState("");

  useEffect(() => {
    if (!open) setPin("");
  }, [open]);

  const ready = pin.length === PIN_LENGTH && canSubmit && !submitting;
  const submit = () => { if (ready) onSubmit(pin); };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onOpenChange(false); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Lock className="w-4 h-4" />
            Enter Your {PIN_LENGTH}-Digit PIN
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{description}</p>
          {/*
            Keep this field out of browser/extension password managers. It stays
            type="password" so the PIN is masked, but a bare password input makes
            Chrome offer "Save password?" and silently autofill a saved credential
            — invisible either way, since the field renders as dots.

            autoComplete="one-time-code" marks it a transient code rather than a
            reusable credential, which suppresses BOTH the save prompt and autofill
            in Chrome and Safari. Do NOT use autoComplete="off" — Chrome ignores it
            on password-type inputs. The name is deliberately neither "password"
            nor "pin" so heuristic matchers do not claim it. data-lpignore is
            LastPass, data-1p-ignore is 1Password, data-form-type="other" is
            Dashlane.
          */}
          <Input
            type="password"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={PIN_LENGTH}
            value={pin}
            onChange={(e) => setPin(pinDigits(e.target.value))}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            className="font-mono text-center text-lg tracking-widest"
            name="ssc-pin-entry"
            autoComplete="one-time-code"
            spellCheck={false}
            data-form-type="other"
            data-lpignore="true"
            data-1p-ignore
            autoFocus
          />
          {children}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!ready}>
            {submitting ? busyLabel : submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
