import React, { useState, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { resolveLoggedEffort } from "@/lib/collectionEffort";
import { Paperclip, X, AlertTriangle } from "lucide-react";

/**
 * LogContactDialog
 *
 * Logs a CollectionEffort for a case. Routed through the logCollectionEffort
 * backend function so the case-counter side effects (last_attempt_date,
 * attempt_count, next_follow_up_date, last_activity_at) and dispute-alert
 * auto-creation all run server-side. After the effort is created, we patch
 * any fields the backend doesn't accept (attachment_urls, exact contact_method
 * when method=text, contact_relationship) with a follow-up update.
 *
 * Disposition list maps each user-facing label to the backend's
 * (action_type, outcome, contact_method, relationship hint) tuple. Some
 * dispositions prompt for additional structured data:
 *   - "Promised to pay" / "Payment arranged" → amount_promised + promise_date,
 *     and create a PromiseToPay record after the effort lands.
 *   - "Partial payment received" → amount_collected, payment_method,
 *     payment_reference (case stays open since status != closed for partials).
 *
 * Attachments upload directly to Supabase Storage (billing-documents) → public URL,
 * stored on attachment_urls and rendered later via direct <a href> (the
 * invoice-attachment / LOA-document pattern).
 */

const DISPOSITIONS = [
  { value: "spoke_payer",      label: "Spoke to payer",            method: "phone",    outcome: "spoke_to_rp",        relationship: "Billing Contact",  actionType: "called" },
  { value: "spoke_family",     label: "Spoke to family",           method: "phone",    outcome: "spoke_to_rp",        relationship: "Responsible Party",actionType: "called" },
  { value: "spoke_resident",   label: "Spoke to resident",         method: "phone",    outcome: "spoke_to_rp",        relationship: "Resident",         actionType: "called" },
  { value: "voicemail",        label: "Left voicemail",            method: "phone",    outcome: "left_voicemail",                                       actionType: "called" },
  { value: "no_answer",        label: "No answer",                 method: "phone",    outcome: "no_answer",                                            actionType: "called" },
  { value: "email_sent",       label: "Email sent",                method: "email",    outcome: "other",                                                actionType: "emailed" },
  { value: "text_sent",        label: "Text sent",                 method: "text",     outcome: "other",                                                actionType: "other" },
  { value: "promised",         label: "Promised to pay",           method: "phone",    outcome: "payment_promised",                                     actionType: "called", promptsPTP: true },
  { value: "arranged",         label: "Payment arranged",          method: "phone",    outcome: "payment_promised",                                     actionType: "called", promptsPTP: true },
  { value: "partial_payment",  label: "Partial payment received",  method: "other",    outcome: "payment_received",                                     actionType: "other",  promptsAmount: true },
  { value: "disputed",         label: "Disputed",                  method: "phone",    outcome: "disputed",                                             actionType: "called" },
  { value: "refused",          label: "Refused to pay",            method: "phone",    outcome: "refused",                                              actionType: "called" },
  { value: "bad_contact",      label: "Wrong number / bad contact",method: "phone",    outcome: "bad_contact",                                          actionType: "called" },
  { value: "other",            label: "Other",                     method: "other",    outcome: "other",                                                actionType: "other" },
];

const METHOD_OPTIONS = [
  { value: "phone",     label: "Phone" },
  { value: "text",      label: "Text" },
  { value: "email",     label: "Email" },
  { value: "in_person", label: "In person" },
  { value: "mail",      label: "Mail" },
  { value: "other",     label: "Other" },
];

const PAYMENT_METHODS = [
  { value: "check",       label: "Check" },
  { value: "ach",         label: "ACH" },
  { value: "cash",        label: "Cash" },
  { value: "card",        label: "Card" },
  { value: "money_order", label: "Money Order" },
];

export default function LogContactDialog({
  open,
  onOpenChange,
  collectionCase,
  residentName,
  /**
   * Fired after the effort is committed. The worklist uses it to close out the
   * `collections_worklist_item` rows this case put on today's list — a logged
   * contact IS the work the row was asking for.
   */
  onLogged,
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const fileInputRef = useRef(null);

  const [form, setForm] = useState({
    disposition: "spoke_payer",
    contact_method: "phone",
    contact_name: "",
    contact_relationship: "Billing Contact",
    contact_phone: "",
    contact_email: "",
    notes: "",
    follow_up_date: "",
    amount_promised: "",
    promise_date: "",
    amount_collected: "",
    payment_method: "",
    payment_reference: "",
    dispute_reason: "",
  });
  const [attachments, setAttachments] = useState([]); // [{file, name, uploading, url}]
  const [submitError, setSubmitError] = useState(null);

  useEffect(() => {
    if (open) {
      setForm({
        disposition: "spoke_payer",
        contact_method: "phone",
        contact_name: "",
        contact_relationship: "Billing Contact",
        contact_phone: "",
        contact_email: "",
        notes: "",
        follow_up_date: "",
        amount_promised: "",
        promise_date: "",
        amount_collected: "",
        payment_method: "",
        payment_reference: "",
        dispute_reason: "",
      });
      setAttachments([]);
      setSubmitError(null);
    }
  }, [open]);

  const disposition = DISPOSITIONS.find(d => d.value === form.disposition) || DISPOSITIONS[0];

  // When disposition changes, sync method + relationship defaults — operator
  // can still override either dropdown after the fact.
  useEffect(() => {
    setForm(f => ({
      ...f,
      contact_method: disposition.method,
      contact_relationship: disposition.relationship ?? f.contact_relationship,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.disposition]);

  const handleFileChange = (e) => {
    const files = Array.from(e.target.files || []);
    setAttachments(prev => [...prev, ...files.map(f => ({ file: f, name: f.name, uploading: false, url: null }))]);
    e.target.value = "";
  };
  const removeAttachment = (idx) => setAttachments(prev => prev.filter((_, i) => i !== idx));

  const uploadAttachments = async () => {
    const urls = [];
    for (let i = 0; i < attachments.length; i++) {
      const att = attachments[i];
      if (att.url) { urls.push(att.url); continue; }
      setAttachments(prev => prev.map((a, idx) => idx === i ? { ...a, uploading: true } : a));
      const ext = (att.file?.name || att.name || "file").split(".").pop();
      const path = `collections/${collectionCase.id}/${Date.now()}-${i}.${ext}`;
      const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, att.file, { upsert: false });
      if (error) throw new Error(error.message);
      const file_url = supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl;
      setAttachments(prev => prev.map((a, idx) => idx === i ? { ...a, uploading: false, url: file_url } : a));
      urls.push(file_url);
    }
    return urls;
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      setSubmitError(null);
      if (disposition.promptsPTP) {
        if (!form.amount_promised || parseFloat(form.amount_promised) <= 0) throw new Error("Promised amount is required");
        if (!form.promise_date) throw new Error("Promise date is required");
      }
      if (disposition.promptsAmount) {
        if (!form.amount_collected || parseFloat(form.amount_collected) <= 0) throw new Error("Payment amount is required");
      }

      // 1. Upload attachments first (so we have URLs to patch onto the effort)
      const attachmentUrls = attachments.length > 0 ? await uploadAttachments() : [];

      // 2. Route through logCollectionEffort backend so case counters update
      //    and dispute alerts auto-fire. Backend signature: action_type maps
      //    to contact_method via mapActionToMethod; pass the matching value.
      const payload = {
        collection_case_id: collectionCase.id,
        action_type: disposition.actionType,
        contact_name: form.contact_name || undefined,
        contact_relationship: form.contact_relationship || undefined,
        contact_phone: form.contact_phone || undefined,
        contact_email: form.contact_email || undefined,
        outcome: disposition.outcome,
        notes: form.notes || undefined,
        follow_up_date: form.follow_up_date || undefined,
      };
      if (disposition.promptsPTP) {
        payload.amount_promised = parseFloat(form.amount_promised);
        payload.promise_date = form.promise_date;
      }
      if (disposition.promptsAmount) {
        payload.amount_collected = parseFloat(form.amount_collected);
        payload.payment_method = form.payment_method || undefined;
        payload.payment_reference = form.payment_reference || undefined;
      }
      if (disposition.outcome === "disputed" && form.dispute_reason) {
        payload.dispute_reason = form.dispute_reason;
      }

      // Commit (not a preview): p_dry_run:false makes the RPC actually insert the
      // effort. Without it the function defaults to dry_run:true and returns no
      // effort_id, so the save silently records nothing.
      payload.dry_run = false;

      const resp = await base44.functions.invoke("logCollectionEffort", payload);
      const { effortId, effort } = resolveLoggedEffort(resp);

      // 3. Patch fields the backend doesn't take directly. attachment_urls is
      //    schema-new (PR-1); contact_method override is needed when the
      //    operator picked a value that doesn't map cleanly from action_type
      //    (e.g. "text" — mapActionToMethod has no entry, so the backend
      //    would have stored "other").
      const patch = {};
      if (attachmentUrls.length > 0) patch.attachment_urls = attachmentUrls;
      if (effort.contact_method !== form.contact_method) patch.contact_method = form.contact_method;
      if (Object.keys(patch).length > 0) {
        await base44.entities.CollectionEffort.update(effortId, patch);
      }

      // 4. If disposition implies a PTP, create one (mirrors InlineCollectionsPanel's PTP path)
      if (disposition.promptsPTP) {
        // Payer left null: this dialog never captures a specific invoice, and
        // the case's payer is only whoever owned its oldest overdue invoice —
        // copying it would invent an attribution. Null renders as "Not
        // attributed". Same rule log_collection_effort applies server-side.
        await base44.entities.PromiseToPay.create({
          collection_case_id: collectionCase.id,
          resident_id: collectionCase.resident_id,
          payer_alias_id: null,
          payer_name: null,
          llc_id: collectionCase.llc_id,
          amount: parseFloat(form.amount_promised),
          promise_date: form.promise_date,
          status: "pending",
          notes: form.notes || undefined,
        });
        // Case status → payment_plan (same convention as InlineCollectionsPanel)
        await base44.entities.CollectionCase.update(collectionCase.id, { status: "payment_plan" });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["case-efforts", collectionCase.id] });
      qc.invalidateQueries({ queryKey: ["case-ptps", collectionCase.id] });
      qc.invalidateQueries({ queryKey: ["report-ptps"] });
      qc.invalidateQueries({ queryKey: ["all-ptps"] });
      qc.invalidateQueries({ queryKey: ["collections-worklist"] });
      toast({ title: "Contact logged" });
      onLogged?.(collectionCase);
      onOpenChange(false);
    },
    onError: (err) => setSubmitError(err.message || String(err)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Log Contact{residentName ? ` — ${residentName}` : ""}</DialogTitle>
        </DialogHeader>

        <div className="space-y-3 py-1">
          {/* Disposition */}
          <div>
            <Label className="text-sm">Disposition <span className="text-red-500">*</span></Label>
            <Select value={form.disposition} onValueChange={v => setForm({ ...form, disposition: v })}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                {DISPOSITIONS.map(d => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {/* Method (overridable) + who-contacted */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-sm">Method</Label>
              <Select value={form.contact_method} onValueChange={v => setForm({ ...form, contact_method: v })}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {METHOD_OPTIONS.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-sm">Relationship</Label>
              <Input className="mt-1" value={form.contact_relationship} onChange={e => setForm({ ...form, contact_relationship: e.target.value })} placeholder="Billing Contact / Resident / Family / Other" />
            </div>
          </div>

          {/* Contact identity (optional fields — filled when known) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <Label className="text-sm">Contact name</Label>
              <Input className="mt-1" value={form.contact_name} onChange={e => setForm({ ...form, contact_name: e.target.value })} placeholder="(optional)" />
            </div>
            <div>
              <Label className="text-sm">Phone</Label>
              <Input className="mt-1" value={form.contact_phone} onChange={e => setForm({ ...form, contact_phone: e.target.value })} placeholder="(optional)" />
            </div>
            <div>
              <Label className="text-sm">Email</Label>
              <Input className="mt-1" value={form.contact_email} onChange={e => setForm({ ...form, contact_email: e.target.value })} placeholder="(optional)" />
            </div>
          </div>

          {/* PTP fields (conditional) */}
          {disposition.promptsPTP && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-blue-50 border border-blue-200 rounded-md">
              <div>
                <Label className="text-sm">Promised amount <span className="text-red-500">*</span></Label>
                <Input type="number" min="0" step="0.01" className="mt-1" value={form.amount_promised} onChange={e => setForm({ ...form, amount_promised: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-sm">Promise date <span className="text-red-500">*</span></Label>
                <Input type="date" className="mt-1" value={form.promise_date} onChange={e => setForm({ ...form, promise_date: e.target.value })} />
              </div>
              <div className="col-span-full text-xs text-blue-800">A Promise to Pay record will be created and the case status will become Payment Plan.</div>
            </div>
          )}

          {/* Partial payment fields (conditional) */}
          {disposition.promptsAmount && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-emerald-50 border border-emerald-200 rounded-md">
              <div>
                <Label className="text-sm">Amount received <span className="text-red-500">*</span></Label>
                <Input type="number" min="0" step="0.01" className="mt-1" value={form.amount_collected} onChange={e => setForm({ ...form, amount_collected: e.target.value })} placeholder="0.00" />
              </div>
              <div>
                <Label className="text-sm">Payment method</Label>
                <Select value={form.payment_method} onValueChange={v => setForm({ ...form, payment_method: v })}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="—" /></SelectTrigger>
                  <SelectContent>
                    {PAYMENT_METHODS.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-sm">Reference #</Label>
                <Input className="mt-1" value={form.payment_reference} onChange={e => setForm({ ...form, payment_reference: e.target.value })} placeholder="Check #, etc." />
              </div>
            </div>
          )}

          {/* Disputed reason (conditional) */}
          {disposition.outcome === "disputed" && (
            <div>
              <Label className="text-sm">Dispute reason</Label>
              <Input className="mt-1" value={form.dispute_reason} onChange={e => setForm({ ...form, dispute_reason: e.target.value })} placeholder="What is the dispute about?" />
              <p className="text-xs text-muted-foreground mt-1">A critical billing alert will be auto-created.</p>
            </div>
          )}

          {/* Conversation recap */}
          <div>
            <Label className="text-sm">Conversation recap</Label>
            <Textarea rows={3} className="mt-1" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="What was discussed? Commitments, blockers, etc." />
          </div>

          {/* Follow-up */}
          <div>
            <Label className="text-sm">Next follow-up date</Label>
            <Input type="date" className="mt-1 w-48" value={form.follow_up_date} onChange={e => setForm({ ...form, follow_up_date: e.target.value })} />
            <p className="text-xs text-muted-foreground mt-1">Updates the case's next follow-up.</p>
          </div>

          {/* Attachments */}
          <div>
            <Label className="text-sm">Evidence (attachments)</Label>
            <div className="space-y-2 mt-1">
              {attachments.map((att, i) => (
                <div key={i} className="flex items-center gap-2 px-2.5 py-1.5 border rounded-md bg-muted/30 text-xs">
                  <Paperclip className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                  <span className="flex-1 truncate">{att.name}</span>
                  {att.uploading && <span className="text-muted-foreground">uploading…</span>}
                  {att.url && <span className="text-emerald-600">✓</span>}
                  <button type="button" onClick={() => removeAttachment(i)} className="text-muted-foreground hover:text-destructive">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              <Button type="button" variant="outline" size="sm" className="w-full h-8 text-xs border-dashed" onClick={() => fileInputRef.current?.click()}>
                <Paperclip className="w-3.5 h-3.5 mr-1.5" />Attach files (text screenshots, dispute letters, etc.)
              </Button>
              <input ref={fileInputRef} type="file" multiple className="hidden" accept="image/*,.pdf,.doc,.docx" onChange={handleFileChange} />
            </div>
          </div>

          {submitError && (
            <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-sm text-red-800">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
            {saveMutation.isPending ? "Logging…" : "Log Contact"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
