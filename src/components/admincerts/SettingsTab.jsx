import React, { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { validateSettings } from "@/lib/adminCertificates";
import { saveSettings } from "@/lib/adminCertificatesData";
import { useInvalidateAdminCert } from "@/hooks/useAdminCertData";

const FIELDS = [
  { key: "heads_up_days", label: "Heads-up (days before expiration)", help: "Gray badge: time to start the 40 hours." },
  { key: "window_days", label: "Window opens (days before expiration)", help: "Amber badge." },
  { key: "due_days", label: "Due now (days before expiration)", help: "Orange badge." },
  { key: "escalate_days", label: "Escalate (days before expiration)", help: "Reserved for reminders; it changes no colour on these screens." },
  { key: "late_fee_amount", label: "Late fee ($)", help: "Shown on the red badge once the date has passed." },
];
const toForm = (s) => Object.fromEntries(FIELDS.map((f) => [f.key, s?.[f.key] ?? ""]).map(([k, v]) => [k, String(v)]));

/** The five adjustable numbers (admin_cert_settings, one row). Every colour on the other screens reads them. */
export default function SettingsTab({ settings }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const [form, setForm] = useState(toForm(settings));
  const [errors, setErrors] = useState({});
  useEffect(() => { setForm(toForm(settings)); }, [settings]);
  const save = useMutation({
    mutationFn: () => saveSettings(form),
    onSuccess: () => { invalidate(); toast({ title: "Settings saved" }); },
    onError: (e) => toast({ title: "Could not save the settings", description: e.message, variant: "destructive" }),
  });
  const submit = () => {
    const errs = validateSettings(form);
    setErrors(errs);
    if (!Object.keys(errs).length) save.mutate();
  };
  if (!settings) return <p className="text-sm text-muted-foreground">Settings have not loaded.</p>;
  return (
    <Card data-testid="settings-tab">
      <CardContent className="p-5 max-w-xl space-y-4">
        {FIELDS.map((f) => (
          <div key={f.key} className="space-y-1">
            <Label htmlFor={`set-${f.key}`}>{f.label}</Label>
            <Input id={`set-${f.key}`} inputMode="decimal" value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
            <p className="text-xs text-muted-foreground">{f.help}</p>
            {errors[f.key] && <p className="text-xs text-red-600">{errors[f.key]}</p>}
          </div>
        ))}
        <Button onClick={submit} disabled={save.isPending}>{save.isPending ? "Saving…" : "Save settings"}</Button>
      </CardContent>
    </Card>
  );
}
