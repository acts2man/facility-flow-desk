import React, { useState, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Star, AlertTriangle, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { format, parseISO } from "date-fns";
import { calcRecuperativeDays, calcRecuperativeStatus, RECUPERATIVE_STATUS_LABELS, RECUPERATIVE_STATUS_COLORS } from "@/lib/recuperative";
import { logActivity } from "@/lib/activityLog";
import { BILLING_RULE_LABELS } from "@/lib/payerRules";
import { Info, Upload, Bell, ZapOff, Lock } from "lucide-react";
import BillingStartPanel from "./BillingStartPanel";
import BillingRateHistoryPanel, { RateHistoryCountBadge } from "./BillingRateHistory";
import BillingContactSelector from "./BillingContactSelector";
import ChangePayerDialog from "@/components/billing/ChangePayerDialog";
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { supabase } from "@/lib/supabaseClient";
import { emailError, EMAIL_ERROR_MESSAGE } from "@/lib/emailValidation";
import { resolveBillingRecipient } from "@/lib/billingRecipient";
import {
  termsFromDays,
  payTermsStringFromDays,
  freqFromSchedule,
  CANONICAL_TO_BILLING_TYPE,
  PAYER_TYPE_TO_CANONICAL,
  findAlias,
  applyAliasDefaults,
  computeNextInvoiceDateFromStart,
} from "@/lib/billingProfileDefaults";
import { rateTypeForAlias, isMCRecup } from "@/lib/payerCanonical";
import { BED_LEASE_PRIVATE_PAY_BANNER_TEXT } from "@/lib/bedLeasePrivatePay";
import {
  authorizationPolicy,
  requiresAuthorizationDates,
  validateAuthorizationDates,
} from "@/lib/authorizationPolicy";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import { useAuth } from "@/lib/AuthContext";
import { canWriteBillingContacts } from "@/lib/billingContactWriteAccess";
import { resolveContactForProfile } from "@/lib/billingContactSave";
import { todayLA } from "@/lib/dateLA";
import { CustomRateChip } from "@/components/residents/CustomRateBanner";
import { BadgeDollarSign } from "lucide-react";
import { BILLING_PROFILE_STATUSES, PROFILE_HISTORY_SOURCES, profileDeleteBlock, deleteErrorMessage } from "@/lib/billingProfileStatus";
import StorageLink from "@/components/ui/StorageLink";
import {
  RATE_EXCEPTION_AUTHORIZERS,
  RATE_EXCEPTION_REASON_OPTIONS,
  formatRateMoney,
  rateExceptionReasonLabel,
  validateRateException,
} from "@/lib/rateException";

const PAYER_TYPE_OPTIONS = [
  { value: "MasterCare_Long_Term", label: "MasterCare Long-Term" },
  { value: "MasterCare_Recuperative", label: "MasterCare Recuperative" },
  { value: "MediCal",              label: "Medi-Cal" },
  { value: "Kaiser",               label: "Kaiser" },
  { value: "CalAIM",               label: "CalAIM" },
  { value: "CalPERS",              label: "CalPERS" },
  { value: "ILS",                  label: "ILS" },
  { value: "SSI",                  label: "SSI" },
  { value: "SSA",                  label: "SSA" },
  { value: "PrivatePay",           label: "Private Pay" },
  { value: "Other",                label: "Other" },
];

const PAYER_TYPE_LABEL = Object.fromEntries(PAYER_TYPE_OPTIONS.map(o => [o.value, o.label]));

// Legacy migration map for old payer_type values
const LEGACY_PAYER_MAP = {
  private: "PrivatePay", insurance: "Other", agency: "Other", other: "Other", MasterCare_NFT: "MasterCare_Long_Term",
};

// Payers whose primary profile requires a secondary profile (resident's portion).
// Mirrors ChangePayerDialog. The alias's `requires_secondary_profile` flag is the
// preferred signal; this canonical list is the fallback when the flag isn't set.
const REQUIRES_SECONDARY_CANONICALS = ['mastercare_long_term', 'ils', 'asc', 'alta', 'kaiser'];

const BILLING_TYPE_LABELS = {
  recuperative: "Recuperative", long_term: "Long Term", private_pay: "Private Pay", supplemental: "Supplemental", other: "Other",
};
const BILLING_TYPE_COLORS = {
  recuperative: "bg-purple-50 text-purple-700", long_term: "bg-blue-50 text-blue-700",
  private_pay: "bg-emerald-50 text-emerald-700", supplemental: "bg-amber-50 text-amber-700", other: "bg-gray-100 text-gray-600",
};

// Check if a profile's pay_terms is out of sync with its linked alias
function aliasPayTermsDrift(profile, aliases) {
  const alias = findAlias(profile.payer_name, aliases, profile.payer_type);
  if (!alias || !alias.payment_terms_days) return null;
  const expectedTerms = termsFromDays(alias.payment_terms_days);
  if (profile.pay_terms && profile.pay_terms !== expectedTerms) return { alias, expectedTerms };
  return null;
}

const empty = {
  payer_name: "", payer_email: "", payer_alias_id: "", payer_type: "PrivatePay", billing_type: "private_pay",
  is_primary: false, authorization_required: false, loa_reference_number: "", authorization_start_date: "", hold_services: false,
  rate_type: "monthly", rate_amount: "", pay_terms: null, start_date: "", end_date: "", status: "active",
  recoup_start_date: "", recoup_override: false, is_imported: false, billing_active: true, move_in_date_override: "",
  recurring_enabled: false, recurring_frequency: "monthly", next_invoice_date: "",
  late_fee_enabled: false, late_fee_amount: 100, grace_period_days: 5,
  authorization_exp_date: "",
  billing_contact_id: "", billing_contact_name: "", billing_contact_email: "", billing_contact_type: "", billing_contact_phone: "", saveToDirectory: false,
  approver_name: "", purchase_order_number: "",
  // Custom rate exception. rate_exception is the ONLY banner trigger; the other
  // fields are descriptive. rateExceptionAuthorizerMode is UI-only (which radio
  // of the Approved-by picker is selected) and is stripped before saving.
  rate_exception: false, rate_exception_reason: "", rate_exception_notes: "",
  rate_exception_authorized_by: "", rate_exception_standard_rate: "",
  rate_exception_approved_at: "", rate_exception_document_url: "",
  rateExceptionAuthorizerMode: "",
};

// Which "Approved by" option matches a stored authorizer string: one of the
// named approvers, or "other" (free text) for anything else.
function authorizerModeFor(value) {
  const v = (value || "").trim();
  if (!v) return "";
  return RATE_EXCEPTION_AUTHORIZERS.includes(v) ? v : "other";
}

function AuthorizationSection({ profile, resident, payerAliases, onSaved, autoOpenEdit }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [startDate, setStartDate] = useState(profile.authorization_start_date || "");
  const [endDate, setEndDate] = useState(profile.authorization_exp_date || "");

  // Parent (billing checklist click → focusTarget="authorization") can request
  // the edit form open. Acts on the rising edge of autoOpenEdit.
  useEffect(() => {
    if (autoOpenEdit) setEditing(true);
  }, [autoOpenEdit]);
  const [saving, setSaving] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  // Renewal dialog state
  const [renewOpen, setRenewOpen] = useState(false);
  const [renewForm, setRenewForm] = useState({
    effective_date: "",
    expiration_date: "",
    reference_number: "",
    file: null,
    notes: "",
  });
  const [uploading, setUploading] = useState(false);
  const [renewing, setRenewing] = useState(false);

  const alias = payerAliases.find(a => a.id === profile.payer_alias_id);
  // What this payer's authorization looks like. MasterCare Long-Term is
  // authorized by an SBA, which HAS NO EXPIRATION AND IS NEVER RENEWED — so for
  // it `policy.showEnd` is false and every expiry/renewal affordance below
  // (the countdown badge, the Renew button, the renewal history) is suppressed.
  // Nothing here auto-derives an end date from a renewal period: authorization
  // terms vary per payer and per resident, and are copied off the letter.
  const policy = authorizationPolicy(alias);
  const showExpiry = policy.showEnd;

  const expDate = showExpiry && profile.authorization_exp_date ? new Date(profile.authorization_exp_date + "T00:00:00") : null;
  const today = new Date(); today.setHours(0,0,0,0);
  const daysLeft = expDate ? Math.round((expDate - today) / 86400000) : null;
  const isExpired = daysLeft !== null && daysLeft < 0;
  const isExpiringSoon = daysLeft !== null && daysLeft >= 0 && daysLeft <= 45;

  const statusBadge = !showExpiry
    ? (profile.authorization_start_date
        ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">On file</span>
        : <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">Not set</span>)
    : isExpired
    ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-red-100 text-red-700">Expired</span>
    : isExpiringSoon
    ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">Expiring in {daysLeft}d</span>
    : expDate
    ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">Active</span>
    : <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">Not set</span>;

  const history = Array.isArray(profile.loa_history) ? profile.loa_history : [];

  // Blocking validation on the inline editor, same rules as the profile form.
  const editErrors = Object.values(
    validateAuthorizationDates(
      { authorization_start_date: startDate, authorization_exp_date: endDate },
      policy,
    ),
  );

  const handleSave = async () => {
    if (editErrors.length > 0) return;
    setSaving(true);
    await base44.entities.BillingProfile.update(profile.id, {
      authorization_start_date: startDate || null,
      // An SBA-authorized payer has no expiration field on screen, so the
      // editor must not write one back either.
      ...(showExpiry ? { authorization_exp_date: endDate || null } : {}),
    });
    qc.invalidateQueries({ queryKey: ["billing-profiles", profile.resident_id] });
    setSaving(false);
    setEditing(false);
    toast({ title: "Authorization dates updated" });
  };

  const handleRenew = () => {
    // Default new effective date = current exp + 1 day (or today if no current exp)
    let defEff;
    if (profile.authorization_exp_date) {
      const e = new Date(profile.authorization_exp_date + "T00:00:00");
      e.setDate(e.getDate() + 1);
      // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
      defEff = e.toISOString().split("T")[0];
    } else {
      // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
      defEff = new Date().toISOString().split("T")[0];
    }
    // The new expiration is NOT guessed from a renewal period — it is typed in
    // from the renewed authorization letter.
    setRenewForm({
      effective_date: defEff,
      expiration_date: "",
      reference_number: "",
      file: null,
      notes: "",
    });
    setRenewOpen(true);
  };

  const handleEffectiveChange = (val) => {
    setRenewForm(f => ({ ...f, effective_date: val }));
  };

  const submitRenewal = async () => {
    if (!renewForm.effective_date) return toast({ title: "New effective date is required.", variant: "destructive" });
    if (!renewForm.expiration_date) return toast({ title: "New expiration date is required.", variant: "destructive" });
    if (!renewForm.reference_number?.trim()) return toast({ title: "LOA reference number is required.", variant: "destructive" });
    if (!renewForm.file) return toast({ title: "Please upload the LOA document.", variant: "destructive" });

    setRenewing(true);
    try {
      // Upload document
      setUploading(true);
      let document_url;
      try {
        const res = await uploadFileToSupabase(renewForm.file, 'uploadResidentDocument', { resident_id: profile.resident_id });
        if (!res.success) throw new Error(res.error || 'Upload failed');
        document_url = res.file_url;
      } finally {
        setUploading(false);
      }

      // Capture caller email for audit + history attribution
      let userEmail = "";
      try { userEmail = (await base44.auth.me())?.email || ""; } catch { /* ignore */ }
      const nowIso = new Date().toISOString();
      const oldExp = profile.authorization_exp_date || null;

      // Archive prior LOA period (only if there was one)
      const priorHistory = Array.isArray(profile.loa_history) ? profile.loa_history.slice() : [];
      if (profile.authorization_exp_date || profile.loa_reference_number || profile.loa_document_url) {
        priorHistory.push({
          effective_date: profile.authorization_start_date || null,
          expiration_date: profile.authorization_exp_date || null,
          reference_number: profile.loa_reference_number || null,
          document_url: profile.loa_document_url || null,
          invoices_generated: profile.invoices_generated ?? 0,
          archived_at: nowIso,
          archived_by: userEmail || "system",
        });
      }

      await base44.entities.BillingProfile.update(profile.id, {
        authorization_start_date: renewForm.effective_date,
        authorization_exp_date: renewForm.expiration_date,
        loa_reference_number: renewForm.reference_number.trim(),
        loa_document_url: document_url,
        loa_renewed_at: nowIso,
        loa_renewed_by: userEmail || "system",
        loa_history: priorHistory,
        invoices_generated: 0,
        billing_active: true,
      });

      // Auto-resolve any open LOA-related alerts for this profile.
      // Match by context_key (preferred) and fall back to alert_type + resident_id
      // for legacy alerts that may not carry the expected context_key.
      try {
        const ctxKeys = [`auth_${profile.id}`, `loa_blocked_${profile.id}`, `loa_ending_${profile.id}`];
        const alertsToCheck = [];
        for (const ck of ctxKeys) {
          const found = await base44.entities.SystemAlert.filter({ context_key: ck, resolved_at: null });
          if (found?.length) alertsToCheck.push(...found);
        }
        for (const a of alertsToCheck) {
          if (
            a.alert_type === "authorization_expiring" ||
            a.alert_type === "loa_expired_invoice_blocked" ||
            a.alert_type === "loa_ending"
          ) {
            await base44.entities.SystemAlert.update(a.id, {
              resolved_at: nowIso,
              resolved_by: userEmail || "system",
            });
          }
        }
      } catch (alertErr) {
        console.warn("LOA renew: alert auto-resolve failed", alertErr);
      }

      // Audit log
      const residentName = `${resident?.first_name || ""} ${resident?.last_name || ""}`.trim() || "resident";
      logActivity({
        action_type: "loa_renewed",
        entity_type: "BillingProfile",
        entity_id: profile.id,
        description: `LOA renewed for ${residentName}: ${oldExp || "(none)"} → ${renewForm.expiration_date} | ref=${renewForm.reference_number.trim()}${renewForm.notes ? ` | notes: ${renewForm.notes.trim()}` : ""}`,
        user_email: userEmail,
      });

      // Register/refresh the LOA in the resident's Documents tab.
      // Convention (matches WrapPacketSection): one ResidentDocument per
      // (resident_id, document_type) — update-in-place if it exists so the
      // tab always shows the current LOA. Full prior-period archive lives
      // on BillingProfile.loa_history. Non-blocking: BillingProfile.loa_document_url
      // is the fallback access point if this fails.
      let docRegistrationFailed = false;
      try {
        const docName = `LOA / Authorization — ${renewForm.reference_number.trim()} (renewed ${renewForm.effective_date})`;
        const existingDocs = await base44.entities.ResidentDocument.filter({
          resident_id: profile.resident_id,
          document_type: "loa",
        });
        if (existingDocs && existingDocs.length > 0) {
          const target = existingDocs.sort(
            (a, b) => new Date(b.uploaded_at || 0) - new Date(a.uploaded_at || 0)
          )[0];
          await base44.entities.ResidentDocument.update(target.id, {
            file_url: document_url,
            document_name: docName,
            uploaded_at: nowIso,
            uploaded_by: userEmail || "system",
          });
        } else {
          await base44.entities.ResidentDocument.create({
            resident_id: profile.resident_id,
            document_type: "loa",
            document_name: docName,
            file_url: document_url,
            uploaded_at: nowIso,
            uploaded_by: userEmail || "system",
          });
        }
      } catch (docErr) {
        docRegistrationFailed = true;
        console.warn("LOA renew: ResidentDocument registration failed", docErr);
      }

      qc.invalidateQueries({ queryKey: ["billing-profiles", profile.resident_id] });
      qc.invalidateQueries({ queryKey: ["resident-docs", profile.resident_id] });
      setRenewOpen(false);
      setRenewForm({ effective_date: "", expiration_date: "", reference_number: "", file: null, notes: "" });
      if (docRegistrationFailed) {
        toast({
          title: "LOA renewed (with warning)",
          description: "LOA renewed successfully, but document registration failed. Please re-upload to Documents tab if needed.",
          variant: "destructive",
        });
      } else {
        toast({ title: "LOA renewed", description: "Document uploaded and prior period archived." });
      }
    } catch (err) {
      toast({ title: "Renewal failed", description: err.message, variant: "destructive" });
    } finally {
      setRenewing(false);
    }
  };

  // The end date is never derived from the start date. Authorization terms vary
  // by payer and by resident, so a guessed expiry is a wrong expiry — it is
  // entered from the authorization letter.
  const handleStartChange = (val) => setStartDate(val);

  // Private Pay / Charity have no authorization concept — no card, no fields.
  if (!policy.showStart && !policy.showEnd) return null;

  return (
    <div className={`text-xs rounded-lg px-3 py-2.5 border mt-2 space-y-2 ${isExpired ? "bg-red-50 border-red-200" : isExpiringSoon ? "bg-amber-50 border-amber-200" : "bg-blue-50 border-blue-100"}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-foreground">Authorization</span>
        <div className="flex items-center gap-1.5">
          {statusBadge}
          {showExpiry && (
            <button onClick={handleRenew} className="text-xs text-blue-700 underline hover:text-blue-900">Renew</button>
          )}
          <button onClick={() => setEditing(e => !e)} className="text-xs text-muted-foreground underline hover:text-foreground">Edit</button>
        </div>
      </div>

      {/* Medi-Cal CIN — read-only, sourced from resident */}
      {resident?.medi_cal_cin && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <span>Medi-Cal / CIN #:</span>
          <span className="font-mono font-semibold text-foreground">{resident.medi_cal_cin}</span>
          <span className="text-xs text-muted-foreground italic">(edit from Resident Overview)</span>
        </div>
      )}

      {!editing && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {profile.authorization_start_date && <span>Start: <strong>{format(parseISO(profile.authorization_start_date), "MMM d, yyyy")}</strong></span>}
            {showExpiry && profile.authorization_exp_date && <span>End: <strong>{format(parseISO(profile.authorization_exp_date), "MMM d, yyyy")}</strong></span>}
            {profile.loa_reference_number && (
              <span>Ref #: <strong className="font-mono">{profile.loa_reference_number}</strong></span>
            )}
            {profile.loa_document_url && (
              <StorageLink value={profile.loa_document_url} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline hover:text-blue-900">
                Document
              </StorageLink>
            )}
            {!profile.authorization_start_date && (!showExpiry || !profile.authorization_exp_date) && <span className="text-muted-foreground italic">No dates set — click Edit to add.</span>}
          </div>
          {policy.note && <p className="text-muted-foreground">{policy.note}</p>}
          {showExpiry && history.length > 0 && (
            <div className="pt-1">
              <button
                onClick={() => setHistoryOpen(o => !o)}
                className="text-xs text-muted-foreground underline hover:text-foreground"
              >
                {historyOpen ? "Hide" : "Show"} Renewal History ({history.length})
              </button>
              {historyOpen && (
                <ul className="mt-1.5 space-y-1 border-t border-border/50 pt-1.5">
                  {history.slice().reverse().map((h, i) => (
                    <li key={i} className="text-xs flex flex-wrap gap-x-3 gap-y-0.5 text-muted-foreground">
                      <span>
                        {h.effective_date ? format(parseISO(h.effective_date), "MMM d, yyyy") : "—"}
                        {" → "}
                        {h.expiration_date ? format(parseISO(h.expiration_date), "MMM d, yyyy") : "—"}
                      </span>
                      {h.reference_number && <span>Ref: <span className="font-mono text-foreground">{h.reference_number}</span></span>}
                      {typeof h.invoices_generated === "number" && <span>{h.invoices_generated} inv.</span>}
                      {h.archived_at && <span>archived {format(new Date(h.archived_at), "MMM d, yyyy")}</span>}
                      {h.document_url && (
                        <StorageLink value={h.document_url} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline hover:text-blue-900">
                          View
                        </StorageLink>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {editing && (
        <div className="space-y-2 pt-1">
          <div className={showExpiry ? "grid grid-cols-2 gap-2" : ""}>
            <div>
              <label className="text-xs text-muted-foreground block mb-0.5">{policy.startLabel}</label>
              <ValidatedDateInput value={startDate} onChange={e => handleStartChange(e.target.value)}
                className="h-7 text-xs" />
            </div>
            {showExpiry && (
              <div>
                <label className="text-xs text-muted-foreground block mb-0.5">{policy.endLabel}</label>
                <ValidatedDateInput value={endDate} onChange={e => setEndDate(e.target.value)}
                  className="h-7 text-xs" />
              </div>
            )}
          </div>
          {editErrors.length > 0 && (
            <p className="text-xs text-destructive">{editErrors.join(" ")}</p>
          )}
          <div className="flex gap-2 justify-end">
            <button onClick={() => setEditing(false)} className="text-xs text-muted-foreground underline">Cancel</button>
            <button onClick={handleSave} disabled={saving || editErrors.length > 0} className="text-xs bg-primary text-primary-foreground px-2.5 py-1 rounded hover:bg-primary/90 disabled:opacity-50">
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
        </div>
      )}

      {/* LOA Renewal Dialog — pattern follows LIC602Section */}
      <Dialog
        open={renewOpen}
        onOpenChange={(v) => {
          setRenewOpen(v);
          if (!v) setRenewForm({ effective_date: "", expiration_date: "", reference_number: "", file: null, notes: "" });
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Renew LOA / Authorization</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Upload the new LOA document and confirm the new authorization period. The prior LOA will be archived to renewal history, the invoice counter will reset, and any open LOA-related alerts will be resolved.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">New Effective Date *</Label>
                <ValidatedDateInput
                  className="mt-1"
                  value={renewForm.effective_date}
                  onChange={e => handleEffectiveChange(e.target.value)}
                />
              </div>
              <div>
                <Label className="text-xs">New Expiration Date *</Label>
                <ValidatedDateInput
                  className="mt-1"
                  value={renewForm.expiration_date}
                  onChange={e => setRenewForm(f => ({ ...f, expiration_date: e.target.value }))}
                />
              </div>
            </div>
            <div>
              <Label className="text-xs">LOA Reference Number *</Label>
              <Input
                className="mt-1"
                value={renewForm.reference_number}
                onChange={e => setRenewForm(f => ({ ...f, reference_number: e.target.value }))}
                placeholder="e.g. LOA-2025-12345"
              />
            </div>
            <div>
              <Label className="text-xs">LOA Document *</Label>
              <Input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                className="mt-1"
                onChange={e => setRenewForm(f => ({ ...f, file: e.target.files?.[0] || null }))}
              />
              {renewForm.file && (
                <p className="text-xs text-muted-foreground mt-1">{renewForm.file.name}</p>
              )}
            </div>
            <div>
              <Label className="text-xs">Notes (optional)</Label>
              <Input
                className="mt-1"
                value={renewForm.notes}
                onChange={e => setRenewForm(f => ({ ...f, notes: e.target.value }))}
                placeholder="Any context worth recording on the audit trail"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenewOpen(false)}>Cancel</Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              onClick={submitRenewal}
              disabled={
                !renewForm.effective_date ||
                !renewForm.expiration_date ||
                !renewForm.reference_number?.trim() ||
                !renewForm.file ||
                renewing ||
                uploading
              }
            >
              {renewing || uploading ? "Saving..." : "Confirm Renewal"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function BillingProfileSection({ residentId, resident, focusTarget, onFocusHandled }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  // user.id is the current user's user_profile id — stamped onto
  // rate_exception_set_by when a custom rate flag is saved.
  const { user, actualUser, actualFunctionalRole, actualAdditionalRoles } = useAuth();
  // Whether THIS login can add a contact to the Billing Contact Directory. Decides only whether the "Save to Billing Contact
  // Directory" checkbox is shown; the database decides what is allowed and resolveContactForProfile() copes if it says no.
  const canSaveToDirectory = canWriteBillingContacts({
    functionalRole: actualFunctionalRole,
    platformRole: actualUser?.role,
    additionalRoles: actualAdditionalRoles,
    tabAccess: actualUser?.tab_access,
    departments: actualUser?.departments,
    department: actualUser?.department,
  });
  // Set by the save when the directory step failed; read once by onSuccess so the message appears AFTER the profile saved.
  const directoryNoticeRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [deleteChecking, setDeleteChecking] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(empty);
  const [showInactive, setShowInactive] = useState(false);
  const [changePayerProfile, setChangePayerProfile] = useState(null);
  // Per-profile open state for the read-only Rate History panel, keyed by
  // profile id. Collapsed by default; the "N changes" chip beside the rate
  // field opens it.
  const [rateHistoryOpen, setRateHistoryOpen] = useState({});
  const setRateHistoryOpenFor = (profileId, value) =>
    setRateHistoryOpen(prev => ({ ...prev, [profileId]: value }));
  // Billing-checklist click target plumbing: scroll anchors + auto-open the
  // primary profile's authorization editor.
  const sectionRef = useRef(null);
  const primaryCardRef = useRef(null);
  // Nonce: bumping it re-opens the primary AuthorizationSection edit form even
  // on a repeat click (a boolean would only fire once).
  const [authOpenNonce, setAuthOpenNonce] = useState(0);
  // Save-time validation of billing_contact_email (format) and the blank-email
  // warning. Both are UI-only: neither changes which address the invoice
  // pipeline actually resolves to.
  const [contactEmailError, setContactEmailError] = useState(null);
  const [blankEmailWarning, setBlankEmailWarning] = useState(false);

  const { data: profiles = [], isLoading } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const { data: allPayerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
  });

  // Filter out legacy (inactive) payer aliases from UI dropdowns
  // These are kept in DB for historical invoice integrity but not selectable for new profiles
  const payerAliases = allPayerAliases.filter(a => a.active !== false);

  // Bed-lease residents (resident.placement_type = 'bed_lease'): the private-pay
  // "Resident's Portion" is collected by the leasing home DIRECTLY, not by
  // Sacramento Senior Care. Trigger is derived from placement_type — not
  // facility.facility_type — so the resident's placement fact governs billing
  // and a facility flag drift can't silently start invoicing. Shared with the
  // top-of-page banner via bedLeasePrivatePay.js.
  const isBedLeaseResident = resident?.placement_type === "bed_lease";

  const activeProfiles = profiles.filter(p => p.status === "active");
  const inactiveProfiles = profiles.filter(p => p.status !== "active");
  const inactiveCount = inactiveProfiles.length;
  // The profile the billing-checklist focus targets (scroll anchor + auth auto-open).
  const primaryProfileId = (activeProfiles.find(p => p.is_primary) || activeProfiles[0])?.id;

  const handlePayerNameChange = (name) => {
    const updated = applyAliasDefaults(name, { ...form, payer_name: name }, payerAliases);
    setForm(updated);
  };

  const syncFromAlias = () => {
    const updated = applyAliasDefaults(form.payer_name, form, payerAliases);
    setForm(updated);
    toast({ title: "Synced from payer alias rules" });
  };

  // When aliases finish loading and form is open, re-apply alias defaults
  // This handles the case where aliases weren't loaded yet when the form opened
  // Whenever the form opens OR aliases finish loading, re-apply alias-locked fields
  // This ensures that even if aliases weren't cached yet when openEdit was called, they get applied
  useEffect(() => {
    if (open && payerAliases.length > 0 && (form.payer_alias_id || form.payer_name)) {
      setForm(prev => {
        // Prefer id-based lookup; only fall back to name match for legacy profiles
        // that predate payer_alias_id.
        const alias =
          (prev.payer_alias_id && payerAliases.find(a => a.id === prev.payer_alias_id)) ||
          (!prev.payer_alias_id && findAlias(prev.payer_name, payerAliases, prev.payer_type)) ||
          null;
        if (!alias) return prev;
        const derivedRateType = rateTypeForAlias(alias);
        return {
          ...prev,
          payer_alias_id: alias.id,
          pay_terms: termsFromDays(alias.payment_terms_days),
          rate_type: derivedRateType,
          recurring_frequency: freqFromSchedule(alias.invoice_schedule),
        };
      });
    }
  }, [open, payerAliases]);

  const saveMutation = useMutation({
    mutationFn: async (data) => {
      // saveToDirectory is a UI-only flag (it decides whether a BillingContact
      // is created below); rateExceptionAuthorizerMode is UI-only too (which
      // Approved-by option is selected). Neither is a billing_profile column, so
      // keep both out of the persisted payload. profileData carries every real
      // column.
      const { saveToDirectory, rateExceptionAuthorizerMode: _authorizerMode, ...profileData } = data;

      // Guard the DB check constraint (rate_exception = true REQUIRES a non-empty
      // rate_exception_authorized_by) before the round trip. The editor also
      // blocks Save on this, so reaching here means something bypassed the form.
      const rateExceptionErrors = validateRateException(data);
      if (Object.keys(rateExceptionErrors).length > 0) {
        throw new Error(Object.values(rateExceptionErrors).join(" "));
      }
      const alias = findAlias(data.payer_name, payerAliases);
      const payer_alias_id = alias?.id || data.payer_alias_id;

      // Authorization period. The same policy the editor renders decides what
      // this payer must carry, so no call path can save a windowed payer
      // (ILS / ASC / CalAIM / Alta / Kaiser / Sutter / MC Recuperative) with a
      // missing or inverted authorization window. The editor blocks Save on the
      // identical check — reaching here means something bypassed the form.
      const savingAlias = alias || (payer_alias_id ? payerAliases.find(a => a.id === payer_alias_id) : null);
      const savingAuthPolicy = authorizationPolicy(savingAlias);
      const savingAuthErrors = validateAuthorizationDates(data, savingAuthPolicy);
      if (Object.keys(savingAuthErrors).length > 0) {
        throw new Error(Object.values(savingAuthErrors).join(" "));
      }

      // Validate payer alias mapping before saving
      if (payer_alias_id) {
        const validationRes = await base44.functions.invoke("validateBillingProfileMapping", {
          payer_alias_id,
          payer_name: data.payer_name,
        });
        if (!validationRes.data?.valid) {
          throw new Error(validationRes.data?.error || "Payer alias validation failed");
        }
      }

      // "Save to Directory" is a convenience, never a reason to lose the profile. resolveContactForProfile() reuses a matching
      // directory contact, creates one, or - if the database refuses (a login that may not write billing_contact), or anything
      // else goes wrong - returns no contact link plus a notice. The profile below is then saved with the typed name, email,
      // type and phone and billing_contact_id null, and the notice is shown after it has saved (see onSuccess).
      directoryNoticeRef.current = null;
      const contactResult = await resolveContactForProfile({
        data,
        saveToDirectory,
        contactApi: {
          list: () => base44.entities.BillingContact.list(),
          create: (payload) => base44.entities.BillingContact.create(payload),
        },
      });
      const contactId = contactResult.contactId;
      if (contactResult.reusedExisting) {
        toast({
          title: "Contact already exists",
          description: `Using existing contact: ${contactResult.reusedExisting.name}`,
        });
      }
      if (contactResult.notice) {
        console.warn("[BillingProfileSection] Billing contact not saved to the directory; saving the profile without a link:", contactResult.error);
        directoryNoticeRef.current = contactResult.notice;
      } else if (contactResult.attempted) {
        // Refresh the directory queries so every dropdown shows the new / reused contact.
        qc.invalidateQueries({ queryKey: ["billing-contacts"] });
        qc.invalidateQueries({ queryKey: ["BillingContact"] });
      }

      const payload = {
        ...profileData,
        resident_id: residentId,
        rate_amount: parseFloat(data.rate_amount),
        payer_alias_id: payer_alias_id || undefined,
        end_date: data.end_date || undefined,
        loa_reference_number: data.loa_reference_number || null,
        authorization_start_date: data.authorization_start_date || undefined,
        authorization_exp_date: data.authorization_exp_date || undefined,
        // Normalize empty-string date → undefined. Base44's schema treats
        // `format: "date"` strictly and rejects "" — leaving the field as ""
        // can cause the entire update to be silently rejected or partially
        // applied, which is the root cause of the "Enable Recurring Billing"
        // toggle not persisting on edit-pencil saves for legacy profiles
        // whose next_invoice_date was never set.
        next_invoice_date: data.next_invoice_date || undefined,
        recoup_start_date: data.recoup_start_date || undefined,
        move_in_date_override: data.move_in_date_override || undefined,
        // Send null (not undefined) when these contact/text fields are cleared.
        // Base44 DROPS undefined keys from the update payload, so `|| undefined`
        // made a cleared value silently fail to persist (e.g. clearing the
        // Billing Contact left the prior "Dan Arbios" in place). null is sent and
        // explicitly clears the field (matches the `|| null` pattern in handleSave).
        // billing_contact_* move as a unit via BillingContactSelector, so clearing
        // the selector — or picking a contact missing a field — correctly blanks each.
        // payer_email is safe to clear: the billing recipient is derived at
        // read/send time by resolveBillingRecipient (src/lib/billingRecipient.js)
        // — alias.invoice_email → billing_contact_email → payer_email — and the
        // resolver treats null/undefined identically. Date fields above
        // intentionally stay `|| undefined` because Base44 rejects "" for format:"date".
        payer_email: data.payer_email || null,
        billing_contact_id: contactId || null,
        billing_contact_name: data.billing_contact_name || null,
        billing_contact_email: data.billing_contact_email || null,
        billing_contact_type: data.billing_contact_type || null,
        billing_contact_phone: data.billing_contact_phone || null,
        approver_name: data.approver_name || null,
        purchase_order_number: data.purchase_order_number || null,
        is_primary: !!data.is_primary,
        // authorization_required is derived below, after the alias policy is known.
        hold_services: !!data.hold_services,
        recurring_enabled: !!data.recurring_enabled,
      };

      // ── Custom rate exception ────────────────────────────────────────────
      // Writes ONLY the rate_exception_* columns — rate_amount, recurring_*, and
      // everything else the billing engine reads are untouched by this block.
      if (data.rate_exception === true) {
        payload.rate_exception = true;
        payload.rate_exception_authorized_by = (data.rate_exception_authorized_by || "").trim();
        payload.rate_exception_reason = data.rate_exception_reason || null;
        payload.rate_exception_standard_rate =
          data.rate_exception_standard_rate === "" || data.rate_exception_standard_rate === null || data.rate_exception_standard_rate === undefined
            ? null
            : Number(data.rate_exception_standard_rate);
        payload.rate_exception_approved_at = data.rate_exception_approved_at || null;
        payload.rate_exception_notes = (data.rate_exception_notes || "").trim() || null;
        payload.rate_exception_document_url = (data.rate_exception_document_url || "").trim() || null;
        payload.rate_exception_set_by = user?.id || null;
        payload.rate_exception_set_at = new Date().toISOString();
      } else {
        payload.rate_exception = false;
        payload.rate_exception_standard_rate = null;
        payload.rate_exception_approved_at = null;
        payload.rate_exception_approved_by_user_id = null;
        payload.rate_exception_document_url = null;
        payload.rate_exception_set_by = null;
        payload.rate_exception_set_at = null;
        // rate_exception_notes and rate_exception_authorized_by are deliberately
        // left ALONE for history. rate_exception_notes in particular doubles as a
        // general-purpose profile notes field on unflagged profiles (e.g.
        // "Discharged/moved out 06/02/26") — dropping the keys means the update
        // never touches them.
        delete payload.rate_exception_notes;
        delete payload.rate_exception_authorized_by;
        delete payload.rate_exception_reason;
      }

      // authorization_required is DERIVED, never a checkbox the operator has to
      // remember: a payer whose policy demands an authorization window requires
      // one, and so does any profile that actually carries authorization data.
      // It is never forced OFF here — an existing flag is left standing.
      const hasAnyAuthValue = !!(
        data.loa_reference_number || data.authorization_start_date || data.authorization_exp_date
      );
      payload.authorization_required =
        !!data.authorization_required ||
        savingAuthPolicy.startRequired ||
        savingAuthPolicy.endRequired ||
        hasAnyAuthValue;

      // Auto-disable recurring if profile is being closed.
      // Only force-off when status is inactive/paused, or end_date is already in the past.
      // A future end_date means the profile is still active now — do NOT override the operator's choice.
      // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
      const endDateIsPast = payload.end_date && payload.end_date < new Date().toISOString().slice(0, 10);
      if (payload.status === 'inactive' || payload.status === 'paused' || payload.status === 'ended' || endDateIsPast) {
        payload.recurring_enabled = false;
      }
      // Ended and Paused also turn billing_active off, as the database's own
      // writers do (run_recuperative_autostop, ensure_mc_lt_billing_on_wrap).
      // Readers such as the collections worklist and the payer roster exclude
      // a profile by billing_active OR status 'inactive', so without this an
      // Ended / Paused profile set here would still count there. To bring a
      // paused profile back, set Active and tick Billing Active again.
      if (payload.status === 'ended' || payload.status === 'paused') {
        payload.billing_active = false;
      }

      // Bed-lease residents: the Private Pay portion is collected by the leasing
      // home, not SSC. Force recurring off and clear next_invoice_date on the
      // write path so a stale UI value or a bypassed lock can't smuggle it back
      // on. The DB trigger enforces the same rule server-side, so no path can
      // land a bed-lease private-pay profile with recurring on.
      if (isBedLeaseResident && payload.billing_type === "private_pay") {
        payload.recurring_enabled = false;
        payload.next_invoice_date = null;
      }

      // Derive defaults the operator didn't explicitly fill in. Previously this
      // block was gated on `!editing` (CREATE only), but that left the EDIT
      // path inconsistent: a user enabling recurring on a legacy profile whose
      // next_invoice_date was never populated would save `recurring_enabled=true`
      // alongside `next_invoice_date=undefined`. The empty date is silently
      // dropped by Base44 (or rejects the update entirely under strict
      // format:"date" validation), leaving recurring effectively unpersisted.
      //
      //   - next_invoice_date: anchored to billing start_date + alias schedule.
      //     Without this, recurringBillingRun never picks up the profile.
      //   - recurring_enabled: auto-true ONLY if alias.automation_enabled is
      //     true AND we're creating. Never flip the operator's explicit choice
      //     on edit.
      const aliasForDerive = alias || (payer_alias_id ? payerAliases.find(a => a.id === payer_alias_id) : null);
      if (aliasForDerive) {
        if (payload.recurring_enabled && !payload.next_invoice_date && payload.start_date) {
          const computed = computeNextInvoiceDateFromStart(payload.start_date, aliasForDerive);
          if (computed) {
            console.log("[BillingProfileSection] Auto-computed next_invoice_date for recurring save", {
              editing: !!editing,
              start_date: payload.start_date,
              schedule: aliasForDerive.invoice_schedule,
              next_invoice_date: computed,
            });
            payload.next_invoice_date = computed;
          }
        }
        // Bed-lease private pay is exempt from the alias.automation_enabled
        // auto-flip: Private Pay (Resident's Portion) carries automation_enabled=true
        // for regular residents, but for a bed-lease resident SSC never bills
        // that portion at all.
        const bedLeasePrivatePay = isBedLeaseResident && payload.billing_type === "private_pay";
        if (!editing && aliasForDerive.automation_enabled === true && payload.recurring_enabled !== true && !bedLeasePrivatePay) {
          console.log("[BillingProfileSection] Auto-enabling recurring (alias.automation_enabled=true)");
          payload.recurring_enabled = true;
          if (!payload.next_invoice_date && payload.start_date) {
            const computed = computeNextInvoiceDateFromStart(payload.start_date, aliasForDerive);
            if (computed) payload.next_invoice_date = computed;
          }
        }
      }

      console.log("[BillingProfileSection] Saving profile", {
        editing: !!editing,
        recurring_enabled: payload.recurring_enabled,
        next_invoice_date: payload.next_invoice_date,
        status: payload.status,
        end_date: payload.end_date,
      });

      return editing
        ? base44.entities.BillingProfile.update(editing.id, payload)
        : base44.entities.BillingProfile.create(payload);
    },
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: ["billing-profiles", residentId] });
      qc.invalidateQueries({ queryKey: ["all-billing-profiles"] });

      // Derived billing flags (CEPS, Charity/Subsidy, Rate Exception) are
      // computed SERVER-SIDE from exactly these four columns. When one of them
      // moved, re-run the sync so the chips match the profile that was just
      // saved, then refetch them. The UI never derives a flag itself. A sync
      // failure is reported but never undoes the save — the flags are a
      // read-model, not the record.
      const before = editing
        ? [editing.payer_name, editing.billing_contact_email, editing.billing_contact_name, editing.rate_exception === true]
        : null;
      const after = [
        saved?.payer_name, saved?.billing_contact_email, saved?.billing_contact_name, saved?.rate_exception === true,
      ];
      const flagInputsChanged = !before || before.some((v, i) => (v ?? null) !== (after[i] ?? null));
      if (flagInputsChanged) {
        supabase
          .rpc("sync_resident_billing_flags", { p_resident_id: residentId })
          .then(({ error: syncError }) => {
            if (syncError) {
              toast({ title: "Billing flags not refreshed", description: syncError.message, variant: "destructive" });
            }
            qc.invalidateQueries({ queryKey: ["resident-billing-flags", residentId] });
          });
      }

      const residentName = `${resident?.first_name || ""} ${resident?.last_name || ""}`.trim() || "resident";
      logActivity({
        action_type: editing ? "billing_profile_updated" : "billing_profile_created",
        entity_type: "BillingProfile",
        entity_id: saved?.id || residentId,
        description: `${editing ? "Updated" : "Created"} billing profile "${form.payer_name}" for ${residentName}`,
      });
      setOpen(false);
      setEditing(null);
      setForm(empty);
      setContactEmailError(null);
      setBlankEmailWarning(false);
      toast({ title: editing ? "Profile updated" : "Profile added" });
      if (directoryNoticeRef.current) {
        toast({ title: directoryNoticeRef.current.title, description: directoryNoticeRef.current.description });
        directoryNoticeRef.current = null;
      }
    },
    onError: (err) => {
      directoryNoticeRef.current = null;
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  // Save gate. Two UI-only checks run before the mutation:
  //   1. billing_contact_email must be blank or a valid address (format only —
  //      existing rows are never read or rewritten by this). Skipped when the
  //      payer alias locks the billing email: the contact input is not rendered
  //      then, so a stale value could not be corrected by the operator.
  //   2. a profile whose resolved recipient is `none` raises a warning dialog
  //      naming the delivery-time fallback, so the person saving sees where
  //      invoices will go. A profile whose alias supplies the email can never
  //      reach this dialog.
  // Neither changes the email resolution order in the invoice pipeline.
  const responsiblePartyEmail = (resident?.responsible_party_email || "").trim();

  const handleSaveClick = () => {
    const recipient = resolveBillingRecipient(form, formAlias);
    if (!recipient.locked) {
      const problem = emailError(form.billing_contact_email);
      if (problem) { setContactEmailError(problem); return; }
    }
    setContactEmailError(null);
    if (recipient.source === "none") {
      // Close the editor first so the two Radix dialogs never stack their
      // focus traps. `form` and `editing` are left intact, so "Enter a
      // billing contact" reopens the editor exactly where it was.
      setOpen(false);
      setBlankEmailWarning(true);
      return;
    }
    saveMutation.mutate(form);
  };

  const openNew = () => { setEditing(null); setForm(empty); setContactEmailError(null); setOpen(true); };
  const openEdit = (p) => {
    setEditing(p);
    // Build base form from saved profile data
    const base = {
      payer_name: p.payer_name || "",
      payer_email: p.payer_email || "",
      payer_alias_id: p.payer_alias_id || "",
      payer_type: LEGACY_PAYER_MAP[p.payer_type] || p.payer_type || "PrivatePay",
      billing_type: p.billing_type || "private_pay",
      is_primary: !!p.is_primary,
      authorization_required: !!p.authorization_required,
      loa_reference_number: p.loa_reference_number || "",
      authorization_start_date: p.authorization_start_date || "",
      authorization_exp_date: p.authorization_exp_date || "",
      hold_services: !!p.hold_services,
      rate_type: p.rate_type || "monthly",
      rate_amount: p.rate_amount?.toString() || "",
      pay_terms: p.pay_terms || payTermsStringFromDays(payerAliases.find(a => a.id === p.payer_alias_id)?.payment_terms_days) || null,
      start_date: p.start_date || "",
      end_date: p.end_date || "",
      status: p.status || "active",
      recoup_start_date: p.recoup_start_date || "",
      recoup_override: !!p.recoup_override,
      is_imported: !!p.is_imported,
      billing_active: p.billing_active !== false,
      move_in_date_override: p.move_in_date_override || "",
      recurring_enabled: !!p.recurring_enabled,
      recurring_frequency: p.recurring_frequency || "monthly",
      next_invoice_date: p.next_invoice_date || "",
      late_fee_enabled: !!p.late_fee_enabled,
      late_fee_amount: p.late_fee_amount ?? 100,
      grace_period_days: p.grace_period_days ?? 5,
      billing_contact_id: p.billing_contact_id || "",
      billing_contact_name: p.billing_contact_name || "",
      billing_contact_email: p.billing_contact_email || "",
      billing_contact_type: p.billing_contact_type || "",
      billing_contact_phone: p.billing_contact_phone || "",
      saveToDirectory: false,
      approver_name: p.approver_name || "",
      purchase_order_number: p.purchase_order_number || "",
      // Custom rate exception — the flag is the boolean column only.
      rate_exception: p.rate_exception === true,
      rate_exception_reason: p.rate_exception_reason || "",
      rate_exception_notes: p.rate_exception_notes || "",
      rate_exception_authorized_by: p.rate_exception_authorized_by || "",
      rate_exception_standard_rate:
        p.rate_exception_standard_rate === null || p.rate_exception_standard_rate === undefined
          ? ""
          : String(p.rate_exception_standard_rate),
      rate_exception_approved_at: p.rate_exception_approved_at || "",
      rate_exception_document_url: p.rate_exception_document_url || "",
      rateExceptionAuthorizerMode: authorizerModeFor(p.rate_exception_authorized_by),
    };
    // Hydrate alias-controlled fields strictly by payer_alias_id (id-first lookup).
    // Name-based fallback is reserved for legacy profiles that predate the
    // payer_alias_id column. Reading by id prevents stale `payer_name` strings
    // (e.g. left over from a Change Payer leak) from resolving to the wrong alias.
    const aliasById = base.payer_alias_id
      ? payerAliases.find(a => a.id === base.payer_alias_id)
      : null;
    const aliasForLegacy = !aliasById && !base.payer_alias_id
      ? findAlias(base.payer_name, payerAliases, base.payer_type)
      : null;
    const resolvedAlias = aliasById || aliasForLegacy;

    if (base.payer_alias_id && !aliasById) {
      console.warn("[BillingProfileSection.openEdit] payer_alias_id set but not found in payerAliases", {
        profileId: p.id,
        payer_alias_id: base.payer_alias_id,
        payer_name: base.payer_name,
        payerAliasesLoaded: payerAliases.length,
      });
    }

    let withAlias = base;
    if (resolvedAlias) {
      const derivedRateType = rateTypeForAlias(resolvedAlias);
      withAlias = {
        ...base,
        payer_alias_id: resolvedAlias.id,
        payer_name: resolvedAlias.alias || base.payer_name,
        pay_terms: termsFromDays(resolvedAlias.payment_terms_days),
        rate_type: derivedRateType,
        billing_type: CANONICAL_TO_BILLING_TYPE[resolvedAlias.canonical] ?? base.billing_type,
        recurring_frequency: freqFromSchedule(resolvedAlias.invoice_schedule),
      };

      // Legacy profiles created before next_invoice_date auto-compute may have
      // an empty next_invoice_date. Populate the field for operator visibility
      // so they can see and confirm the suggested value — but do NOT auto-save.
      // The operator must click Save to persist it.
      if (!withAlias.next_invoice_date && withAlias.start_date) {
        const computed = computeNextInvoiceDateFromStart(withAlias.start_date, resolvedAlias);
        if (computed) {
          console.warn("[BillingProfileSection.openEdit] Legacy profile missing next_invoice_date; suggesting computed value", {
            profileId: p.id,
            start_date: withAlias.start_date,
            schedule: resolvedAlias.invoice_schedule,
            suggested: computed,
          });
          withAlias.next_invoice_date = computed;
        }
      }
    }
    setForm(withAlias);
    setOpen(true);
  };

  // React to a billing-checklist item click (focusTarget set by the Billing tab):
  // open the matching editor and scroll the relevant card into view, then clear
  // the target so it doesn't re-fire. Never dead-ends — falls back to a scroll.
  useEffect(() => {
    if (!focusTarget) return;
    const primary = activeProfiles.find(p => p.is_primary) || activeProfiles[0] || null;

    if (focusTarget === "authorization") {
      setAuthOpenNonce(n => n + 1); // opens the primary profile's AuthorizationSection edit form
    } else if (focusTarget === "secondary_profile") {
      openNew(); // add a resident's-portion secondary profile
    } else {
      // rate_config | billing_contact | billing_profile_active
      if (primary) openEdit(primary);
      else openNew();
    }

    requestAnimationFrame(() => {
      const el = primaryCardRef.current || sectionRef.current;
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    onFocusHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTarget]);

  // Resolve form alias: payer_alias_id is now primary (set directly from PayerAlias dropdown)
  // Fall back to findAlias for legacy profiles that predate this change
  const formAlias = payerAliases.find(a => a.id === form.payer_alias_id) || findAlias(form.payer_name, payerAliases, form.payer_type);
  // Where this profile's invoices go, and whether the operator may change it.
  // locked === true means the payer alias owns the address (alias.invoice_email
  // is set): the contact selector and payer-email input are not rendered.
  const formRecipient = resolveBillingRecipient(form, formAlias);
  // ── Authorization period ──────────────────────────────────────────────────
  // Which auth fields this payer has, which are required, and what they are
  // called — all from the canonical, never a substring match on the alias name.
  // The errors are BLOCKING: a payer that authorizes a fixed window cannot be
  // saved without its dates, because the first anyone would otherwise hear of
  // an expiry is a rejected invoice.
  const authPolicy = authorizationPolicy(formAlias);
  const authDatesRequired = authPolicy.startRequired || authPolicy.endRequired;
  const authErrors = validateAuthorizationDates(form, authPolicy);
  const authInvalid = Object.keys(authErrors).length > 0;
  const formExpectedTerms = formAlias ? termsFromDays(formAlias.payment_terms_days) : null;
  const termsDrift = formExpectedTerms && form.pay_terms !== formExpectedTerms;
  // payer_alias_id is required — block save and billing_active if missing
  const formPayerMissing = !formAlias && payerAliases.length > 0;

  // Bug 3: warn when adding/editing a primary profile whose payer requires a
  // secondary profile (resident's portion) but none exists yet. Prefer the
  // alias's requires_secondary_profile flag; fall back to the canonical list.
  const formRequiresSecondary = !!formAlias && (
    formAlias.requires_secondary_profile === true ||
    REQUIRES_SECONDARY_CANONICALS.includes(formAlias.canonical)
  );
  // A secondary profile is any active non-primary profile other than the one
  // currently being edited.
  const hasSecondaryProfile = activeProfiles.some(
    p => p.is_primary === false && p.id !== editing?.id
  );
  const showSecondaryWarning = formRequiresSecondary && !hasSecondaryProfile;

  // ── Custom rate exception (form state) ─────────────────────────────────────
  // Mirrors the DB check constraint: flag on ⇒ authorizer required. Reason is
  // required by the editor too. Both surface as inline field errors and block Save.
  const rateExceptionErrors = validateRateException(form);
  const rateExceptionInvalid = Object.keys(rateExceptionErrors).length > 0;

  const toggleRateException = (checked) => {
    if (!checked) {
      // Only confirm when a PERSISTED flag is being removed — that's the case
      // where the resident's profile banner actually disappears.
      if (
        editing?.rate_exception === true &&
        !window.confirm("Remove the custom rate flag? The banner will disappear from this resident's profile.")
      ) {
        return;
      }
      // Notes + authorized-by stay in state (and untouched in the DB) for history.
      setForm(prev => ({
        ...prev,
        rate_exception: false,
        rate_exception_standard_rate: "",
        rate_exception_approved_at: "",
        rate_exception_document_url: "",
      }));
      return;
    }
    const aliasDefaultRate = formAlias?.default_rate;
    setForm(prev => ({
      ...prev,
      rate_exception: true,
      // Prefill the standard rate from the payer alias only when the alias
      // actually carries one (today: Charity + MC Recuperative); otherwise blank.
      rate_exception_standard_rate:
        prev.rate_exception_standard_rate !== ""
          ? prev.rate_exception_standard_rate
          : aliasDefaultRate === null || aliasDefaultRate === undefined
            ? ""
            : String(aliasDefaultRate),
      rate_exception_approved_at: prev.rate_exception_approved_at || todayLA(),
      rateExceptionAuthorizerMode: prev.rateExceptionAuthorizerMode || authorizerModeFor(prev.rate_exception_authorized_by),
    }));
  };

  const setAuthorizerMode = (mode) => {
    setForm(prev => ({
      ...prev,
      rateExceptionAuthorizerMode: mode,
      // Named approver → persist that name. "Other" → keep any existing custom
      // text, but don't carry a named approver over into the free-text field.
      rate_exception_authorized_by:
        mode === "other"
          ? (RATE_EXCEPTION_AUTHORIZERS.includes((prev.rate_exception_authorized_by || "").trim())
              ? ""
              : prev.rate_exception_authorized_by)
          : mode,
    }));
  };

  // Bug 3 instrumentation: log every condition that could disable the Save button
  // when the modal is open, so we can pinpoint the firing branch on reproduction.
  const saveDisabledReasons = open ? {
    missing_payer_type: !form.payer_type,
    missing_rate_amount: !form.rate_amount,
    missing_start_date: !form.start_date,
    formPayerMissing,
    rate_exception_invalid: rateExceptionInvalid,
    authorization_invalid: authInvalid,
    saveMutation_isPending: saveMutation.isPending,
  } : null;
  if (saveDisabledReasons && Object.values(saveDisabledReasons).some(Boolean)) {
    console.warn("[BillingProfileSection] Save button disabled — firing conditions", {
      ...saveDisabledReasons,
      payer_alias_id: form.payer_alias_id,
      payer_name: form.payer_name,
      payer_type: form.payer_type,
      rate_amount: form.rate_amount,
      start_date: form.start_date,
      payerAliasesLoaded: payerAliases.length,
      formAliasResolved: !!formAlias,
    });
  }

  return (
    <>
      <Card ref={sectionRef}>
         <CardHeader className="pb-3 flex flex-row items-center justify-between">
           <div className="flex items-center gap-4">
             <CardTitle className="text-sm font-medium text-muted-foreground">Billing Profiles</CardTitle>
             {activeProfiles.length > 0 && (() => {
               const total = activeProfiles.reduce((sum, p) => sum + (p.rate_amount || 0), 0);
               const rateTypes = [...new Set(activeProfiles.map(p => p.rate_type).filter(Boolean))];
               const unitLabel = rateTypes.length === 1 ? `/${rateTypes[0]}` : null;
               return (
                 <div className="text-sm">
                   <span className="text-muted-foreground">Total Combined: </span>
                   <span className="font-semibold text-foreground">
                     ${total.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                   </span>
                   {unitLabel && <span className="text-xs text-muted-foreground ml-1">{unitLabel}</span>}
                 </div>
               );
             })()}
           </div>
           <Button size="sm" variant="outline" onClick={openNew}>
             <Plus className="w-3.5 h-3.5 mr-1.5" />Add Profile
           </Button>
         </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-4"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : activeProfiles.length === 0 ? (
            <div className="text-center py-4">
              <p className="text-sm text-muted-foreground italic">No active billing profiles.</p>
              <Button size="sm" variant="outline" className="mt-2" onClick={openNew}>
                <Plus className="w-3.5 h-3.5 mr-1.5" />Set up billing
              </Button>
              {inactiveCount > 0 && (
                <div className="mt-3">
                  <button
                    onClick={() => setShowInactive(v => !v)}
                    className="text-xs text-muted-foreground hover:text-foreground underline"
                  >
                    {showInactive ? "Hide" : "Show"} {inactiveCount} inactive profile{inactiveCount !== 1 ? "s" : ""}
                  </button>
                  {showInactive && (
                    <div className="mt-2 space-y-2 text-left">
                      {inactiveProfiles.map(profile => (
                        <div key={profile.id} className="border rounded-lg p-3 opacity-60 bg-muted/30">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-sm font-medium text-muted-foreground">{profile.payer_name}</p>
                              <Badge variant="outline" className="text-xs bg-gray-100 text-gray-500 capitalize">{profile.status}</Badge>
                              {profile.billing_type && (
                                <Badge variant="outline" className={`text-xs ${BILLING_TYPE_COLORS[profile.billing_type] || ""}`}>
                                  {BILLING_TYPE_LABELS[profile.billing_type] || profile.billing_type}
                                </Badge>
                              )}
                              <CustomRateChip profile={profile} />
                            </div>
                            <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={() => openEdit(profile)}>
                              <Pencil className="w-3 h-3" />
                            </Button>
                          </div>
                          <div className="grid grid-cols-3 gap-2 text-xs text-muted-foreground mt-2">
                            <div><span className="block">Rate</span><span className="font-medium">${profile.rate_amount?.toLocaleString("en-US", { minimumFractionDigits: 2 })} / {profile.rate_type}</span></div>
                            <div><span className="block">Start</span><span className="font-medium">{profile.start_date ? format(parseISO(profile.start_date), "MMM d, yy") : "—"}</span></div>
                            <div><span className="block">End</span><span className="font-medium">{profile.end_date ? format(parseISO(profile.end_date), "MMM d, yy") : "—"}</span></div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {(() => {
                // Section-level hint: surface "this resident was imported" once per section,
                // so future viewers don't get confused seeing an old move-in date with no
                // earlier invoices. The per-profile BillingStartPanel still renders the
                // detailed badges and dates for each profile.
                const importedProfile = activeProfiles.find(p => p.activation_mode === 'existing_resident_import');
                if (!importedProfile) return null;
                const billingStart = importedProfile.start_date
                  ? format(parseISO(importedProfile.start_date), "MMM d, yyyy")
                  : "—";
                const moveIn = (importedProfile.move_in_date_override || resident?.move_in_date)
                  ? format(parseISO(importedProfile.move_in_date_override || resident?.move_in_date), "MMM d, yyyy")
                  : "—";
                return (
                  <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 flex items-start gap-2 text-xs">
                    <Info className="w-3.5 h-3.5 text-blue-700 shrink-0 mt-0.5" />
                    <p className="text-blue-900">
                      Imported resident — billing started <strong>{billingStart}</strong>. Move-in was <strong>{moveIn}</strong>. Historical billing was handled outside this system.
                    </p>
                  </div>
                );
              })()}
              {activeProfiles.map(profile => {
                const recuperativeStatus = calcRecuperativeStatus(profile, profiles);
                const recuperativeDays = profile.billing_type === "recuperative" ? calcRecuperativeDays(profile, profiles) : null;
                const payerRule = findAlias(profile.payer_name, payerAliases, profile.payer_type);
                // Source of truth is the payer alias canonical, resolved by this
                // profile's payer_alias_id (mirrors the id-based lookups used for
                // formAlias / the payer label), NOT the denormalized payer_type.
                const profileAlias = payerAliases.find(a => a.id === profile.payer_alias_id);
                const isMCRecuperative = isMCRecup(profileAlias);
                const profileRecipient = resolveBillingRecipient(profile, profileAlias);
                const drift = aliasPayTermsDrift(profile, payerAliases);
                const missingPayer = !profile.payer_alias_id;
                return (
                  <div
                    key={profile.id}
                    ref={profile.id === primaryProfileId ? primaryCardRef : undefined}
                    className="border-2 rounded-lg p-3 space-y-2"
                    style={missingPayer ? { borderColor: "#ef4444", backgroundColor: "#fef2f2" } : isMCRecuperative ? { borderColor: "#ff00ff", backgroundColor: "#fff0ff" } : {
                      borderColor: recuperativeStatus && recuperativeStatus !== "normal" ? "#fcd34d" : "hsl(var(--border))",
                    }}
                  >
                    {/* Bed-lease guardrail: for a bed-lease resident, the Private
                        Pay portion is collected by the leasing care home, not us.
                        Presentation-only — does not disable the card or change any
                        billing field. Uses the same placement_type trigger as the
                        top-of-page banner so they never disagree. */}
                    {profile.billing_type === "private_pay" && isBedLeaseResident && (
                      <div className="flex items-start gap-2 rounded border border-purple-200 bg-purple-50 px-2.5 py-2 text-xs text-purple-900">
                        <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>
                          <strong>{BED_LEASE_PRIVATE_PAY_BANNER_TEXT}</strong>
                        </span>
                      </div>
                    )}

                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-medium">{profile.payer_name}</p>
                        {profile.is_primary && (
                          <span className="inline-flex items-center gap-0.5 text-xs text-amber-600">
                            <Star className="w-3 h-3 fill-amber-400 text-amber-400" />Primary
                          </span>
                        )}
                        {profile.billing_type && (
                          <Badge variant="outline" className={`text-xs ${BILLING_TYPE_COLORS[profile.billing_type] || ""}`}>
                            {BILLING_TYPE_LABELS[profile.billing_type] || profile.billing_type}
                          </Badge>
                        )}
                        {recuperativeStatus && recuperativeStatus !== "normal" && (
                          <Badge variant="outline" className={`text-xs ${RECUPERATIVE_STATUS_COLORS[recuperativeStatus]}`}>
                            {RECUPERATIVE_STATUS_LABELS[recuperativeStatus]}
                          </Badge>
                        )}
                        {profile.hold_services && (
                          <Badge variant="outline" className="text-xs bg-red-50 text-red-600">Hold</Badge>
                        )}
                        {missingPayer && (
                          <Badge variant="outline" className="text-xs bg-red-100 text-red-700 border-red-300">
                            ⚠ No Payer Assigned
                          </Badge>
                        )}
                        {/* Recipient visibility, from resolveBillingRecipient.
                            A profile whose payer alias supplies the email is
                            labelled with the alias and can NEVER read
                            "Billed to Responsible Party". That wording is
                            reserved for source === "none", where delivery
                            falls through to the resident's responsible
                            party. Display only — no writes. */}
                        {profileRecipient.locked ? (
                          <Badge
                            variant="outline"
                            className="text-xs bg-blue-50 text-blue-700 border-blue-200"
                            title={`Billing email is set on the payer alias (${profileRecipient.aliasName}): ${profileRecipient.email}`}
                          >
                            {profileRecipient.label}
                          </Badge>
                        ) : profileRecipient.source === "none" ? (
                          <Badge
                            variant="outline"
                            className="text-xs bg-gray-100 text-gray-600 border-gray-300"
                            title="No billing email on this profile or its payer alias."
                          >
                            Billed to Responsible Party
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="text-xs bg-gray-100 text-gray-600 border-gray-300"
                            title={profileRecipient.email}
                          >
                            {profileRecipient.label}
                          </Badge>
                        )}
                        <CustomRateChip profile={profile} />
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-xs h-7 px-2"
                        onClick={() => setChangePayerProfile(profile)}
                      >
                        Change Payer
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={() => openEdit(profile)}>
                        <Pencil className="w-3 h-3" />
                      </Button>
                    </div>

                    {/* Missing payer error — blocks billing */}
                    {missingPayer && (
                      <div className="flex items-start gap-2 text-xs bg-red-50 border border-red-200 rounded px-2 py-2 text-red-700">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>
                          <strong>Billing profile must have a payer assigned before creating an invoice.</strong> Edit this profile and select a Payer to link it.
                        </span>
                      </div>
                    )}

                    {/* Alias drift warning */}
                    {!missingPayer && drift && (
                      <div className="flex items-center gap-2 text-xs bg-amber-50 border border-amber-200 rounded px-2 py-1.5 text-amber-800">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Pay terms ({profile.pay_terms?.replace(/_/g, " ")}) differ from payer alias ({drift.expectedTerms?.replace(/_/g, " ")}).
                        <button onClick={() => openEdit(profile)} className="underline ml-1">Fix</button>
                      </div>
                    )}


                    <div className="grid grid-cols-3 gap-2 text-xs text-muted-foreground">
                      <div>
                        <span className="block">Payer</span>
                        <span className="font-medium text-foreground">
                          {payerAliases.find(a => a.canonical === profile.payer_type?.toLowerCase())?.alias ||
                           payerAliases.find(a => a.id === profile.payer_alias_id)?.alias ||
                           PAYER_TYPE_LABEL[profile.payer_type] || profile.payer_type}
                        </span>
                      </div>
                      <div>
                        <span className="block">Rate</span>
                        <span className="font-medium text-foreground">
                          ${profile.rate_amount?.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / {profile.rate_type}
                        </span>
                        <RateHistoryCountBadge
                          profileId={profile.id}
                          onClick={() => setRateHistoryOpenFor(profile.id, true)}
                        />
                      </div>
                      <div>
                        <span className="block">Effective</span>
                        <span className="font-medium text-foreground">
                          {profile.start_date ? format(parseISO(profile.start_date), "MMM d, yy") : "—"}
                        </span>
                      </div>
                    </div>

                    {/* Read-only rate-change history (RPC-backed). Collapsed by
                        default; no edit affordances — the rate is changed only
                        through the Edit Billing Profile form. */}
                    <BillingRateHistoryPanel
                      profileId={profile.id}
                      open={!!rateHistoryOpen[profile.id]}
                      onOpenChange={(v) => setRateHistoryOpenFor(profile.id, v)}
                    />

                    {/* Custom rate exception detail. Gated on the boolean column
                        ONLY — this block previously keyed off
                        rate_exception_reason, which showed a warning on any
                        profile carrying a legacy reason code even when no
                        exception was approved. Violet (informational), matching
                        the resident-profile banner, not amber/red. */}
                    {profile.rate_exception === true && (
                      <div className="flex items-start gap-2 text-xs bg-violet-50 border border-violet-200 rounded px-3 py-2 mt-1 dark:bg-violet-500/10 dark:border-violet-900">
                        <BadgeDollarSign className="w-3.5 h-3.5 text-violet-600 shrink-0 mt-0.5 dark:text-violet-300" />
                        <div className="space-y-0.5 min-w-0">
                          <p className="font-semibold text-violet-900 dark:text-violet-200">
                            Custom rate{profile.rate_exception_reason ? ` — ${rateExceptionReasonLabel(profile.rate_exception_reason)}` : ""}
                          </p>
                          {profile.rate_exception_authorized_by && (
                            <p className="text-violet-800 dark:text-violet-300">
                              Approved by: <strong>{profile.rate_exception_authorized_by}</strong>
                            </p>
                          )}
                          {profile.rate_exception_standard_rate !== null && profile.rate_exception_standard_rate !== undefined && (
                            <p className="text-violet-800 dark:text-violet-300">
                              Standard rate: {formatRateMoney(profile.rate_exception_standard_rate)}
                            </p>
                          )}
                          {profile.rate_exception_notes && (
                            <p className="text-violet-700 italic break-words dark:text-violet-300">"{profile.rate_exception_notes}"</p>
                          )}
                        </div>
                      </div>
                    )}

                    {profile.billing_contact_name && (
                      <div className="text-xs text-muted-foreground border-t border-border/50 pt-2 mt-2">
                        <div className="font-semibold text-foreground mb-0.5">Billing Contact</div>
                        <div>{profile.billing_contact_name}</div>
                        {profile.billing_contact_email && (
                          <div className="text-xs text-primary hover:underline">{profile.billing_contact_email}</div>
                        )}
                      </div>
                    )}

                    {profileRecipient.email && (
                      <div className="text-xs text-muted-foreground">
                        <span>Invoice email: </span>
                        <span className="font-medium text-foreground">{profileRecipient.email}</span>
                        {profileRecipient.locked && (
                          <span className="ml-1">(from payer alias {profileRecipient.aliasName})</span>
                        )}
                      </div>
                    )}

                    {/* Authorization section — shown for any payer that HAS an
                        authorization period: one whose policy requires the dates
                        (ILS / ASC / CalAIM / Alta / Kaiser / Sutter / MC
                        Recuperative / MC Long-Term's SBA start date), or one
                        flagged authorization_required on the alias or profile.
                        The section itself renders nothing for Private Pay and
                        Charity. */}
                    {(() => {
                      const alias = payerAliases.find(a => a.id === profile.payer_alias_id);
                      if (
                        !alias?.authorization_required &&
                        !profile.authorization_required &&
                        !requiresAuthorizationDates(alias)
                      ) return null;
                      return (
                        <AuthorizationSection
                          profile={profile}
                          resident={resident}
                          payerAliases={payerAliases}
                          autoOpenEdit={profile.id === primaryProfileId ? authOpenNonce : 0}
                        />
                      );
                    })()}

                    {profile.billing_type === "recuperative" && recuperativeDays !== null && (
                      <div className={`text-xs px-2 py-1 rounded ${RECUPERATIVE_STATUS_COLORS[recuperativeStatus || "normal"]}`}>
                        Recuperative: <span className="font-semibold">{recuperativeDays} days used</span>
                        {profile.recoup_override && " · Override active"}
                      </div>
                    )}
                    {payerRule && (
                      <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/50">
                        <span className="text-xs text-muted-foreground flex items-center gap-1">
                          <Info className="w-3 h-3" />
                          {BILLING_RULE_LABELS.invoice_schedule[payerRule.invoice_schedule] || payerRule.invoice_schedule}
                          {payerRule.billing_period_direction === "reverse" && " · Reverse billing"}
                        </span>
                        {payerRule.requires_manual_portal_upload && (
                          <span className="text-xs bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                            <Upload className="w-3 h-3" />Portal Upload
                          </span>
                        )}
                        {payerRule.alert_bookkeeping_on_generation && (
                          <span className="text-xs bg-purple-50 text-purple-700 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                            <Bell className="w-3 h-3" />Bookkeeping Alert
                          </span>
                        )}
                        {payerRule.manual_only && (
                          <span className="text-xs bg-amber-50 text-amber-700 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                            <ZapOff className="w-3 h-3" />Manual Only
                          </span>
                        )}
                      </div>
                    )}
                    {(profile.recurring_enabled || profile.late_fee_enabled) && (
                      <div className="flex flex-wrap gap-2 pt-1 border-t border-border/50">
                        {profile.recurring_enabled && (
                          <span className="text-xs bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded border border-emerald-200">
                            ↻ Recurring {profile.recurring_frequency}
                            {profile.next_invoice_date && ` · Next: ${profile.next_invoice_date}`}
                          </span>
                        )}
                        {profile.late_fee_enabled && (
                          <span className="text-xs bg-orange-50 text-orange-700 px-2 py-0.5 rounded border border-orange-200">
                            Late fee: ${profile.late_fee_amount} after {profile.grace_period_days}d
                          </span>
                        )}
                        {profile.pay_terms && (
                          <span className="text-xs bg-blue-50 text-blue-700 px-2 py-0.5 rounded border border-blue-200">
                            {profile.pay_terms?.replace(/_/g, " ")}
                          </span>
                        )}
                      </div>
                    )}
                    <BillingStartPanel profile={profile} residentMoveInDate={resident?.move_in_date} residentId={residentId} />
                  </div>
                );
              })}
              {inactiveCount > 0 && (
                <div>
                  <button
                    onClick={() => setShowInactive(v => !v)}
                    className="text-xs text-muted-foreground hover:text-foreground underline"
                  >
                    {showInactive ? "Hide" : "Show"} {inactiveCount} inactive profile{inactiveCount !== 1 ? "s" : ""}
                  </button>
                  {showInactive && (
                    <div className="mt-2 space-y-2">
                      {inactiveProfiles.map(profile => (
                        <div key={profile.id} className="border rounded-lg p-3 opacity-60 bg-muted/30">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-sm font-medium text-muted-foreground">{profile.payer_name}</p>
                              <Badge variant="outline" className="text-xs bg-gray-100 text-gray-500">Inactive</Badge>
                              {profile.billing_type && (
                                <Badge variant="outline" className={`text-xs ${BILLING_TYPE_COLORS[profile.billing_type] || ""}`}>
                                  {BILLING_TYPE_LABELS[profile.billing_type] || profile.billing_type}
                                </Badge>
                              )}
                              <CustomRateChip profile={profile} />
                            </div>
                            <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={() => openEdit(profile)}>
                              <Pencil className="w-3 h-3" />
                            </Button>
                          </div>
                          <div className="grid grid-cols-3 gap-2 text-xs text-muted-foreground mt-2">
                            <div>
                              <span className="block">Rate</span>
                              <span className="font-medium">${profile.rate_amount?.toLocaleString("en-US", { minimumFractionDigits: 2 })} / {profile.rate_type}</span>
                            </div>
                            <div>
                              <span className="block">Start</span>
                              <span className="font-medium">{profile.start_date ? format(parseISO(profile.start_date), "MMM d, yy") : "—"}</span>
                            </div>
                            <div>
                              <span className="block">End</span>
                              <span className="font-medium">{profile.end_date ? format(parseISO(profile.end_date), "MMM d, yy") : "—"}</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Billing Profile" : "New Billing Profile"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">

            {/* Alias sync banner */}
            {formAlias && termsDrift && (
              <div className="flex items-center gap-2 text-xs bg-amber-50 border border-amber-200 rounded px-3 py-2 text-amber-800">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Payer alias <strong>{formAlias.alias}</strong> requires <strong>{formExpectedTerms?.replace(/_/g, " ")}</strong>.</span>
                <button onClick={syncFromAlias} className="ml-auto flex items-center gap-1 text-amber-700 font-semibold underline">
                  <RefreshCw className="w-3 h-3" />Sync
                </button>
              </div>
            )}

            {/* Payer — drives payer_alias_id directly from PayerAlias records (single source of truth) */}
            <div>
              <Label>Payer *</Label>
              <Select
                value={form.payer_alias_id}
                onValueChange={v => {
                  const alias = payerAliases.find(a => a.id === v);
                  console.warn("[BillingProfileSection] Payer dropdown onValueChange", {
                    selectedAliasId: v,
                    aliasFound: !!alias,
                    aliasName: alias?.alias,
                    aliasCanonical: alias?.canonical,
                    payerAliasesLoaded: payerAliases.length,
                  });
                  if (!alias) {
                    console.warn("[BillingProfileSection] Payer dropdown: alias not found — form not updated", { selectedAliasId: v });
                    return;
                  }
                  // Derive payer_type from canonical for backward compatibility with reports/filters
                  const typeEntry = Object.entries(PAYER_TYPE_TO_CANONICAL).find(([, c]) => c === alias.canonical);
                  const payer_type = typeEntry?.[0] || "Other";
                  const updated = applyAliasDefaults(alias.alias, {
                    ...form,
                    payer_alias_id: v,
                    payer_name: alias.alias,
                    payer_type,
                  }, payerAliases);
                  console.warn("[BillingProfileSection] Form after payer selection", {
                    payer_alias_id: updated.payer_alias_id,
                    payer_name: updated.payer_name,
                    payer_type: updated.payer_type,
                    rate_type: updated.rate_type,
                    pay_terms: updated.pay_terms,
                    recurring_frequency: updated.recurring_frequency,
                  });
                  setForm(updated);
                }}
              >
                <SelectTrigger><SelectValue placeholder="Select payer..." /></SelectTrigger>
                <SelectContent>
                  {payerAliases.map(a => (
                    <SelectItem key={a.id} value={a.id}>{a.alias}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {formAlias ? (
                <p className="text-xs text-emerald-700 mt-1">✓ Linked to: <strong>{formAlias.alias}</strong></p>
              ) : formPayerMissing ? (
                <p className="text-xs text-red-600 mt-1 font-medium">
                  ⚠ No payer selected. A payer must be assigned before billing can be activated or invoices created.
                </p>
              ) : null}
            </div>

            {formRecipient.locked ? (
              /* The payer alias owns the billing email. No editable email input
                 and no contact-type picker are offered for this profile — the
                 address is derived, never copied onto the row. */
              <div className="border rounded-lg p-3 bg-blue-50/50 space-y-1">
                <Label className="text-sm font-semibold">Billing Email</Label>
                {/* Same read-only treatment as the alias-sourced Rate Type box
                    below: full-contrast value, "From … alias" chip. Not a
                    disabled <Input> — that renders at 50% opacity and reads
                    as an empty field. */}
                <div className="mt-1 flex items-center gap-2 h-9 px-3 rounded-md border border-input bg-muted/50 text-sm">
                  <Lock className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                  <span className="font-medium text-foreground truncate">{formRecipient.email}</span>
                  <span className="text-xs text-emerald-700 ml-auto shrink-0">From payer alias</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Billing email is set on the payer alias ({formRecipient.aliasName}) and cannot be overridden here.
                </p>
              </div>
            ) : (
              <>
                {/* Billing Contact Selector */}
                <BillingContactSelector
                  canSaveToDirectory={canSaveToDirectory}
                  value={{ id: form.billing_contact_id, name: form.billing_contact_name, email: form.billing_contact_email, type: form.billing_contact_type, phone: form.billing_contact_phone }}
                  onChange={(contact) => {
                    setContactEmailError(null);
                    setForm({
                      ...form,
                      billing_contact_id: contact?.id || "",
                      billing_contact_name: contact?.name || "",
                      billing_contact_email: contact?.email || "",
                      billing_contact_type: contact?.type || "",
                      billing_contact_phone: contact?.phone || "",
                      saveToDirectory: contact?.saveToDirectory || false,
                    });
                  }}
                />
                {contactEmailError && (
                  <p className="text-xs text-red-600 -mt-2">Billing contact email: {EMAIL_ERROR_MESSAGE}</p>
                )}

                {/* Invoice Email */}
                <div>
                  <Label>Invoice Email (Payer)</Label>
                  <Input
                    type="email"
                    value={form.payer_email}
                    onChange={e => setForm({ ...form, payer_email: e.target.value })}
                    placeholder="billing@payer.com"
                  />
                  <p className="text-xs text-muted-foreground mt-1">Direct payer contact (optional, if different from billing contact)</p>
                </div>
              </>
            )}

            {/* Sutter / payer-specific fields */}
            {formAlias?.canonical === 'sutter' && (
              <div className="border border-blue-200 bg-blue-50 rounded-lg p-3 space-y-3">
                <p className="text-xs font-semibold text-blue-700 uppercase tracking-wide">Sutter Invoice Fields</p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">Approver Name</Label>
                    <Input
                      className="mt-1"
                      value={form.approver_name}
                      onChange={e => setForm({ ...form, approver_name: e.target.value })}
                      placeholder="Valentino Walker"
                    />
                    <p className="text-xs text-muted-foreground mt-0.5">Defaults to "Valentino Walker" if blank</p>
                  </div>
                  <div>
                    <Label className="text-xs">Purchase Order Number</Label>
                    <Input
                      className="mt-1"
                      value={form.purchase_order_number}
                      onChange={e => setForm({ ...form, purchase_order_number: e.target.value })}
                      placeholder="e.g. PO-12345 (optional)"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Billing type + status */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Billing Type</Label>
                <Select value={form.billing_type} onValueChange={v => setForm({ ...form, billing_type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="recuperative">Recuperative</SelectItem>
                    <SelectItem value="long_term">Long Term</SelectItem>
                    <SelectItem value="private_pay">Private Pay</SelectItem>
                    <SelectItem value="supplemental">Supplemental</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Status</Label>
                <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {BILLING_PROFILE_STATUSES.map(st => (
                      <SelectItem key={st.value} value={st.value}>{st.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Rate */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Rate Type</Label>
                {formAlias ? (
                  <div className="mt-1 flex items-center gap-2 h-9 px-3 rounded-md border border-input bg-muted/50 text-sm">
                    <span className="font-medium capitalize">{form.rate_type}</span>
                    <span className="text-xs text-emerald-700 ml-auto">From alias</span>
                  </div>
                ) : (
                  <Select value={form.rate_type} onValueChange={v => setForm({ ...form, rate_type: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="daily">Daily</SelectItem>
                      <SelectItem value="monthly">Monthly</SelectItem>
                      <SelectItem value="flat_period">Flat Period</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </div>
              <div>
                <Label>Rate Amount *</Label>
                {formAlias?.rate_locked ? (
                  <>
                    <div className="mt-1 flex items-center gap-2 h-9 px-3 rounded-md border border-input bg-muted/50 text-sm">
                      <span className="font-mono font-medium">${Number(form.rate_amount).toFixed(2)}</span>
                      <span className="text-xs text-amber-700 ml-auto">Rate locked</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">Rate set by payer — contact Admin to update</p>
                  </>
                ) : (
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                    <Input type="number" value={form.rate_amount} onChange={e => setForm({ ...form, rate_amount: e.target.value })} onWheel={e => e.target.blur()} placeholder="0.00" className="pl-6" />
                  </div>
                )}
              </div>
            </div>

            {/* Custom rate exception — writes ONLY the rate_exception_* columns.
                rate_exception is the single trigger for the resident-profile
                banner; nothing here touches rate_amount or recurring billing. */}
            <div className="border border-violet-200 bg-violet-50 rounded-lg p-3 space-y-3 dark:border-violet-900 dark:bg-violet-500/10">
              <div className="flex items-start gap-2">
                <input
                  type="checkbox"
                  id="rate_exception"
                  checked={!!form.rate_exception}
                  onChange={e => toggleRateException(e.target.checked)}
                  className="w-4 h-4 mt-0.5"
                />
                <Label htmlFor="rate_exception" className="text-sm font-semibold text-violet-800 cursor-pointer dark:text-violet-200">
                  <span className="inline-flex items-center gap-1.5">
                    <BadgeDollarSign className="w-3.5 h-3.5" />
                    This rate is an approved exception to the standard rate
                  </span>
                </Label>
              </div>

              {form.rate_exception && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">Approved by *</Label>
                      <Select value={form.rateExceptionAuthorizerMode} onValueChange={setAuthorizerMode}>
                        <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue placeholder="Select approver" /></SelectTrigger>
                        <SelectContent>
                          {RATE_EXCEPTION_AUTHORIZERS.map(name => (
                            <SelectItem key={name} value={name}>{name}</SelectItem>
                          ))}
                          <SelectItem value="other">Other</SelectItem>
                        </SelectContent>
                      </Select>
                      {form.rateExceptionAuthorizerMode === "other" && (
                        <Input
                          className="mt-1.5 h-8 text-xs"
                          placeholder="Approver name"
                          value={form.rate_exception_authorized_by}
                          onChange={e => setForm({ ...form, rate_exception_authorized_by: e.target.value })}
                        />
                      )}
                      {rateExceptionErrors.rate_exception_authorized_by && (
                        <p className="text-xs text-red-600 mt-1">{rateExceptionErrors.rate_exception_authorized_by}</p>
                      )}
                    </div>
                    <div>
                      <Label className="text-xs">Reason *</Label>
                      <Select
                        value={form.rate_exception_reason}
                        onValueChange={v => setForm({ ...form, rate_exception_reason: v })}
                      >
                        <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue placeholder="Select reason" /></SelectTrigger>
                        <SelectContent>
                          {RATE_EXCEPTION_REASON_OPTIONS.map(o => (
                            <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {/* A legacy code that predates the picklist still shows its raw value. */}
                      {form.rate_exception_reason
                        && !RATE_EXCEPTION_REASON_OPTIONS.some(o => o.value === form.rate_exception_reason) && (
                        <p className="text-xs text-muted-foreground mt-1">
                          Stored value: {rateExceptionReasonLabel(form.rate_exception_reason)} — pick a reason above to replace it.
                        </p>
                      )}
                      {rateExceptionErrors.rate_exception_reason && (
                        <p className="text-xs text-red-600 mt-1">{rateExceptionErrors.rate_exception_reason}</p>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">Standard rate</Label>
                      <div className="relative mt-1">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
                        <Input
                          type="number"
                          className="h-8 text-xs pl-6"
                          placeholder="0.00"
                          value={form.rate_exception_standard_rate}
                          onChange={e => setForm({ ...form, rate_exception_standard_rate: e.target.value })}
                          onWheel={e => e.target.blur()}
                        />
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Optional — what the standard/SBA rate would be.
                        {formAlias?.default_rate !== null && formAlias?.default_rate !== undefined && (
                          <> Alias default: {formatRateMoney(formAlias.default_rate)}.</>
                        )}
                      </p>
                    </div>
                    <div>
                      <Label className="text-xs">Approval date</Label>
                      <Input
                        type="date"
                        className="mt-1 h-8 text-xs"
                        value={form.rate_exception_approved_at}
                        onChange={e => setForm({ ...form, rate_exception_approved_at: e.target.value })}
                      />
                    </div>
                  </div>

                  <div>
                    <Label className="text-xs">Notes</Label>
                    <Textarea
                      className="mt-1 min-h-[60px] text-xs"
                      placeholder="Optional detail about the approved exception"
                      value={form.rate_exception_notes}
                      onChange={e => setForm({ ...form, rate_exception_notes: e.target.value })}
                    />
                    <p className="text-xs text-muted-foreground mt-0.5">
                      This field is shared with general profile notes — edit, don't erase, any existing text.
                    </p>
                  </div>

                  <div>
                    <Label className="text-xs">Approval document URL</Label>
                    <Input
                      className="mt-1 h-8 text-xs"
                      placeholder="https://… (approval PDF or screenshot)"
                      value={form.rate_exception_document_url}
                      onChange={e => setForm({ ...form, rate_exception_document_url: e.target.value })}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Dates */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Start Date *</Label>
                <Input type="date" value={form.start_date} onChange={e => {
                  const newDate = e.target.value;
                  setForm(prev => {
                    // Keep recoup_start_date in sync with start_date UNLESS the user
                    // has manually set it to a different value (i.e. they diverged intentionally).
                    const recoupIsLinked = !prev.recoup_start_date || prev.recoup_start_date === prev.start_date;
                    return {
                      ...prev,
                      start_date: newDate,
                      recoup_start_date: recoupIsLinked ? newDate : prev.recoup_start_date,
                    };
                  });
                }} />
              </div>
              <div>
                <Label>End Date</Label>
                <Input type="date" value={form.end_date} onChange={e => setForm({ ...form, end_date: e.target.value })} />
              </div>
            </div>

            {/* Pay Terms — locked from alias when matched */}
            <div>
              <Label>Pay Terms</Label>
              {formAlias ? (
                <div className="mt-1 flex items-center gap-2 h-9 px-3 rounded-md border border-input bg-muted/50 text-sm">
                  <span className="font-medium">{form.pay_terms?.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}</span>
                  <span className="text-xs text-emerald-700 ml-auto">Locked from payer alias</span>
                </div>
              ) : (
                <Select value={form.pay_terms} onValueChange={v => setForm({ ...form, pay_terms: v })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="due_on_receipt">Due on Receipt</SelectItem>
                    <SelectItem value="net_10">Net 10</SelectItem>
                    <SelectItem value="net_15">Net 15</SelectItem>
                    <SelectItem value="net_30">Net 30</SelectItem>
                    <SelectItem value="net_45">Net 45</SelectItem>
                    <SelectItem value="net_60">Net 60</SelectItem>
                    <SelectItem value="net_90">Net 90</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>

            {/* Recurring Billing */}
            {isBedLeaseResident && form.billing_type === "private_pay" ? (
              <div className="border border-purple-300 bg-purple-50 rounded-lg p-3 space-y-2 dark:bg-purple-950/40 dark:border-purple-800">
                <div className="flex items-center gap-2">
                  <input type="checkbox" id="recurring_enabled_locked" checked={false} disabled className="w-4 h-4 opacity-60" />
                  <Label htmlFor="recurring_enabled_locked" className="text-sm font-semibold text-purple-900 dark:text-purple-100">
                    Recurring billing locked off (bed lease)
                  </Label>
                </div>
                <p className="text-xs text-purple-900 dark:text-purple-100">
                  {BED_LEASE_PRIVATE_PAY_BANNER_TEXT} Recurring stays off and no next-invoice date is set.
                </p>
              </div>
            ) : (
            <div className="border border-emerald-200 bg-emerald-50 rounded-lg p-3 space-y-3">
              <div className="flex items-center gap-2">
                <input type="checkbox" id="recurring_enabled" checked={form.recurring_enabled}
                  onChange={e => setForm({ ...form, recurring_enabled: e.target.checked })} className="w-4 h-4" />
                <Label htmlFor="recurring_enabled" className="text-sm font-semibold text-emerald-700 cursor-pointer">Enable Recurring Billing</Label>
              </div>
              {form.recurring_enabled && (
                <>
                  {formAlias?.invoice_schedule && (
                    <p className="text-xs text-emerald-700">
                      Schedule from alias: <strong>{BILLING_RULE_LABELS.invoice_schedule[formAlias.invoice_schedule] || formAlias.invoice_schedule}</strong>
                    </p>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">Frequency</Label>
                      {formAlias ? (
                        <div className="mt-1 flex items-center gap-2 h-8 px-3 rounded-md border border-input bg-muted/50 text-xs">
                          <span className="font-medium capitalize">{form.recurring_frequency?.replace(/_/g, " ")}</span>
                          <span className="text-xs text-emerald-700 ml-auto">From alias</span>
                        </div>
                      ) : (
                        <Select value={form.recurring_frequency} onValueChange={v => setForm({ ...form, recurring_frequency: v })}>
                          <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="monthly">Monthly</SelectItem>
                            <SelectItem value="semi_monthly">Semi-Monthly (15th &amp; Last)</SelectItem>
                            <SelectItem value="weekly">Weekly</SelectItem>
                            <SelectItem value="daily">Daily</SelectItem>
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                    <div>
                      <Label className="text-xs">Next Invoice Date</Label>
                      <Input type="date" className="mt-1 h-8 text-xs" value={form.next_invoice_date} onChange={e => setForm({ ...form, next_invoice_date: e.target.value })} />
                    </div>
                  </div>
                </>
              )}
            </div>
            )}

            {/* Late Fee */}
            <div className="border border-orange-200 bg-orange-50 rounded-lg p-3 space-y-3">
              <div className="flex items-center gap-2">
                <input type="checkbox" id="late_fee_enabled" checked={form.late_fee_enabled}
                  onChange={e => setForm({ ...form, late_fee_enabled: e.target.checked })} className="w-4 h-4" />
                <Label htmlFor="late_fee_enabled" className="text-sm font-semibold text-orange-700 cursor-pointer">Enable Late Fees</Label>
              </div>
              {form.late_fee_enabled && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">Late Fee Amount ($)</Label>
                    <Input type="number" className="mt-1 h-8 text-xs" value={form.late_fee_amount} onChange={e => setForm({ ...form, late_fee_amount: parseFloat(e.target.value) || 0 })} onWheel={e => e.target.blur()} />
                  </div>
                  <div>
                    <Label className="text-xs">Grace Period (days)</Label>
                    <Input type="number" className="mt-1 h-8 text-xs" value={form.grace_period_days} onChange={e => setForm({ ...form, grace_period_days: parseInt(e.target.value) || 0 })} onWheel={e => e.target.blur()} />
                  </div>
                </div>
              )}
            </div>

            {/* ── Authorization ──────────────────────────────────────────────
                ONE editor for every payer. Which fields appear, and which are
                required, is decided by authorizationPolicy(alias) — see
                src/lib/authorizationPolicy.js:

                  • Private Pay / Charity        → no authorization at all
                  • MasterCare Long-Term         → SBA start date only. AN SBA
                    HAS NO EXPIRATION AND IS NEVER RENEWED, so there is no end
                    date, no expiry badge and no renewal prompt.
                  • MasterCare Recuperative, ILS,
                    ASC, CalAIM, Alta, Kaiser,
                    Sutter                       → start + end, BOTH REQUIRED.
                    (On Recuperative the end date is the 90-day recuperative
                    stop date read by recuperative_stop_date() — not an expiry.)

                Save is blocked on authErrors; saving with any authorization
                value set flips authorization_required=true in the mutation. */}
            {(authPolicy.showStart || authPolicy.showEnd) && (
              <div className="border border-indigo-200 bg-indigo-50 rounded-lg p-3 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-xs font-semibold text-indigo-700 uppercase tracking-wide">Authorization</p>
                  {authDatesRequired && (
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                      Required for {formAlias?.alias || "this payer"}
                    </span>
                  )}
                </div>

                {authPolicy.showReference && (
                  <div>
                    <Label className="text-xs">
                      {authPolicy.referenceLabel}{" "}
                      <span className="font-normal text-muted-foreground">(optional)</span>
                    </Label>
                    <Input
                      className="mt-1"
                      value={form.loa_reference_number}
                      onChange={e => setForm({ ...form, loa_reference_number: e.target.value })}
                      placeholder="e.g. LOA-2025-12345"
                    />
                  </div>
                )}

                <div className={authPolicy.showEnd ? "grid grid-cols-2 gap-3" : ""}>
                  {authPolicy.showStart && (
                    <div>
                      <Label className="text-xs">
                        {authPolicy.startLabel}
                        {authPolicy.startRequired && <span className="text-destructive"> *</span>}
                      </Label>
                      <ValidatedDateInput
                        className="mt-1"
                        value={form.authorization_start_date}
                        onChange={e => setForm({ ...form, authorization_start_date: e.target.value })}
                      />
                      {authErrors.authorization_start_date && (
                        <p className="text-xs text-destructive mt-1">{authErrors.authorization_start_date}</p>
                      )}
                    </div>
                  )}
                  {authPolicy.showEnd && (
                    <div>
                      <Label className="text-xs">
                        {authPolicy.endLabel}
                        {authPolicy.endRequired && <span className="text-destructive"> *</span>}
                      </Label>
                      {/* Authorization terms vary by payer and by resident — the
                          dates come off the authorization letter itself and are
                          NEVER auto-derived from a renewal period. */}
                      <ValidatedDateInput
                        className="mt-1"
                        value={form.authorization_exp_date}
                        onChange={e => setForm({ ...form, authorization_exp_date: e.target.value })}
                      />
                      {authErrors.authorization_exp_date && (
                        <p className="text-xs text-destructive mt-1">{authErrors.authorization_exp_date}</p>
                      )}
                    </div>
                  )}
                </div>

                {authPolicy.note && <p className="text-xs text-muted-foreground">{authPolicy.note}</p>}
              </div>
            )}

            {/* Flags */}
            <div className="flex flex-wrap gap-6">
              <div className="flex items-center gap-2">
                <input type="checkbox" id="is_primary" checked={form.is_primary}
                  onChange={e => setForm({ ...form, is_primary: e.target.checked })} className="w-4 h-4" />
                <Label htmlFor="is_primary" className="cursor-pointer">Primary Profile</Label>
              </div>
              <div className="flex items-center gap-2">
                <input type="checkbox" id="hold_services" checked={form.hold_services}
                  onChange={e => setForm({ ...form, hold_services: e.target.checked })} className="w-4 h-4" />
                <Label htmlFor="hold_services" className="cursor-pointer">Hold Services</Label>
              </div>
            </div>

            {/* Billing Start / Go-Live */}
            <div className="border border-blue-200 bg-blue-50 rounded-lg p-3 space-y-3">
              <p className="text-xs font-semibold text-blue-700 uppercase tracking-wide">Billing Start Controls</p>
              <div className="flex flex-wrap gap-4">
                <div className="flex items-center gap-2">
                  <input type="checkbox" id="is_imported" checked={form.is_imported}
                    onChange={e => setForm({ ...form, is_imported: e.target.checked, billing_active: !e.target.checked })}
                    className="w-4 h-4" />
                  <Label htmlFor="is_imported" className="cursor-pointer text-sm">Imported Resident</Label>
                </div>
                {!form.is_imported && (
                  <div className="flex items-center gap-2">
                    <input type="checkbox" id="billing_active"
                      checked={form.billing_active && !formPayerMissing}
                      disabled={formPayerMissing}
                      onChange={e => setForm({ ...form, billing_active: e.target.checked })} className="w-4 h-4 disabled:opacity-40" />
                    <Label htmlFor="billing_active" className={`text-sm ${formPayerMissing ? "text-muted-foreground cursor-not-allowed" : "cursor-pointer"}`}>
                      Billing Active {formPayerMissing && <span className="text-red-500 text-xs">(requires payer assignment)</span>}
                    </Label>
                  </div>
                )}
              </div>
              {form.is_imported && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">Historical Move-In Date</Label>
                    <Input type="date" className="mt-1" value={form.move_in_date_override}
                      onChange={e => setForm({ ...form, move_in_date_override: e.target.value })} />
                    <p className="text-xs text-muted-foreground mt-0.5">Preserved for records — not used for billing</p>
                  </div>
                  <div>
                    <Label className="text-xs">Billing Go-Live / Start Date *</Label>
                    <Input type="date" className="mt-1" value={form.start_date}
                      onChange={e => setForm({ ...form, start_date: e.target.value })} />
                    <p className="text-xs text-muted-foreground mt-0.5">First invoice will use this date</p>
                  </div>
                </div>
              )}
              {form.is_imported && (
                <div className="flex items-center gap-2">
                  <input type="checkbox" id="billing_active_imp" checked={form.billing_active}
                    onChange={e => setForm({ ...form, billing_active: e.target.checked })} className="w-4 h-4" />
                  <Label htmlFor="billing_active_imp" className="cursor-pointer text-sm">Activate billing now (or use "Start Billing" button later)</Label>
                </div>
              )}
              {!form.is_imported && (
                <p className="text-xs text-muted-foreground">
                  New resident: billing start defaults to move-in date. Mid-cycle starts will be prorated per payer rules.
                </p>
              )}
            </div>

            {/* Recuperative fields */}
            {form.billing_type === "recuperative" && (
              <div className="border border-purple-200 bg-purple-50 rounded-lg p-3 space-y-3">
                <p className="text-xs font-semibold text-purple-700 uppercase tracking-wide">Recuperative Tracking</p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Recuperative Start Date</Label>
                    <Input type="date" value={form.recoup_start_date}
                      onChange={e => setForm({ ...form, recoup_start_date: e.target.value })} />
                    <p className="text-xs text-muted-foreground mt-1">Defaults to billing start date if blank</p>
                  </div>
                  <div className="flex items-center gap-2 pt-6">
                    <input type="checkbox" id="recoup_override" checked={form.recoup_override}
                      onChange={e => setForm({ ...form, recoup_override: e.target.checked })} className="w-4 h-4" />
                    <Label htmlFor="recoup_override" className="cursor-pointer text-sm">Override 90-day limit</Label>
                  </div>
                </div>
              </div>
            )}
          </div>
          {showSecondaryWarning && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <div>
                <p className="font-semibold">Secondary profile required</p>
                <p className="mt-0.5">
                  {formAlias?.alias || "This payer"} residents need a secondary profile
                  (Private Pay Resident's Portion or Charity) to cover the resident's portion.
                  No secondary profile exists for this resident yet — add one after saving.
                </p>
              </div>
            </div>
          )}
          <DialogFooter>
            {editing && (
              <Button 
                variant="destructive" 
                disabled={deleteChecking}
                onClick={async () => {
                  // Delete guard: a profile with invoices, holds or autopay is
                  // history. The database refuses that delete anyway (FK
                  // restrict); check first so the person is told what to do.
                  setDeleteChecking(true);
                  const counts = {};
                  try {
                    await Promise.all(PROFILE_HISTORY_SOURCES.map(async ({ table }) => {
                      const { count, error } = await supabase
                        .from(table)
                        .select("id", { count: "exact", head: true })
                        .eq("billing_profile_id", editing.id);
                      counts[table] = error ? null : (count ?? null);
                    }));
                  } catch {
                    // a thrown request leaves its count unset: profileDeleteBlock fails closed
                  } finally {
                    setDeleteChecking(false);
                  }
                  const block = profileDeleteBlock(counts);
                  if (block.blocked) {
                    toast({ title: "Can't delete this profile", description: block.reason, variant: "destructive" });
                    return;
                  }
                  if (window.confirm(`Delete "${form.payer_name}" billing profile? It has no invoices or other history. This cannot be undone.`)) {
                    base44.entities.BillingProfile.delete(editing.id).then(() => {
                      qc.invalidateQueries({ queryKey: ["billing-profiles", residentId] });
                      setOpen(false);
                      setEditing(null);
                      setForm(empty);
                      toast({ title: "Profile deleted" });
                    }).catch(err => toast({ title: "Error", description: deleteErrorMessage(err), variant: "destructive" }));
                  }
                }}
              >
                <Trash2 className="w-4 h-4 mr-1.5" />Delete
              </Button>
            )}
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              onClick={handleSaveClick}
              disabled={!form.payer_type || (!form.rate_amount && !formAlias?.rate_locked) || !form.start_date || formPayerMissing || rateExceptionInvalid || authInvalid || saveMutation.isPending}
              title={
                formPayerMissing
                  ? "A valid PayerAlias must be linked before saving"
                  : rateExceptionInvalid
                    ? Object.values(rateExceptionErrors).join(" ")
                    : undefined
              }
            >
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* No-recipient warning. Opens only when resolveBillingRecipient returns
          source === "none" (no alias invoice_email, no billing contact email,
          no payer email) — a profile whose payer alias supplies the address can
          never reach it. WARNS, never blocks: the operator can save either way.
          It reports where invoices will land under the delivery-time fallback
          — it does not alter that order. */}
      <AlertDialog open={blankEmailWarning} onOpenChange={setBlankEmailWarning}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>No billing email is set</AlertDialogTitle>
            <AlertDialogDescription>
              {responsiblePartyEmail ? (
                <>
                  Invoices for this profile will be sent to{" "}
                  <strong>{resident?.responsible_party_name || "the responsible party"}</strong> at{" "}
                  <strong>{responsiblePartyEmail}</strong>.
                </>
              ) : (
                <>
                  This resident has no responsible party email either, so invoices for this
                  profile will have no recipient. Do not save this profile with recurring
                  billing enabled until a billing contact or responsible party email is set.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              variant="outline"
              onClick={() => { setBlankEmailWarning(false); setOpen(true); }}
            >
              Enter a billing contact
            </Button>
            <Button
              onClick={() => { setBlankEmailWarning(false); saveMutation.mutate(form); }}
              disabled={saveMutation.isPending}
            >
              {responsiblePartyEmail ? "Use responsible party" : "Save anyway"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ChangePayerDialog
        open={!!changePayerProfile}
        onOpenChange={(open) => { if (!open) setChangePayerProfile(null); }}
        profile={changePayerProfile}
        payerAliases={payerAliases}
        residentId={residentId}
        activeProfiles={activeProfiles}
      />
    </>
  );
}