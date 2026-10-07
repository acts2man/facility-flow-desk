/**
 * The two PIN-gated secrets on a utility account or a license: the portal
 * password, and the portal security questions & answers.
 *
 * HANDLING OF THE RAW VALUE (why this component is deliberately small):
 *   • password_encrypted and security_qa_encrypted are never selected by the
 *     data layer, so neither ciphertext reaches the browser at all.
 *   • The revealed plaintext lives in exactly one state slot, cleared by the
 *     30-second countdown, by Hide, and by unmount. Nothing else holds it.
 *   • It is never logged, never used in a query key, never cached by React
 *     Query. The only requests that carry it are the two RPCs the user
 *     explicitly triggered.
 *
 * Mirrors AdminSecretField / SSNField and reuses the same PinPromptDialog, so
 * there is one PIN experience across the app.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import PinPromptDialog from "@/components/security/PinPromptDialog";
import {
  CREDENTIAL_FIELDS, credentialErrorMessage, getPinStatus, revealFacilityCredential,
  saveFacilityCredential,
} from "@/lib/facilityOperationsData";
import { fmtDateTime } from "@/components/carehome/operations/opsUi";
import { Check, Copy, Eye, EyeOff, HelpCircle, KeyRound, ShieldAlert } from "lucide-react";

const REVEAL_SECONDS = 30;

const SECURITY_QA_PLACEHOLDER =
  "Q: First pet's name / A: Lanigiro#1\nQ: City of birth / A: Sacramento";

// Everything that differs between the two secrets lives here, so the component
// below stays one code path.
const FIELD_SPEC = {
  [CREDENTIAL_FIELDS.PASSWORD]: {
    label: "Password",
    noun: "password",
    icon: ShieldAlert,
    multiline: false,
    setLabel: "Set password",
  },
  [CREDENTIAL_FIELDS.SECURITY_QA]: {
    label: "Security questions",
    noun: "security questions",
    icon: HelpCircle,
    multiline: true,
    setLabel: "Set security questions",
    hint: "One question and answer per line, e.g. “Q: First pet's name / A: Lanigiro#1”.",
  },
};

/** Cached PIN status for the signed-in user, shared by every credential row. */
export function useFacilityPinStatus() {
  return useQuery({
    queryKey: ["facility-ops", "pin-status"],
    queryFn: getPinStatus,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

/**
 * PIN + new-value prompt. Used two ways:
 *   • from SecretField, where the user types the new value here;
 *   • right after a brand-new record is inserted, where the value was already
 *     typed in the create form and only the PIN is still needed (`presetValue`).
 */
export function SetSecretDialog({
  open, onOpenChange, target, recordId, presetValue, onSaved,
  field = CREDENTIAL_FIELDS.PASSWORD,
}) {
  const { toast } = useToast();
  const spec = FIELD_SPEC[field];
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) { setValue(""); setError(""); }
  }, [open]);

  const submit = async (pin) => {
    const secret = presetValue !== undefined ? presetValue : value;
    if (!secret) { setError(`Enter the new ${spec.noun}.`); return; }
    if (!recordId) { setError("Save the record first, then set its credentials."); return; }
    setSubmitting(true);
    setError("");
    try {
      const res = await saveFacilityCredential({ pin, target, recordId, value: secret, field });
      if (res.error) { setError(credentialErrorMessage(res)); return; }
      setValue("");
      onOpenChange(false);
      toast({ title: `${spec.label} saved` });
      await onSaved?.();
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PinPromptDialog
      open={open}
      onOpenChange={() => onOpenChange(false)}
      description={
        presetValue !== undefined
          ? `Enter your PIN to store the ${spec.noun} for this record.`
          : `Enter your PIN and the new ${spec.noun}.`
      }
      error={error}
      submitting={submitting}
      onSubmit={submit}
      submitLabel="Save"
      busyLabel="Saving..."
      canSubmit={presetValue !== undefined ? !!presetValue : value.trim().length > 0}
    >
      {presetValue === undefined && (
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">New {spec.noun}</Label>
          {spec.multiline ? (
            <Textarea
              rows={5}
              className="font-mono text-xs"
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={SECURITY_QA_PLACEHOLDER}
            />
          ) : (
            <Input
              type="password"
              autoComplete="new-password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="Portal password"
            />
          )}
          {spec.hint && <p className="text-[11px] text-muted-foreground">{spec.hint}</p>}
        </div>
      )}
    </PinPromptDialog>
  );
}

/**
 * One PIN-gated secret on one record.
 *
 * Props:
 *   target     — 'utility' | 'license'
 *   field      — 'password' | 'security_qa'
 *   recordId   — the row's id
 *   last4      — password_last4 (password field only), or null
 *   updatedAt  — password_updated_at / security_qa_updated_at, or null
 *   pinStatus  — result of useFacilityPinStatus()
 *   onSaved    — called after a successful save so the parent can refetch
 */
export function SecretField({
  target, recordId, last4, updatedAt, pinStatus, onSaved, field = CREDENTIAL_FIELDS.PASSWORD,
}) {
  const spec = FIELD_SPEC[field];
  const [pinOpen, setPinOpen] = useState(false);
  const [setOpen, setSetOpen] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [revealed, setRevealed] = useState(null);
  const [copied, setCopied] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const timerRef = useRef(null);

  const hide = useCallback(() => { setRevealed(null); setCountdown(0); setCopied(false); }, []);

  useEffect(() => {
    if (countdown <= 0) return;
    timerRef.current = setTimeout(() => setCountdown(c => c - 1), 1000);
    return () => clearTimeout(timerRef.current);
  }, [countdown]);

  // Auto re-mask the moment the timer runs out.
  useEffect(() => {
    if (countdown === 0 && revealed) { setRevealed(null); setCopied(false); }
  }, [countdown, revealed]);

  // Never leave plaintext behind when the row collapses or the tab changes.
  useEffect(() => () => setRevealed(null), []);

  const handleReveal = async (pin) => {
    setSubmitting(true);
    setError("");
    try {
      const res = await revealFacilityCredential({ pin, target, recordId, field });
      if (res.error) { setError(credentialErrorMessage(res)); return; }
      setRevealed(res.value);
      setCountdown(REVEAL_SECONDS);
      setPinOpen(false);
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(revealed);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const isPassword = field === CREDENTIAL_FIELDS.PASSWORD;
  // The password row proves itself with last4; security questions have no last4
  // column, so the timestamp is the only "on file" signal.
  const hasValue = isPassword ? (!!last4 || !!updatedAt) : !!updatedAt;
  const canAccess = pinStatus?.can_access === true;
  const hasPin = pinStatus?.has_pin === true;
  const Icon = spec.icon;

  const maskedLabel = hasValue
    ? (isPassword ? `••••${last4 || "••••"}` : "Set")
    : "Not set";

  return (
    <>
      <div className="p-2 bg-muted/50 rounded-md space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <Icon className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
          <span className="text-xs text-muted-foreground">{spec.label}:</span>

          {/* Multi-line secrets render in their own block below, so the header
              line always stays a single row. */}
          {revealed && !spec.multiline ? (
            <span className="font-mono text-sm break-all">{revealed}</span>
          ) : (
            <span className={`font-mono text-sm ${hasValue ? "" : "text-muted-foreground"}`}>
              {revealed ? "Revealed" : maskedLabel}
            </span>
          )}

          {hasValue && !revealed && updatedAt && (
            <span className="text-[11px] text-muted-foreground">updated {fmtDateTime(updatedAt)}</span>
          )}

          {/* Reveal / Save controls are hidden outright when the user is not
              authorized for credential access. */}
          {canAccess && hasPin && (
            revealed ? (
              <>
                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={copy} title="Copy">
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                </Button>
                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={hide} title="Hide">
                  <EyeOff className="w-3.5 h-3.5" />
                </Button>
                <span className="text-xs text-muted-foreground">re-masks in {countdown}s</span>
              </>
            ) : (
              <>
                {hasValue && (
                  <Button
                    variant="ghost" size="icon" className="h-6 w-6" title="Reveal"
                    onClick={() => { setError(""); setPinOpen(true); }}
                  >
                    <Eye className="w-3.5 h-3.5" />
                  </Button>
                )}
                <Button
                  variant="ghost" size="sm" className="h-6 px-2 text-xs ml-auto"
                  onClick={() => setSetOpen(true)}
                >
                  <KeyRound className="w-3 h-3 mr-1" />
                  {hasValue ? "Change" : spec.setLabel}
                </Button>
              </>
            )
          )}

          {canAccess && !hasPin && (
            <span className="text-[11px] text-amber-600 ml-auto">
              Set your 6-digit PIN in your profile menu to view or change stored credentials.
            </span>
          )}
        </div>

        {revealed && spec.multiline && (
          <pre className="font-mono text-xs whitespace-pre-wrap break-words bg-background border border-border rounded p-2">
            {revealed}
          </pre>
        )}
      </div>

      <PinPromptDialog
        open={pinOpen}
        onOpenChange={() => { setPinOpen(false); setError(""); }}
        description={`Enter your PIN to view the ${spec.noun} for this record.`}
        error={error}
        submitting={submitting}
        onSubmit={handleReveal}
      />

      <SetSecretDialog
        open={setOpen}
        onOpenChange={setSetOpen}
        target={target}
        recordId={recordId}
        field={field}
        onSaved={onSaved}
      />
    </>
  );
}

/**
 * The password + security-questions pair as one block — what both the Utilities
 * and Licenses row detail render.
 */
export default function FacilityCredentialBlock({
  target, recordId, last4, passwordUpdatedAt, securityQaUpdatedAt, pinStatus, onSaved,
}) {
  return (
    <div className="grid gap-2 lg:grid-cols-2">
      <SecretField
        target={target}
        field={CREDENTIAL_FIELDS.PASSWORD}
        recordId={recordId}
        last4={last4}
        updatedAt={passwordUpdatedAt}
        pinStatus={pinStatus}
        onSaved={onSaved}
      />
      <SecretField
        target={target}
        field={CREDENTIAL_FIELDS.SECURITY_QA}
        recordId={recordId}
        updatedAt={securityQaUpdatedAt}
        pinStatus={pinStatus}
        onSaved={onSaved}
      />
    </div>
  );
}
