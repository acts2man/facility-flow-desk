import React, { useState, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { suggestCaseContact, applyContactSuggestion, notesWithContactDetails } from "@/lib/collectionsContact";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { resolveLoggedEffort } from "@/lib/collectionEffort";
import { describeFollowup, fmtFollowUpDate } from "@/lib/collectionsFollowup";
import { todayLA } from "@/lib/dateLA";
import { Paperclip, X, AlertTriangle, CalendarClock, CheckCircle2, DollarSign } from "lucide-react";
import PostPaymentFromCaseDialog from "@/components/collections/PostPaymentFromCaseDialog";
import { effortFromPostedPayment } from "@/lib/collectionsPostPayment";

/**
 * LogContactDialog
 *
 * Logs a CollectionEffort for a case. Routed through the logCollectionEffort
 * backend function so the case-counter side effects (last_attempt_date,
 * attempt_count, last_activity_at) and dispute-alert auto-creation all run
 * server-side.
 *
 * THE FOLLOW-UP DATE IS NOT ASKED FOR. IT IS REPORTED.
 * `collections_followup_rule` holds the cadence policy and the AFTER INSERT
 * trigger `apply_collection_effort_followup()` applies it the moment the effort
 * lands: a voicemail comes back in 3 days, an emailed family contact in 2, an
 * emailed organisation in 5, a promise the day BEFORE the promised date, a
 * payment closes the case outright. A date field here would ask the operator to
 * re-derive a rule the database has already run, and every hand-typed date that
 * disagrees with it is the cadence quietly drifting.
 *
 * So the form has no follow-up date. The save commits, the dialog READS THE
 * CASE BACK, and says what the database decided — "Next follow-up: Sep 5
 * (3 days — left a message)" — with the rule's own note underneath. The
 * operator can still override it from that panel, which is the difference
 * between a default they can change and a question they must answer.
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
 *
 * CAVEAT — `collection_effort` IS APPEND-ONLY. The `collection_effort_no_update`
 * trigger raises 42501 on any UPDATE, so the attachment_urls patch below cannot
 * land and is reported as a warning instead of failing the whole save: the
 * effort itself is already committed by then, and throwing would leave the
 * operator retrying and double-logging a contact that was recorded. Storing
 * attachments needs them written on the INSERT, which is a change to
 * log_collection_effort() and out of scope here.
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
  { value: "partial_payment",  label: "Payment received",          method: "other",    outcome: "payment_received",                                     actionType: "other",  promptsAmount: true },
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
    amount_promised: "",
    promise_date: "",
    amount_collected: "",
    payment_method: "",
    payment_reference: "",
    dispute_reason: "",
  });
  const [attachments, setAttachments] = useState([]); // [{file, name, uploading, url}]
  const [submitError, setSubmitError] = useState(null);
  // "Payment received" -> Post Payment, prefilled with this case's resident and payer.
  const [postPaymentOpen, setPostPaymentOpen] = useState(false);

  // What the database decided, read back after the effort committed. While this
  // is null the dialog is a form; once it is set the dialog is a receipt.
  const [result, setResult] = useState(null);
  // The operator's override of the date the rule chose, typed into the receipt.
  const [overrideDate, setOverrideDate] = useState("");
  const [overrideError, setOverrideError] = useState(null);

  // The cadence policy, read only so the receipt can NAME the rule that fired.
  // RLS restricts this table to finance roles; a reader without access gets []
  // and the receipt shows the date with no rule name rather than erroring.
  const rulesQuery = useQuery({
    queryKey: ["collections-followup-rules"],
    queryFn: () => base44.entities.CollectionsFollowupRule.list("sort_order", 100),
    staleTime: 10 * 60 * 1000,
    enabled: open,
  });

  // Who to call: the billing profile's contact for this payer, else the
  // resident's responsible party. Read only; a seat that cannot read billing
  // profiles just gets the responsible party (or empty boxes).
  const contactQuery = useQuery({
    queryKey: ["log-contact-suggestion", collectionCase?.resident_id, collectionCase?.payer_alias_id],
    queryFn: async () => {
      const [profiles, resident] = await Promise.all([
        base44.entities.BillingProfile.filter({ resident_id: collectionCase.resident_id }).catch(() => []),
        base44.entities.Resident.get(collectionCase.resident_id).catch(() => null),
      ]);
      return suggestCaseContact({ profiles, resident, payerAliasId: collectionCase.payer_alias_id });
    },
    enabled: open && !!collectionCase?.resident_id,
    staleTime: 5 * 60 * 1000,
  });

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
        amount_promised: "",
        promise_date: "",
        amount_collected: "",
        payment_method: "",
        payment_reference: "",
        dispute_reason: "",
      });
      setAttachments([]);
      setSubmitError(null);
      setResult(null);
      setOverrideDate("");
      setOverrideError(null);
    }
  }, [open]);

  // Declared after the reset above so it fills the boxes the reset just emptied.
  useEffect(() => {
    if (open && contactQuery.data) setForm(f => applyContactSuggestion(f, contactQuery.data));
  }, [open, contactQuery.data]);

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
    mutationFn: async (overrides) => {
      setSubmitError(null);
      // Overrides come from Post Payment: the amount, method and reference that
      // were actually posted, so the effort records the real payment.
      const f = overrides ? { ...form, ...overrides } : form;
      if (disposition.promptsPTP) {
        if (!f.amount_promised || parseFloat(f.amount_promised) <= 0) throw new Error("Promised amount is required");
        if (!f.promise_date) throw new Error("Promise date is required");
      }
      if (disposition.promptsAmount) {
        if (!f.amount_collected || parseFloat(f.amount_collected) <= 0) throw new Error("Payment amount is required");
      }

      // The contact date, pinned in PACIFIC TIME and sent explicitly. The RPC
      // would otherwise derive its own `(now() at time zone 'America/Los_Angeles')`,
      // which agrees with this — but the receipt below measures the follow-up
      // gap against this value, and a client/server disagreement would show the
      // operator a day count that is off by one.
      const contactDate = todayLA();

      // 1. Upload attachments first (so we have URLs to patch onto the effort)
      const attachmentUrls = attachments.length > 0 ? await uploadAttachments() : [];

      // 2. Record the promise BEFORE the effort, not after.
      //    apply_collection_effort_followup() fires on the effort INSERT, and a
      //    'payment_promised' rule carries `also_day_after_promise`: it reads
      //    `min(promise_date) from promise_to_pay where status='pending'` and
      //    schedules the day BEFORE it. Created afterwards, the promise is not
      //    there to be found and the case comes back with NO follow-up date at
      //    all — on the one disposition where the date matters most.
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
          amount: parseFloat(f.amount_promised),
          promise_date: f.promise_date,
          status: "pending",
          notes: f.notes || undefined,
        });
      }

      // 3. Route through logCollectionEffort backend so case counters update
      //    and dispute alerts auto-fire.
      //
      //    `contact_method` is sent explicitly and takes precedence over
      //    action_type in the RPC's argument mapping. It has to: the operator
      //    can override the method dropdown (picking "Text" on a disposition
      //    that defaults to phone), and the RPC's own normaliser accepts
      //    'text' — where action_type alone would have stored 'other'. Getting
      //    it right on the INSERT also matters because the follow-up rule the
      //    trigger picks is keyed on (outcome, contact_method).
      //
      //    NO `follow_up_date`. Left null, log_collection_effort's closing
      //    `coalesce(p_follow_up_date, next_follow_up_date)` preserves whatever
      //    apply_collection_effort_followup() just derived from the cadence
      //    rules. Passing a date here would silently overwrite the rule.
      const payload = {
        collection_case_id: collectionCase.id,
        action_type: disposition.actionType,
        contact_method: f.contact_method,
        contact_date: contactDate,
        contact_name: f.contact_name || undefined,
        contact_relationship: f.contact_relationship || undefined,
        contact_phone: f.contact_phone || undefined,
        contact_email: f.contact_email || undefined,
        outcome: disposition.outcome,
        // log_collection_effort keeps only the contact NAME; the relationship,
        // phone and email the collector used go into the notes so they are kept.
        notes: notesWithContactDetails(f.notes, {
          relationship: f.contact_relationship, phone: f.contact_phone, email: f.contact_email,
        }) || undefined,
      };
      if (disposition.promptsPTP) {
        payload.amount_promised = parseFloat(f.amount_promised);
        payload.promise_date = f.promise_date;
      }
      if (disposition.promptsAmount) {
        payload.amount_collected = parseFloat(f.amount_collected);
        payload.payment_method = f.payment_method || undefined;
        payload.payment_reference = f.payment_reference || undefined;
      }
      if (disposition.outcome === "disputed" && f.dispute_reason) {
        payload.dispute_reason = f.dispute_reason;
      }

      // Commit (not a preview): p_dry_run:false makes the RPC actually insert the
      // effort. Without it the function defaults to dry_run:true and returns no
      // effort_id, so the save silently records nothing.
      payload.dry_run = false;

      const resp = await base44.functions.invoke("logCollectionEffort", payload);
      const { effortId } = resolveLoggedEffort(resp);

      // 4. Attach the uploaded evidence. `collection_effort` is append-only
      //    (the collection_effort_no_update trigger raises 42501), so this can
      //    fail — and by now the effort is COMMITTED and the case counters have
      //    moved. Throwing would send the operator round again and log the same
      //    contact twice, so the failure is carried into the receipt as a
      //    warning naming the files that are in storage but not linked.
      let attachmentWarning = null;
      if (attachmentUrls.length > 0) {
        try {
          await base44.entities.CollectionEffort.update(effortId, {
            attachment_urls: attachmentUrls,
          });
        } catch (err) {
          attachmentWarning =
            `${attachmentUrls.length} attachment${attachmentUrls.length === 1 ? "" : "s"} ` +
            `uploaded but could not be linked to this entry (${err?.message || String(err)}). ` +
            `The contact itself is logged.`;
        }
      }

      // 5. Case status → payment_plan (same convention as InlineCollectionsPanel).
      //    After the RPC, which sets it to 'promise_to_pay'.
      if (disposition.promptsPTP) {
        await base44.entities.CollectionCase.update(collectionCase.id, { status: "payment_plan" });
      }

      // 6. Read back what the database decided. This is the whole point of the
      //    receipt: the date is FETCHED, never computed here, so what the
      //    operator is shown is the row the cadence rules actually wrote.
      //
      //    A failed read is NOT a failed save. Everything above has committed
      //    by now, so throwing here would put the operator back on a live form
      //    and invite them to log the same contact twice. The receipt says the
      //    date could not be read and offers the override instead.
      const { data: after, error: readErr } = await supabase
        .from("collection_case")
        .select("next_follow_up_date, status")
        .eq("id", collectionCase.id)
        .maybeSingle();

      return {
        caseClosed: !readErr && after?.status === "closed",
        nextFollowUpDate:
          !readErr && after?.next_follow_up_date
            ? String(after.next_follow_up_date).slice(0, 10)
            : null,
        readError: readErr ? readErr.message || String(readErr) : null,
        contactDate,
        outcome: disposition.outcome,
        contactMethod: f.contact_method,
        attachmentWarning,
      };
    },
    // The dialog does NOT close here. The save is committed and the worklist
    // row is closed out immediately — but the follow-up date the rules chose is
    // news the operator has to actually see, and news that vanishes with the
    // dialog is news nobody read. The receipt below is the closing step.
    onSuccess: (info) => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["case-efforts", collectionCase.id] });
      qc.invalidateQueries({ queryKey: ["case-ptps", collectionCase.id] });
      qc.invalidateQueries({ queryKey: ["report-ptps"] });
      qc.invalidateQueries({ queryKey: ["all-ptps"] });
      qc.invalidateQueries({ queryKey: ["collections-worklist"] });
      setResult(info);
      setOverrideDate(info.nextFollowUpDate || "");
      toast({ title: "Contact logged" });
      onLogged?.(collectionCase);
    },
    onError: (err) => setSubmitError(err.message || String(err)),
  });

  // The operator's override. A hand-set date beats the rule — the rule is a
  // default that saves typing, not a decision the screen refuses to revisit.
  const overrideMutation = useMutation({
    mutationFn: async () => {
      setOverrideError(null);
      await base44.entities.CollectionCase.update(collectionCase.id, {
        next_follow_up_date: overrideDate || null,
      });
      return overrideDate || null;
    },
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["collections-worklist"] });
      setResult((r) => (r ? { ...r, nextFollowUpDate: saved, overridden: true } : r));
      toast({ title: saved ? "Follow-up date updated" : "Follow-up date cleared" });
    },
    onError: (err) => setOverrideError(err.message || String(err)),
  });

  // What to tell the operator: the fetched date, plus the rule that produced it.
  const followup = result
    ? describeFollowup({
        nextDate: result.nextFollowUpDate,
        contactDate: result.contactDate,
        rules: rulesQuery.data || [],
        outcome: result.outcome,
        contactMethod: result.contactMethod,
        caseClosed: result.caseClosed,
      })
    : null;
  const dateChanged = !!result && (overrideDate || "") !== (result.nextFollowUpDate || "");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Log Contact{residentName ? ` — ${residentName}` : ""}</DialogTitle>
        </DialogHeader>

        {/* Before the save this is a form; after it, a receipt. Both never show
            at once — a committed effort cannot be edited (collection_effort is
            append-only), so leaving the form live would invite a second one. */}
        {!result && (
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
              <div className="col-span-full flex flex-wrap items-center gap-2 text-xs text-emerald-900">
                <Button type="button" size="sm" onClick={() => setPostPaymentOpen(true)} disabled={saveMutation.isPending}>
                  <DollarSign className="w-3.5 h-3.5 mr-1" /> Post the payment
                </Button>
                <span>
                  Opens Post Payment with this resident and payer filled in. Once it posts, this
                  contact is logged for you with the amount posted. A full payment of what is past
                  due closes the case; a partial one keeps it open. Already posted elsewhere? Type the
                  amount below instead.
                </span>
              </div>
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

          {/* Follow-up — NOT a field. The cadence rules set it on save; this
              says so up front, so the receipt afterwards is not a surprise. */}
          <div className="flex items-start gap-2 rounded-md border bg-muted/30 px-2.5 py-2 text-xs text-muted-foreground">
            <CalendarClock className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              The next follow-up date is set from the disposition when you save — a voicemail
              comes back sooner than an emailed organisation, and a promise comes back the day
              before it is due. You&apos;ll see the date it chose, and can change it.
            </span>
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
        )}

        {/* ── The receipt: what the database decided ────────────────────── */}
        {result && (
          <div className="space-y-3 py-1">
            <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-900">
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
              <span>Contact logged{residentName ? ` for ${residentName}` : ""}.</span>
            </div>

            <div className="rounded-md border p-3">
              <p className="flex items-start gap-2 text-sm font-medium">
                <CalendarClock className="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" />
                <span>
                  {result.readError
                    ? "Could not read the follow-up date back from the case."
                    : result.overridden
                      ? `Next follow-up: ${
                          fmtFollowUpDate(result.nextFollowUpDate) || "cleared"
                        } (set by you)`
                      : followup.headline}
                </span>
              </p>
              {result.readError ? (
                <p className="text-xs text-muted-foreground mt-1 pl-6">
                  The contact is logged and the cadence rules have run; only this read-back
                  failed ({result.readError}). Set a date below if you need one now.
                </p>
              ) : (
                !result.overridden &&
                followup.detail && (
                  <p className="text-xs text-muted-foreground mt-1 pl-6">{followup.detail}</p>
                )
              )}

              {!result.caseClosed && (
                <div className="mt-3 pl-6">
                  <Label className="text-xs text-muted-foreground">Override</Label>
                  <div className="flex items-center gap-2 mt-1">
                    <Input
                      type="date"
                      className="w-48"
                      value={overrideDate}
                      onChange={(e) => setOverrideDate(e.target.value)}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!dateChanged || overrideMutation.isPending}
                      onClick={() => overrideMutation.mutate()}
                    >
                      {overrideMutation.isPending ? "Saving…" : "Use this date"}
                    </Button>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Leave it alone to keep what the cadence chose. Blank clears the follow-up.
                  </p>
                </div>
              )}
            </div>

            {result.attachmentWarning && (
              <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded text-sm text-amber-900">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{result.attachmentWarning}</span>
              </div>
            )}

            {overrideError && (
              <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-sm text-red-800">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{overrideError}</span>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {result ? (
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
                {saveMutation.isPending ? "Logging…" : "Log Contact"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
      {collectionCase && (
        <PostPaymentFromCaseDialog
          open={postPaymentOpen}
          onOpenChange={setPostPaymentOpen}
          collectionCase={collectionCase}
          onPosted={(res) => {
            const posted = effortFromPostedPayment(res);
            if (!posted.posted_in_crm) return;
            const note = "Payment posted in the CRM from the collections queue.";
            const overrides = {
              amount_collected: posted.amount_collected,
              payment_method: posted.payment_method,
              payment_reference: posted.payment_reference,
              notes: form.notes ? `${form.notes}\n${note}` : note,
            };
            setForm((prev) => ({ ...prev, ...overrides }));
            saveMutation.mutate(overrides);
          }}
        />
      )}
    </Dialog>
  );
}
