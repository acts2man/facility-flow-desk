/**
 * ChangePayerDialog v3
 *
 * Schedule fields on the new BillingProfile MUST derive from the new
 * PayerAlias defaults — they must NEVER be copied from the previous (now
 * inactive) profile. Copying leaks the old payer's cadence (e.g.
 * semi_monthly, late-fee config, next_invoice_date) into the new profile
 * and was the root cause of Bug 1. Schedule fields are derived via
 * `scheduleFieldsFromAlias()` from `@/lib/billingProfileDefaults`.
 *
 * Contact fields (billing_contact_*, payer_email) DO carry forward.
 *
 * Adds secondary profile intercept: after a successful payer change to a
 * payer that requires secondary (MasterCare Long-Term, Kaiser, ILS, etc.),
 * the close button is replaced with a prompt asking if staff want to create
 * a secondary profile now.
 */

import React, { useState, useMemo, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQueryClient } from "@tanstack/react-query";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle, ArrowRight, CheckCircle2, DollarSign, UserPlus } from "lucide-react";
import { format, parseISO } from "date-fns";
import { scheduleFieldsFromAlias, payTermsStringFromDays } from "@/lib/billingProfileDefaults";

const CANONICAL_TO_PAYER_TYPE = {
  'mastercare_long_term': 'MasterCare_Long_Term',
  'mastercare_recuperative': 'MasterCare_Recuperative',
  'mastercare_medi_cal': 'MediCal',
  'kaiser': 'Kaiser',
  'calaim': 'CalAIM',
  'ils': 'ILS',
  'private_pay': 'PrivatePay',
  'private_pay_full_private_pay': 'PrivatePay',
  'charity_subsidy': 'PrivatePay',
  'alta': 'Other',
  'asc': 'Other',
  'sutter': 'Other',
};

const DAILY_RATE_CANONICALS = ['mastercare_recuperative', 'a_voice_for_seniors'];
const REQUIRES_SECONDARY_CANONICALS = ['mastercare_long_term', 'ils', 'asc', 'alta', 'kaiser', 'a_voice_for_seniors'];
const REQUIRES_AUTH_CANONICALS = ['mastercare_long_term', 'mastercare_recuperative'];

export default function ChangePayerDialog({ open, onOpenChange, profile, payerAliases = [], residentId, activeProfiles = [] }) {
  const [effectiveDate, setEffectiveDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [newPayerAliasId, setNewPayerAliasId] = useState("");
  const [newRateType, setNewRateType] = useState("");
  const [newRateAmount, setNewRateAmount] = useState("");
  const [rateConfirmed, setRateConfirmed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [result, setResult] = useState(null);
  const [secondaryCheckDone, setSecondaryCheckDone] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  // Check secondary profile existence from the activeProfiles prop (already loaded by parent)
  // Exclude the profile being replaced (profile.id) since it will be closed
  // Also exclude the newly created profile to avoid false positive
  const hasSecondaryProfile = useMemo(() =>
    activeProfiles.some(p => 
      p.is_primary === false && 
      p.id !== profile?.id &&
      p.id !== result?.newProfileId
    ),
    [activeProfiles, profile, result]
  );

  useEffect(() => {
    if (newPayerAliasId && profile) {
      const newAlias = payerAliases.find(a => a.id === newPayerAliasId);
      const suggestedRateType = DAILY_RATE_CANONICALS.includes(newAlias?.canonical) ? 'daily' : 'monthly';
      setNewRateType(suggestedRateType);
      setNewRateAmount(String(profile.rate_amount || ""));
      setRateConfirmed(false);
    }
  }, [newPayerAliasId]);

  useEffect(() => {
    if (!open) {
      setEffectiveDate(format(new Date(), "yyyy-MM-dd"));
      setNewPayerAliasId("");
      setNewRateType("");
      setNewRateAmount("");
      setRateConfirmed(false);
      setDone(false);
      setResult(null);
      setIsSubmitting(false);
      setSecondaryCheckDone(false);
    }
  }, [open]);

  const yesterdayFromEffectiveDate = useMemo(() => {
    if (!effectiveDate) return null;
    try {
      const dt = parseISO(effectiveDate);
      dt.setDate(dt.getDate() - 1);
      return format(dt, "yyyy-MM-dd");
    } catch { return null; }
  }, [effectiveDate]);

  const currentAlias = useMemo(() =>
    payerAliases.find(a => a.id === profile?.payer_alias_id),
    [payerAliases, profile]
  );

  const newAlias = useMemo(() =>
    payerAliases.find(a => a.id === newPayerAliasId),
    [payerAliases, newPayerAliasId]
  );

  const availableAliases = useMemo(() =>
    payerAliases.filter(a => a.active !== false && a.id !== profile?.payer_alias_id),
    [payerAliases, profile]
  );

  const newPayerRequiresSecondary = newAlias && (
    newAlias.requires_secondary_profile === true ||
    REQUIRES_SECONDARY_CANONICALS.includes(newAlias.canonical)
  );

  const newPayerRequiresAuth = newAlias && REQUIRES_AUTH_CANONICALS.includes(newAlias.canonical);

  const rateChanged = newRateAmount !== "" && (
    String(newRateAmount) !== String(profile?.rate_amount) ||
    newRateType !== profile?.rate_type
  );

  const canSubmit = !!newPayerAliasId && !!effectiveDate && !!newRateType &&
    !!newRateAmount && Number(newRateAmount) > 0 && rateConfirmed && !isSubmitting;

  const handleChangePayer = async () => {
    if (!canSubmit) return;
    if (isSubmitting) return;
    setIsSubmitting(true);
    let closedProfileSuccessfully = false;

    try {
      await base44.entities.BillingProfile.update(profile.id, {
        end_date: yesterdayFromEffectiveDate,
        status: 'inactive',
        recurring_enabled: false,
        next_invoice_date: null,
      });
      closedProfileSuccessfully = true;

      // Schedule fields MUST derive from the new PayerAlias — never copy from the
      // old profile. Copying leaks the old payer's cadence (e.g. semi_monthly,
      // late-fee config, next_invoice_date) into the new profile. Contact fields
      // (billing_contact_*, payer_email) DO carry forward; schedule fields do not.
      const aliasDefaults = scheduleFieldsFromAlias(newAlias);
      const newPayerHasOwnForm = !!newAlias?.invoice_form_template;

      const payload = {
        resident_id: residentId,
        payer_alias_id: newPayerAliasId,
        payer_name: newAlias?.alias || profile.payer_name,
        payer_type: CANONICAL_TO_PAYER_TYPE[newAlias?.canonical] || profile.payer_type,
        rate_type: newRateType,
        rate_amount: Number(newRateAmount),
        // A payer with its own invoice form gets it at its own address: the old
        // payer's contacts must never receive it.
        payer_email: newPayerHasOwnForm ? undefined : (profile.payer_email || undefined),
        billing_entity_id: profile.billing_entity_id || undefined,
        billing_type: aliasDefaults.billing_type || newAlias?.billing_type || undefined,
        billing_contact_id: newPayerHasOwnForm ? undefined : (profile.billing_contact_id || undefined),
        billing_contact_name: newPayerHasOwnForm ? undefined : (profile.billing_contact_name || undefined),
        billing_contact_email: newPayerHasOwnForm ? undefined : (profile.billing_contact_email || undefined),
        billing_contact_phone: newPayerHasOwnForm ? undefined : (profile.billing_contact_phone || undefined),
        is_primary: profile.is_primary ?? false,
        hold_services: profile.hold_services ?? false,
        // Schedule fields — derived from new alias, NOT old profile
        pay_terms: payTermsStringFromDays(newAlias?.payment_terms_days) ?? null,
        recurring_frequency: aliasDefaults.recurring_frequency || undefined,
        recurring_enabled: false,
        next_invoice_date: undefined,
        // Late-fee and recoup config reset to defaults; operator can re-enable
        // explicitly via Edit if the new payer's contract requires it
        late_fee_enabled: false,
        late_fee_amount: undefined,
        grace_period_days: undefined,
        recoup_override: false,
        authorization_required: newPayerRequiresAuth,
        authorization_start_date: undefined,
        start_date: effectiveDate,
        end_date: null,
        status: 'active',
        billing_active: true,
        is_imported: false,
      };

      const newProfile = await base44.entities.BillingProfile.create(payload);

      qc.invalidateQueries({ queryKey: ["billing-profiles", residentId] });
      qc.invalidateQueries({ queryKey: ["all-billing-profiles"] });
      qc.invalidateQueries({ queryKey: ["payer-aliases"] });

      setResult({
        oldPayerName: currentAlias?.alias || profile.payer_name,
        newPayerName: newAlias?.alias,
        effectiveDate,
        oldRate: `$${Number(profile.rate_amount || 0).toLocaleString()} / ${profile.rate_type || 'monthly'}`,
        newRate: `$${Number(newRateAmount).toLocaleString()} / ${newRateType}`,
        rateChanged,
        newProfileId: newProfile?.id,
      });
      setIsSubmitting(false);
      setDone(true);

    } catch (err) {
      if (closedProfileSuccessfully) {
        try {
          await base44.entities.BillingProfile.update(profile.id, {
            end_date: null,
            status: 'active',
            recurring_enabled: profile.recurring_enabled ?? false,
          });
          toast({
            title: "Change Payer failed — old profile restored",
            description: `New profile creation failed: ${err.message}. The original profile has been restored to active.`,
            variant: "destructive",
          });
        } catch {
          toast({
            title: "Change Payer failed — MANUAL REVIEW REQUIRED",
            description: `New profile creation failed AND rollback failed. Please manually review billing profiles. Error: ${err.message}`,
            variant: "destructive",
          });
        }
      } else {
        toast({
          title: "Change Payer failed",
          description: err.message,
          variant: "destructive",
        });
      }
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    if (isSubmitting) return;
    onOpenChange(false);
  };

  // Called when staff clicks "I'll do it later" on the secondary intercept
  const handleDismissSecondary = () => {
    setSecondaryCheckDone(true);
    handleClose();
  };

  // Called when staff clicks "Go to Billing Tab"
  const handleAddSecondary = () => {
    handleClose();
    if (residentId) {
      window.location.href = `/residents/${residentId}?tab=billing`;
    }
  };

  // Should we show the secondary intercept?
  const showSecondaryIntercept = done &&
    newPayerRequiresSecondary &&
    !hasSecondaryProfile &&
    !secondaryCheckDone;

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) handleClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Change Payer</DialogTitle>
        </DialogHeader>

        {done ? (
          <div className="flex flex-col items-center py-6 gap-3 text-center">
            <CheckCircle2 className="w-12 h-12 text-emerald-500" />
            <p className="font-semibold text-lg">Payer changed successfully</p>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span className="font-medium text-foreground">{result?.oldPayerName}</span>
              <ArrowRight className="w-4 h-4" />
              <span className="font-medium text-foreground">{result?.newPayerName}</span>
            </div>
            <p className="text-xs text-muted-foreground">Effective {result?.effectiveDate}</p>

            <div className="text-xs text-left bg-muted p-3 rounded-md w-full space-y-1">
              <p>✓ Old profile closed with end date {yesterdayFromEffectiveDate}</p>
              <p>✓ New profile created starting {result?.effectiveDate}</p>
              {result?.rateChanged ? (
                <p className="text-emerald-700">✓ Rate updated: {result?.oldRate} → {result?.newRate}</p>
              ) : (
                <p>✓ Rate confirmed: {result?.newRate}</p>
              )}
              <p>✓ Billing contact and hold settings carried forward</p>
              <p>✓ Historical invoices remain unchanged under old profile</p>
              {newPayerRequiresAuth && (
                <p className="text-amber-700">⚠ Remember to confirm authorization for {result?.newPayerName}</p>
              )}
            </div>

            {/* Secondary profile intercept */}
            {showSecondaryIntercept ? (
              <div className="w-full border-2 border-amber-300 rounded-lg p-4 bg-amber-50 space-y-3 text-left">
                <div className="flex items-start gap-2">
                  <UserPlus className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-amber-900 text-sm">
                      Secondary profile required
                    </p>
                    <p className="text-xs text-amber-800 mt-1">
                      {result?.newPayerName} residents need a secondary profile 
                      (Private Pay Resident's Portion or Charity) to cover the 
                      resident's portion. No secondary profile exists for this 
                      resident yet.
                    </p>
                    <p className="text-xs text-amber-700 font-medium mt-2">
                      Do you want to add one now?
                    </p>
                  </div>
                </div>
                <div className="flex gap-2 justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleDismissSecondary}
                    className="text-xs"
                  >
                    I'll do it later
                  </Button>
                  <Button
                    size="sm"
                    onClick={handleAddSecondary}
                    className="text-xs bg-amber-600 hover:bg-amber-700 text-white"
                  >
                    Go to Billing Tab →
                  </Button>
                </div>
              </div>
            ) : (
              <Button onClick={handleClose}>Close</Button>
            )}
          </div>
        ) : (
          <>
            <div className="space-y-4">
              {/* Current payer */}
              <div className="p-3 rounded-lg bg-muted text-sm">
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide mb-1">
                  Current Payer
                </p>
                <p className="font-medium">{currentAlias?.alias || profile?.payer_name || "—"}</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  ${Number(profile?.rate_amount || 0).toLocaleString()} / {profile?.rate_type || "monthly"}
                  {profile?.recurring_enabled && " · Recurring active"}
                </p>
              </div>

              {/* Effective date */}
              <div>
                <Label>Effective Date *</Label>
                <Input
                  type="date"
                  value={effectiveDate}
                  onChange={e => setEffectiveDate(e.target.value)}
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Old payer's last day: {yesterdayFromEffectiveDate || "—"} · New payer starts: {effectiveDate || "—"}
                </p>
              </div>

              {/* New payer */}
              <div>
                <Label>New Payer *</Label>
                <Select value={newPayerAliasId} onValueChange={setNewPayerAliasId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select new payer" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableAliases.map(a => (
                      <SelectItem key={a.id} value={a.id}>{a.alias}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Rate verification section */}
              {newPayerAliasId && (
                <div className="border-2 border-amber-300 rounded-lg p-4 bg-amber-50 space-y-3">
                  <div className="flex items-center gap-2">
                    <DollarSign className="w-5 h-5 text-amber-600 shrink-0" />
                    <div>
                      <p className="font-semibold text-amber-900 text-sm">
                        Verify billing rate for {newAlias?.alias}
                      </p>
                      <p className="text-xs text-amber-800 mt-0.5">
                        The rate has been pre-filled from the previous profile. You MUST confirm
                        or correct it before proceeding.
                      </p>
                    </div>
                  </div>

                  <div className="bg-white rounded-md p-3 text-xs text-muted-foreground">
                    <p>Previous rate: <strong className="text-foreground">
                      ${Number(profile?.rate_amount || 0).toLocaleString()} / {profile?.rate_type || "monthly"}
                    </strong></p>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">Rate Type *</Label>
                      <Select value={newRateType} onValueChange={(v) => { setNewRateType(v); setRateConfirmed(false); }}>
                        <SelectTrigger className="h-9">
                          <SelectValue placeholder="Select type" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="daily">Daily</SelectItem>
                          <SelectItem value="monthly">Monthly</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label className="text-xs">Rate Amount *</Label>
                      <div className="relative">
                        <span className="absolute left-3 top-2 text-muted-foreground text-sm">$</span>
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={newRateAmount}
                          onChange={(e) => { setNewRateAmount(e.target.value); setRateConfirmed(false); }}
                          onWheel={e => e.target.blur()}
                          className="pl-6 h-9"
                          placeholder="0.00"
                        />
                      </div>
                    </div>
                  </div>

                  <div
                    className={`flex items-start gap-3 p-3 rounded-md border-2 cursor-pointer transition-colors ${
                      rateConfirmed ? 'border-emerald-400 bg-emerald-50' : 'border-amber-300 bg-white hover:border-amber-400'
                    }`}
                    onClick={() => {
                      if (newRateType && newRateAmount && Number(newRateAmount) > 0) {
                        setRateConfirmed(!rateConfirmed);
                      }
                    }}
                  >
                    <div className={`w-5 h-5 rounded border-2 shrink-0 mt-0.5 flex items-center justify-center ${
                      rateConfirmed ? 'border-emerald-500 bg-emerald-500' : 'border-amber-400 bg-white'
                    }`}>
                      {rateConfirmed && <span className="text-white text-xs font-bold">✓</span>}
                    </div>
                    <div>
                      <p className={`text-sm font-semibold ${rateConfirmed ? 'text-emerald-800' : 'text-amber-900'}`}>
                        {rateConfirmed
                          ? `Confirmed: $${Number(newRateAmount || 0).toLocaleString()} / ${newRateType}`
                          : "I confirm this rate is correct for " + (newAlias?.alias || "this payer")}
                      </p>
                      {!rateConfirmed && (
                        <p className="text-xs text-amber-700 mt-0.5">
                          Click to confirm. You cannot proceed until the rate is verified.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* What this change will do */}
              {newPayerAliasId && rateConfirmed && (
                <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900 space-y-1">
                  <p className="font-medium">What this change will do:</p>
                  <ul className="ml-3 list-disc space-y-0.5">
                    <li>Close current {currentAlias?.alias} profile on {yesterdayFromEffectiveDate}</li>
                    <li>Create new {newAlias?.alias} profile starting {effectiveDate}</li>
                    <li>
                      Set rate to ${Number(newRateAmount || 0).toLocaleString()} / {newRateType}
                      {rateChanged && (
                        <span className="text-blue-700 font-medium"> (changed from ${Number(profile?.rate_amount || 0).toLocaleString()} / {profile?.rate_type})</span>
                      )}
                    </li>
                    <li>Copy billing contact and hold settings</li>
                    <li>Historical invoices remain unchanged under old profile</li>
                  </ul>
                </div>
              )}

              {/* Warnings */}
              {newPayerRequiresAuth && newPayerAliasId && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900 flex gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  <div>
                    <p className="font-semibold">{newAlias?.alias} requires authorization</p>
                    <p className="mt-0.5">Confirm authorization has been received before billing begins.</p>
                  </div>
                </div>
              )}

              {newPayerRequiresSecondary && newPayerAliasId && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900 flex gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  <div>
                    <p className="font-semibold">Secondary profile typically required</p>
                    <p className="mt-0.5">{newAlias?.alias} residents usually need a secondary profile. You'll be prompted to add one after saving.</p>
                  </div>
                </div>
              )}

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
                <p className="font-medium text-slate-700 mb-1">Change Payer vs. Edit Profile</p>
                <p>Use <strong>Change Payer</strong> when the payer itself changes.</p>
                <p className="mt-1">Use <strong>Edit</strong> for rate corrections, contact updates, or hold settings.</p>
              </div>
            </div>

            <DialogFooter className="mt-4">
              <Button variant="outline" onClick={handleClose} disabled={isSubmitting}>
                Cancel
              </Button>
              <Button onClick={handleChangePayer} disabled={!canSubmit}>
                {isSubmitting ? "Changing Payer..." : "Confirm Change"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}