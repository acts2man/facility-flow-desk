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
import { hasActiveMasterCareProfile } from "@/lib/payerCanonical";
import { MASTERCARE_NAVIGATOR_TYPE, latestNavigatorContact } from "@/lib/residentContactTypes";

// MasterCare Care Navigator — header card under Personal Contact / Responsible
// Party. Shown ONLY when the resident has an active MasterCare billing profile
// (Long-Term or Recuperative, primary or not); renders nothing otherwise.
//
// Single source of truth: the navigator is a resident_contact row with
// type = "mastercare_navigator" (the same row the Contacts tab lists). This
// card reads the most recently added one and edits that same row. Query keys
// are shared with ResidentContactsSection / ResidentDetail so either surface
// refreshes the other. Optional by design — never required, not on any
// Billing checklist.

const emptyForm = { name: "", phone: "", email: "" };

function LinkRow({ icon: IconComponent, label, value, href }) {
  if (!value) return null;
  return (
    <div className="flex items-start gap-2 text-sm">
      <IconComponent className="w-3.5 h-3.5 text-muted-foreground mt-0.5 shrink-0" />
      <div className="min-w-0">
        <span className="text-muted-foreground text-xs block">{label}</span>
        {href ? (
          <a href={href} className="font-medium text-teal-800 underline underline-offset-2 break-all">{value}</a>
        ) : (
          <span className="font-medium text-foreground break-all">{value}</span>
        )}
      </div>
    </div>
  );
}

export default function MasterCareNavigatorCard({ residentId }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [formEmailError, setFormEmailError] = useState(null);

  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 30000,
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
    staleTime: 60000,
  });
  const isMasterCare = hasActiveMasterCareProfile(profiles, payerAliases);

  const { data: contacts = [] } = useQuery({
    queryKey: ["resident-contacts", residentId],
    queryFn: () => base44.entities.ResidentContact.filter({ resident_id: residentId }),
    enabled: !!residentId && isMasterCare,
  });
  const navigator = latestNavigatorContact(contacts);

  const saveMutation = useMutation({
    mutationFn: (data) => navigator
      ? base44.entities.ResidentContact.update(navigator.id, data)
      : base44.entities.ResidentContact.create({ ...data, resident_id: residentId, type: MASTERCARE_NAVIGATOR_TYPE }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-contacts", residentId] });
      setOpen(false);
    },
  });

  if (!isMasterCare) return null;

  const openEditor = () => {
    setForm(navigator
      ? { name: navigator.name || "", phone: navigator.phone || "", email: navigator.email || "" }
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

  const emailHref = navigator?.email && !emailError(navigator.email) ? `mailto:${navigator.email.trim()}` : null;

  return (
    <>
      <div className="rounded-lg border border-teal-200 bg-teal-50/60 px-4 py-3">
        <div className="flex items-center justify-between mb-2 gap-2">
          <p className="text-sm font-bold text-teal-900 uppercase tracking-wide">MasterCare Care Navigator</p>
          {navigator && (
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-teal-700 hover:text-teal-900 shrink-0" onClick={openEditor}>
              <Pencil className="w-3 h-3 mr-1" />Edit
            </Button>
          )}
        </div>
        {navigator ? (
          <div className="space-y-1.5">
            <LinkRow icon={User} label="Name" value={navigator.name} />
            <LinkRow icon={Phone} label="Phone" value={navigator.phone} href={telHref(navigator.phone)} />
            <LinkRow icon={Mail} label="Email" value={navigator.email} href={emailHref} />
          </div>
        ) : (
          <p className="text-xs text-teal-700 italic">
            No navigator on file —{" "}
            <button type="button" onClick={openEditor} className="not-italic font-medium underline underline-offset-2 hover:text-teal-900 py-1">
              Add
            </button>
          </p>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{navigator ? "Edit MasterCare Care Navigator" : "Add MasterCare Care Navigator"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">Saved as a "MasterCare Navigator" contact on the Contacts tab.</p>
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
                placeholder="navigator@example.com"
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
