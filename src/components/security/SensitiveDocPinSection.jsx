import React, { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FileLock2, ShieldCheck } from "lucide-react";
import { PIN_LENGTH } from "@/lib/pinLockedDocTypes";
import { getSensitiveDocPinStatus, setSensitiveDocPin, describePinError } from "@/lib/pinLockedDocsApi";

/**
 * Set / change the Sensitive Document PIN (6 digits) used for PIN-locked
 * resident documents such as ACH / Credit Card Forms. Separate from the SSN PIN.
 * Renders nothing unless the server says this user may unlock
 * (sensitive_doc_pin_status().can_access); the role list lives only in SQL.
 */
export default function SensitiveDocPinSection({ open, disabled }) {
  const [status, setStatus] = useState(null);
  const [form, setForm] = useState({ current: "", next: "", confirm: "" });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const refresh = () => getSensitiveDocPinStatus().then(setStatus).catch(() => setStatus(null));

  useEffect(() => {
    if (open) refresh();
  }, [open]);

  if (!status?.can_access) return null;

  const digits = (v) => v.replace(/\D/g, "").slice(0, PIN_LENGTH);
  const re = new RegExp(`^\\d{${PIN_LENGTH}}$`);

  const save = async () => {
    setMessage(null);
    if (!re.test(form.next)) return setMessage({ type: "error", text: `PIN must be exactly ${PIN_LENGTH} digits` });
    if (form.next !== form.confirm) return setMessage({ type: "error", text: "PINs do not match" });
    if (status.has_pin && !re.test(form.current)) return setMessage({ type: "error", text: "Enter your current PIN" });
    setSaving(true);
    try {
      const res = await setSensitiveDocPin(status.has_pin ? form.current : null, form.next);
      if (!res?.success) {
        setMessage({ type: "error", text: describePinError(res) });
      } else {
        setMessage({ type: "success", text: "PIN saved" });
        setForm({ current: "", next: "", confirm: "" });
      }
      await refresh();
    } catch (e) {
      setMessage({ type: "error", text: e.message || "Save failed" });
    } finally {
      setSaving(false);
    }
  };

  const field = (key, label) => (
    <div>
      <label className="text-xs font-semibold text-muted-foreground">{label}</label>
      <Input
        type="password" inputMode="numeric" autoComplete="off" maxLength={PIN_LENGTH}
        className="mt-1 font-mono"
        value={form[key]}
        onChange={e => setForm(p => ({ ...p, [key]: digits(e.target.value) }))}
      />
    </div>
  );

  return (
    <div className="space-y-3 border-t pt-4">
      <div className="flex items-center gap-2">
        <FileLock2 className="w-4 h-4 text-red-600" />
        <p className="text-sm font-semibold">Sensitive Document PIN</p>
        {status.has_pin && (
          <span className="text-xs text-emerald-700 flex items-center gap-1">
            <ShieldCheck className="w-3 h-3" />Set
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {PIN_LENGTH} digits. Required to upload, open or delete ACH / Credit Card Forms. Different from your SSN PIN.
        5 wrong attempts locks you out for 15 minutes.
      </p>
      {status.locked && (
        <p className="text-xs text-red-600">
          PIN locked until {new Date(status.locked_until).toLocaleTimeString()}.
        </p>
      )}
      {status.has_pin && field("current", "CURRENT PIN")}
      {field("next", "NEW PIN")}
      {field("confirm", "CONFIRM NEW PIN")}
      {message && (
        <p className={`text-xs ${message.type === "error" ? "text-red-600" : "text-emerald-700"}`}>{message.text}</p>
      )}
      <Button onClick={save} disabled={saving || disabled} variant="outline" className="w-full">
        {saving ? "Saving..." : status.has_pin ? "Change PIN" : "Set PIN"}
      </Button>
    </div>
  );
}
