import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import PinPromptDialog from "@/components/security/PinPromptDialog";
import { revealAdminSecret, saveAdminSecret, secretErrorMessage } from "@/lib/adminPersonnelData";
import { Eye, EyeOff, Pencil, ShieldAlert } from "lucide-react";

const REVEAL_SECONDS = 60;

// SSNs read as 123-45-6789; account and routing numbers are shown as entered.
function formatValue(field, raw) {
  if (!raw) return "";
  if (field !== "ssn") return raw;
  const d = String(raw).replace(/\D/g, "").slice(0, 9);
  if (d.length <= 3) return d;
  if (d.length <= 5) return `${d.slice(0, 3)}-${d.slice(3)}`;
  return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
}

/**
 * One PIN-gated secret on an Administrative Personnel record.
 *
 * Mirrors the resident/staff SSNField behaviour exactly — masked by default,
 * PIN prompt to reveal, full value for 60 seconds, then auto-hide — and reuses
 * the same PinPromptDialog so there is only one PIN experience in the app.
 *
 * HANDLING OF THE RAW VALUE (the reason this component is deliberately small):
 *   • The revealed plaintext lives in exactly one state slot, cleared by the
 *     countdown, by Hide, and by unmount. Nothing else ever holds it.
 *   • It is never logged, never put in a query key, never cached by React
 *     Query, and never sent anywhere — the only request that carries it is the
 *     save_admin_secret call the user explicitly triggered.
 *   • The update input is cleared the moment the dialog closes, on success and
 *     on failure alike.
 *
 * Props:
 *   personId  — admin_personnel.id
 *   field     — 'ssn' | 'bank_account' | 'bank_routing'
 *   label     — display label ("SSN", "Account number", …)
 *   last4     — the stored last-4, or null
 *   hasValue  — has_ssn / has_bank_account / has_bank_routing from the RPC
 *   onSaved   — called after a successful update so the parent can refetch
 */
export default function AdminSecretField({ personId, field, label, last4, hasValue, onSaved }) {
  const { toast } = useToast();

  const [mode, setMode] = useState(null); // 'reveal' | 'update' | null
  const [pinError, setPinError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [newValue, setNewValue] = useState("");
  const [revealed, setRevealed] = useState(null);
  const [countdown, setCountdown] = useState(0);
  const timerRef = useRef(null);

  const hide = useCallback(() => {
    setRevealed(null);
    setCountdown(0);
  }, []);

  // Countdown tick.
  useEffect(() => {
    if (countdown <= 0) return;
    timerRef.current = setTimeout(() => setCountdown(c => c - 1), 1000);
    return () => clearTimeout(timerRef.current);
  }, [countdown]);

  // Auto-hide when the timer runs out.
  useEffect(() => {
    if (countdown === 0 && revealed) setRevealed(null);
  }, [countdown, revealed]);

  // Belt-and-braces: never leave plaintext behind on unmount (e.g. the detail
  // panel is closed while a value is still revealed).
  useEffect(() => () => { setRevealed(null); setNewValue(""); }, []);

  const closeDialog = () => {
    setMode(null);
    setPinError("");
    setNewValue("");
  };

  const openDialog = (next) => {
    setPinError("");
    setNewValue("");
    setMode(next);
  };

  const handleReveal = async (pin) => {
    setSubmitting(true);
    setPinError("");
    try {
      const res = await revealAdminSecret({ pin, id: personId, field });
      if (res.error) {
        setPinError(secretErrorMessage(res));
        return;
      }
      setRevealed(res.value);
      setCountdown(REVEAL_SECONDS);
      closeDialog();
    } catch {
      setPinError("Could not reach the server. Try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdate = async (pin) => {
    const value = newValue.trim();
    if (!value) {
      setPinError(`Enter the new ${label.toLowerCase()}.`);
      return;
    }
    setSubmitting(true);
    setPinError("");
    try {
      const res = await saveAdminSecret({ pin, id: personId, field, value });
      if (res.error) {
        setPinError(secretErrorMessage(res));
        return;
      }
      closeDialog();
      hide();
      toast({ title: `${label} updated` });
      await onSaved?.();
    } catch {
      setPinError("Could not reach the server. Try again.");
    } finally {
      setSubmitting(false);
    }
  };

  // "Not on file" rather than an empty mask when nothing has been saved.
  const display = revealed
    ? formatValue(field, revealed)
    : hasValue
      ? `••••${last4 || "••••"}`
      : "Not on file";

  return (
    <>
      <div className="flex items-center gap-2 flex-wrap p-2 bg-muted/50 rounded-md">
        <ShieldAlert className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
        <span className="text-xs text-muted-foreground">{label}:</span>
        <span className={`font-mono text-sm ${hasValue || revealed ? "" : "text-muted-foreground"}`}>
          {display}
        </span>

        {revealed ? (
          <>
            <Button variant="ghost" size="icon" className="h-6 w-6" onClick={hide} title="Hide">
              <EyeOff className="w-3.5 h-3.5" />
            </Button>
            <span className="text-xs text-muted-foreground">auto-hides in {countdown}s</span>
          </>
        ) : (
          hasValue && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              onClick={() => openDialog("reveal")}
              title="Reveal"
            >
              <Eye className="w-3.5 h-3.5" />
            </Button>
          )
        )}

        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-xs ml-auto"
          onClick={() => openDialog("update")}
        >
          <Pencil className="w-3 h-3 mr-1" />
          Update
        </Button>
      </div>

      <PinPromptDialog
        open={mode === "reveal"}
        onOpenChange={closeDialog}
        description={`Enter your PIN to view this ${label.toLowerCase()}.`}
        error={pinError}
        submitting={submitting}
        onSubmit={handleReveal}
      />

      <PinPromptDialog
        open={mode === "update"}
        onOpenChange={closeDialog}
        description={`Enter your PIN and the new ${label.toLowerCase()}.`}
        error={pinError}
        submitting={submitting}
        onSubmit={handleUpdate}
        submitLabel="Save"
        busyLabel="Saving..."
        canSubmit={newValue.trim().length > 0}
      >
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">New {label.toLowerCase()}</Label>
          <Input
            className="font-mono"
            inputMode="numeric"
            autoComplete="off"
            value={newValue}
            onChange={(e) => setNewValue(e.target.value)}
            placeholder={field === "ssn" ? "123456789" : "Digits only"}
          />
        </div>
      </PinPromptDialog>
    </>
  );
}
