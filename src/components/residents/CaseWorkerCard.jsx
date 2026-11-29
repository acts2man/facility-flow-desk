import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { User, Phone, Mail, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { emailError, EMAIL_ERROR_MESSAGE } from "@/lib/emailValidation";
import { telHref } from "@/lib/telHref";
import { CASEWORKER_TYPE, latestCaseworkerContact } from "@/lib/residentContactTypes";

// Case Worker — header card under the Case Worker slot. Shown for
// EVERY resident regardless of payer (not all residents are on MasterCare but
// many have a case worker from elsewhere). No billing reads or writes.
//
// The case worker is a resident_contact row with type = "caseworker" (the same
// row the Contacts tab lists). This card reads the most recently added one and
// edits that same row. Query keys are shared with ResidentContactsSection so
// either surface refreshes the other.

const emptyForm = { name: "", phone: "", email: "" };

function LinkRow({ icon: IconComponent, label, value, href }) {
  if (!value) return null;
  return (
    <div className="flex items-start gap-2 text-sm">
      <IconComponent className="w-3.5 h-3.5 text-muted-foreground mt-0.5 shrink-0" />
      <div className="min-w-0">
        <span className="text-muted-foreground text-xs block">{label}</span>
        {href ? (
          <a href={href} className="font-medium text-purple-800 underline underline-offset-2 break-all">{value}</a>
        ) : (
          <span className="font-medium text-foreground break-all">{value}</span>
        )}
      </div>
    </div>
  );
}

export default function CaseWorkerCard({ residentId }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [formEmailError, setFormEmailError] = useState(null);

  const { data: contacts = [] } = useQuery({
    queryKey: ["resident-contacts", residentId],
    queryFn: () => base44.entities.ResidentContact.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });
  const caseWorker = latestCaseworkerContact(contacts);

  const saveMutation = useMutation({
    mutationFn: (data) => caseWorker
      ? base44.entities.ResidentContact.update(caseWorker.id, data)
      : base44.entities.ResidentContact.create({ ...data, resident_id: residentId, type: CASEWORKER_TYPE }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-contacts", residentId] });
      setOpen(false);
    },
  });

  const openEditor = () => {
    setForm(caseWorker
      ? { name: caseWorker.name || "", phone: caseWorker.phone || "", email: caseWorker.email || "" }
      : emptyForm);
    setFormEmailError(null);
    saveMutation.reset();
    setOpen(true);
  };

  const handleSave = () => {
    const problem = emailError(form.email);
    if (problem) { setFormEmailError(problem); return; }
    saveMutation.mutate({
      name: form.name.trim(),
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
    });
  };

  const emailHref = caseWorker?.email && !emailError(caseWorker.email) ? `mailto:${caseWorker.email.trim()}` : null;

  return (
    <>
      <div className="rounded-lg border border-purple-200 bg-purple-50/60 px-4 py-3">
        <div className="flex items-center justify-between mb-2 gap-2">
          <p className="text-sm font-bold text-purple-900 uppercase tracking-wide">Case Worker</p>
          {caseWorker && (
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-purple-700 hover:text-purple-900 shrink-0" onClick={openEditor}>
              <Pencil className="w-3 h-3 mr-1" />Edit
            </Button>
          )}
        </div>
        {caseWorker ? (
          <div className="space-y-1.5">
            <LinkRow icon={User} label="Name" value={caseWorker.name} />
            <LinkRow icon={Phone} label="Phone" value={caseWorker.phone} href={telHref(caseWorker.phone)} />
            <LinkRow icon={Mail} label="Email" value={caseWorker.email} href={emailHref} />
          </div>
        ) : (
          <p className="text-xs text-purple-700 italic">
            No case worker on file —{" "}
            <button type="button" onClick={openEditor} className="not-italic font-medium underline underline-offset-2 hover:text-purple-900 py-1">
              Add
            </button>
          </p>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{caseWorker ? "Edit Case Worker" : "Add Case Worker"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">Saved as a "Caseworker" contact on the Contacts tab.</p>
            <div>
              <Label>Name *</Label>
              <Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className="mt-1" placeholder="Full name" />
            </div>
            <div>
              <Label>Phone</Label>
              <Input type="tel" inputMode="tel" value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} className="mt-1" placeholder="(916) 555-1234" />
            </div>
            <div>
              <Label>Email</Label>
              <Input
                type="email"
                value={form.email}
                onChange={e => { setForm(f => ({ ...f, email: e.target.value })); setFormEmailError(null); }}
                className={`mt-1 ${formEmailError ? "border-red-500 focus-visible:ring-red-500" : ""}`}
                placeholder="caseworker@example.com"
                aria-invalid={!!formEmailError}
              />
              {formEmailError && <p className="text-xs text-red-600 mt-1">{EMAIL_ERROR_MESSAGE}</p>}
            </div>
            {saveMutation.isError && (
              <p className="text-xs text-red-600">Could not save: {saveMutation.error?.message || "unknown error"}</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={!form.name.trim() || saveMutation.isPending}>
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
