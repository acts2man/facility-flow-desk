import React, { useState, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { canAccessSSN } from "@/lib/permissions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import PinPromptDialog from "@/components/security/PinPromptDialog";
import { PIN_RE, PIN_NOT_SET_MESSAGE, PIN_WRONG_LENGTH_MESSAGE } from "@/lib/pinPolicy";
import { Eye, EyeOff, Pencil, ShieldAlert, X } from "lucide-react";

const REVEAL_SECONDS = 60;

function formatSSN(digits) {
  if (!digits) return "";
  const d = digits.replace(/\D/g, "").slice(0, 9);
  if (d.length <= 3) return d;
  if (d.length <= 5) return `${d.slice(0, 3)}-${d.slice(3)}`;
  return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
}

/**
 * SSNField — shared SSN display/edit component used everywhere SSN appears.
 *
 * Behaviour:
 *  - Hidden entirely unless canAccessSSN(functionalRole, platformRole) is true
 *    (executive_director / resident_services_coordinator / app_manager / platform admin).
 *  - Default mask: ●●●-●●-XXXX (last 4 from `last4` prop).
 *  - Reveal button → PIN modal → shows full SSN for 60s.
 *  - Edit button → PIN modal → 60s editable input → onSave({ encrypted, last4, ssn, pin }).
 *  - All access events are logged server-side via revealSSN/editSSN.
 *
 * IMPORTANT — this component NEVER persists anything itself. edit_ssn() only
 * encrypts and returns; the caller's `onSave` is what writes. So `onSave` is
 * MANDATORY to use the Edit flow: without it there is nothing to save to, and
 * the field refuses rather than reporting a success that never happened.
 *
 * Props:
 *   encrypted   — current ssn_encrypted string (or null)
 *   last4       — current ssn_last4 string (or null)
 *   residentId  — optional, for audit log
 *   policyId    — optional, for audit log
 *   staffId     — optional, for audit log
 *   onSave      — async ({ encrypted, last4, ssn, pin }) => void.  REQUIRED to
 *                 persist an edit; if omitted the Edit button is not rendered
 *                 and the field is read-only.
 *                 `encrypted`/`last4` come back from edit_ssn(); `ssn` (raw 9
 *                 digits) and `pin` are also handed over so a caller whose write
 *                 goes through a PIN-gated, server-side RPC (e.g.
 *                 save_staff_tax_id) can re-authenticate that write. Must THROW
 *                 on failure — a resolved promise is taken as "saved".
 *   label       — optional label text (default "SSN")
 *   compact     — bool, render compact inline form
 */
export default function SSNField({
  encrypted, last4, residentId, policyId, staffId,
  onSave, label = "SSN", compact = false,
}) {
  const { user, functionalRole } = useAuth();
  const { toast } = useToast();

  const [pinDialog, setPinDialog] = useState(null); // 'reveal' | 'edit' | null
  const [pinError, setPinError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [revealedSSN, setRevealedSSN] = useState(null);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState("");
  const [countdown, setCountdown] = useState(0);
  const [pinStatus, setPinStatus] = useState(null);
  const [editPin, setEditPin] = useState("");
  const timerRef = useRef(null);

  // Countdown timer
  useEffect(() => {
    if (countdown <= 0) return;
    timerRef.current = setTimeout(() => setCountdown(c => c - 1), 1000);
    return () => clearTimeout(timerRef.current);
  }, [countdown]);

  // Auto-mask when timer hits zero
  useEffect(() => {
    if (countdown === 0 && (revealedSSN || editing)) {
      setRevealedSSN(null);
      setEditing(false);
      setEditValue("");
    }
  }, [countdown, revealedSSN, editing]);

  // Hide entirely for unauthorized roles
  if (!canAccessSSN(functionalRole, user?.role)) return null;

  // Fetch PIN status on mount (cached on first reveal/edit attempt)
  const ensurePinStatus = async () => {
    if (pinStatus) return pinStatus;
    const res = await base44.functions.invoke("getSSNPinStatus", {});
    setPinStatus(res.data);
    return res.data;
  };

  const openPinDialog = async (mode) => {
    const status = await ensurePinStatus();
    if (!status?.can_access) {
      toast({ title: "Not authorized", variant: "destructive" });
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
      const until = new Date(status.locked_until).toLocaleTimeString();
      toast({
        title: "PIN locked",
        description: `Try again at ${until}.`,
        variant: "destructive",
      });
      return;
    }
    setPinError("");
    setPinDialog(mode);
  };

  const handleHide = () => {
    setRevealedSSN(null);
    setEditing(false);
    setEditValue("");
    setCountdown(0);
  };

  // `pin` is owned by PinPromptDialog and handed in here; it is never stored on
  // this component except for the brief window the edit flow needs it (editPin).
  const submitPin = async (pin) => {
    if (!PIN_RE.test(pin)) {
      setPinError(PIN_WRONG_LENGTH_MESSAGE);
      return;
    }
    setSubmitting(true);
    setPinError("");
    try {
      if (pinDialog === "reveal") {
        if (!encrypted) {
          setPinError("No SSN on file");
          setSubmitting(false);
          return;
        }
        const res = await base44.functions.invoke("revealSSN", {
          pin, encrypted,
          resident_id: residentId, policy_id: policyId, staff_id: staffId,
        });
        if (res.data.error) throw new Error(res.data.error);
        setRevealedSSN(res.data.ssn);
        setCountdown(REVEAL_SECONDS);
        setPinDialog(null);
      } else if (pinDialog === "edit") {
        // Verify PIN by fetching once with a placeholder reveal? No — instead, we just
        // open the edit field. PIN is required again at Save time via editSSN.
        // Simpler UX: we accept the PIN here, store it briefly, and use it for editSSN.
        setEditing(true);
        setEditValue(encrypted ? "" : "");  // start empty — user types fresh
        setCountdown(REVEAL_SECONDS);
        setPinDialog(null);
        // Stash the PIN in state for the save call
        setEditPin(pin);
      }
    } catch (err) {
      const msg = err?.response?.data?.error || err?.message || "Error";
      if (msg === "INVALID_PIN") {
        const remaining = err?.response?.data?.attempts_remaining;
        setPinError(`Incorrect PIN. ${remaining ?? 0} attempts remaining.`);
      } else if (msg === "LOCKED") {
        setPinError("Locked due to too many failed attempts. Try again in 15 minutes.");
        setPinStatus(null); // refresh next time
      } else {
        setPinError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async () => {
    // A save handler is REQUIRED. editSSN only encrypts and returns the
    // ciphertext — it persists NOTHING — so without an onSave there is nowhere
    // for the number to go. The old code called `onSave?.(...)` and then toasted
    // "SSN updated" unconditionally, which told the user a missing handler had
    // saved. Refuse up front instead, before the edit even reaches the backend.
    if (typeof onSave !== "function") {
      toast({
        title: "Cannot save",
        description: "This field is read-only here.",
        variant: "destructive",
      });
      return;
    }
    const cleaned = editValue.replace(/\D/g, "");
    if (cleaned.length !== 9) {
      toast({ title: "SSN must be 9 digits", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const res = await base44.functions.invoke("editSSN", {
        pin: editPin,
        new_ssn: cleaned,
        resident_id: residentId,
        policy_id: policyId,
        staff_id: staffId,
      });
      if (res.data.error) throw new Error(res.data.error);
      // The ONLY path to "SSN updated": onSave resolved, i.e. the caller's write
      // actually went through. If it throws we fall into the catch below and the
      // user is told the save failed. `ssn`/`pin` let a caller re-authenticate a
      // PIN-gated server-side write; both stay inside this browser tab.
      await onSave({
        encrypted: res.data.encrypted,
        last4: res.data.last4,
        ssn: cleaned,
        pin: editPin,
      });
      setEditing(false);
      setEditValue("");
      setEditPin("");
      setCountdown(0);
      toast({ title: "SSN updated" });
    } catch (err) {
      const msg = err?.response?.data?.error || err?.message || "Save failed";
      toast({ title: "Save failed", description: msg, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  const maskedDisplay = last4 ? `●●●-●●-${last4}` : (encrypted ? "●●●-●●-••••" : "(none on file)");

  return (
    <>
      <div className={`flex items-center gap-2 ${compact ? "" : "p-2 bg-muted/50 rounded-md"}`}>
        <ShieldAlert className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
        <span className="text-xs text-muted-foreground">{label}:</span>
        {editing ? (
          <>
            <Input
              className="font-mono h-8 max-w-[150px]"
              placeholder="123-45-6789"
              value={formatSSN(editValue)}
              onChange={(e) => setEditValue(e.target.value.replace(/\D/g, "").slice(0, 9))}
              autoFocus
              maxLength={11}
            />
            <Button size="sm" onClick={handleSaveEdit} disabled={submitting} className="h-7">
              {submitting ? "Saving..." : "Save"}
            </Button>
            <Button size="sm" variant="ghost" onClick={handleHide} className="h-7">
              <X className="w-3.5 h-3.5" />
            </Button>
            <span className="text-xs text-muted-foreground ml-1">{countdown}s</span>
          </>
        ) : revealedSSN ? (
          <>
            <span className="font-mono text-sm">{formatSSN(revealedSSN)}</span>
            <Button variant="ghost" size="icon" className="h-6 w-6" onClick={handleHide} title="Hide">
              <EyeOff className="w-3.5 h-3.5" />
            </Button>
            <span className="text-xs text-muted-foreground">auto-hides in {countdown}s</span>
          </>
        ) : (
          <>
            <span className="font-mono text-sm">{maskedDisplay}</span>
            {encrypted && (
              <Button variant="ghost" size="icon" className="h-6 w-6"
                      onClick={() => openPinDialog("reveal")} title="Reveal">
                <Eye className="w-3.5 h-3.5" />
              </Button>
            )}
            {onSave && (
              <Button variant="ghost" size="icon" className="h-6 w-6"
                      onClick={() => openPinDialog("edit")} title="Edit">
                <Pencil className="w-3.5 h-3.5" />
              </Button>
            )}
          </>
        )}
      </div>

      <PinPromptDialog
        open={!!pinDialog}
        onOpenChange={() => { setPinDialog(null); setPinError(""); }}
        description={pinDialog === "edit"
          ? "Enter your PIN to edit this SSN."
          : "Enter your PIN to view this SSN."}
        error={pinError}
        submitting={submitting}
        onSubmit={submitPin}
      />
    </>
  );
}