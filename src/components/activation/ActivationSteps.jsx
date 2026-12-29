import { leadActivationPrefill } from "@/lib/leadToActivation.js";
import React, { useState, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { resolveStorageUrl } from "@/lib/storageUrls";
import { format, parseISO, endOfMonth, differenceInDays } from "date-fns";
import { safeFormat } from "@/lib/dateValidation";
import { AlertCircle, CheckCircle2, Upload, AlertTriangle, Send } from "lucide-react";

// Today in Pacific Time as YYYY-MM-DD. PT is the canonical timezone for date-only billing logic.
const todayPT = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import MoveInDateCorrection from "@/components/activation/MoveInDateCorrection";
import { draftDatesAfterMoveInCorrection } from "@/lib/moveInCorrection";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Info } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { useCanSendWrapPacket } from "@/hooks/useCanSendWrapPacket";
import { CANONICAL_TO_BILLING_TYPE } from "@/lib/billingProfileDefaults";
import {
  isMCRecup,
  isMCLongTerm,
  isMasterCare,
  isPrivatePay,
  isPrivatePayFull,
  isASC,
  isILS,
  isKaiser,
  isSutter,
  isCalAIM,
  isAVoiceForSeniors,
  isAlta,
  isCharity,
  findAliasByPayerText,
  getCanonical,
} from "@/lib/payerCanonical";
import {
  authorizationPolicy,
  validateAuthorizationDates,
} from "@/lib/authorizationPolicy";
import {
  isMCWrapPacketResident,
  allWrapDocsPresentInDraft,
  wrapDocsFromDraft,
  resolveWrapPacketRecipient,
  WRAP_PACKET_REQUIRED_TYPES,
} from "@/lib/wrapPacket";
import { persistResidentDocsIdempotent } from "@/lib/residentDocs";
import FirstMonthRentCard from "@/components/activation/FirstMonthRentCard";
import { PCP_STATUS_MEDICARE, PCP_STATUS_LABELS, MEDICARE_PCP_NOTE } from "@/lib/pcpStatus";

// ─── Step 1: Placement Details ────────────────────────────────────────────────
export function Step1PlacementDetails({ resident, assignment, room, facility, bed, inPersonAssessment, onNeedConvert }) {
  const moveInDate = safeFormat(assignment?.start_date);
  const payerType = inPersonAssessment?.payer_type_confirmed || "Not confirmed";
  const agreedRate = inPersonAssessment?.placement_rate_agreed ? `$${inPersonAssessment.placement_rate_agreed}` : "—";

  if (!assignment) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 py-12">
        <AlertCircle className="w-12 h-12 text-amber-600" />
        <div className="text-center space-y-2">
          <p className="font-semibold text-foreground">This resident has not been assigned a bed yet.</p>
          <p className="text-sm text-muted-foreground">Please complete the Convert to Resident step first.</p>
        </div>
        <Button onClick={onNeedConvert} className="bg-primary hover:bg-primary/90">Convert to Resident</Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 flex items-start gap-3">
        <AlertCircle className="w-5 h-5 text-blue-600 mt-0.5 flex-shrink-0" />
        <p className="text-sm text-blue-800">Bed is already locked. This step is for confirmation only.</p>
      </div>
      <div className="grid grid-cols-2 gap-6">
        <div><Label className="text-xs text-muted-foreground uppercase">Resident Name</Label><p className="text-lg font-semibold mt-1">{resident?.first_name} {resident?.last_name}</p></div>
        <div><Label className="text-xs text-muted-foreground uppercase">Facility</Label><p className="text-lg font-semibold mt-1">{facility?.name || "—"}</p></div>
        <div><Label className="text-xs text-muted-foreground uppercase">Room</Label><p className="text-lg font-semibold mt-1">{room?.room_number || "—"}</p></div>
        <div><Label className="text-xs text-muted-foreground uppercase">Bed</Label><p className="text-lg font-semibold mt-1">{bed?.bed_label || "—"}</p></div>
        <div><Label className="text-xs text-muted-foreground uppercase">Move-In Date</Label><p className="text-lg font-semibold mt-1">{moveInDate}</p></div>
        <div><Label className="text-xs text-muted-foreground uppercase">Payer Type</Label><p className="text-lg font-semibold mt-1">{payerType}</p></div>
        <div><Label className="text-xs text-muted-foreground uppercase">Agreed Rate</Label><p className="text-lg font-semibold mt-1">{agreedRate}</p></div>
      </div>
    </div>
  );
}

// ─── Billing Activation: lets the user separate move-in date from billing start date ───
// "New move-in" (default) keeps the legacy behavior — billing starts on move-in date.
// "Existing resident" exposes a separate Billing Start Date for residents being imported
// from outside the system, so no backdated catch-up invoices are generated for service
// that was already billed elsewhere.
function BillingActivationSection({ residentId, residentMoveInDate, moveInDate, draft, onDraftChange }) {
  const activationMode = draft?.activation_mode || "new_move_in";
  const today = todayPT();
  const billingStartDate = activationMode === "existing_resident_import"
    ? (draft?.billing_start_date || today)
    : moveInDate;

  // Days between move-in and today (PT-anchored). Used for the safety-net warning.
  const daysSinceMoveIn = (() => {
    try {
      return Math.max(0, differenceInDays(parseISO(today), parseISO(moveInDate)));
    } catch {
      return 0;
    }
  })();
  const showOldMoveInWarning = activationMode === "new_move_in" && daysSinceMoveIn > 30;

  const handleModeChange = (mode) => {
    if (mode === "existing_resident_import") {
      onDraftChange({
        activation_mode: "existing_resident_import",
        billing_start_date: draft?.billing_start_date || today,
      });
    } else {
      onDraftChange({ activation_mode: "new_move_in" });
    }
  };

  return (
    <div className="border border-blue-200 bg-blue-50 rounded-lg p-3 space-y-3">
      <p className="text-xs font-semibold text-blue-700 uppercase tracking-wide">Billing Activation</p>

      {showOldMoveInWarning && (
        <div className="bg-yellow-50 border border-yellow-300 rounded p-2 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-yellow-700 flex-shrink-0 mt-0.5" />
          <p className="text-xs text-yellow-900">
            This move-in date is {daysSinceMoveIn} day{daysSinceMoveIn === 1 ? "" : "s"} ago. If this is an existing resident being imported, switching to "Existing resident" will prevent backdated invoice generation. Are you sure this is a new move-in?
          </p>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Is this a new move-in or an existing resident being added to the system?
      </p>

      <div className="space-y-2">
        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name="activation_mode"
            value="new_move_in"
            checked={activationMode === "new_move_in"}
            onChange={() => handleModeChange("new_move_in")}
            className="mt-1"
          />
          <div className="text-sm">
            <span className="font-semibold">New move-in</span>
            <span className="text-muted-foreground"> — start billing from move-in date</span>
          </div>
        </label>
        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name="activation_mode"
            value="existing_resident_import"
            checked={activationMode === "existing_resident_import"}
            onChange={() => handleModeChange("existing_resident_import")}
            className="mt-1"
          />
          <div className="text-sm">
            <span className="font-semibold">Existing resident</span>
            <span className="text-muted-foreground"> — start billing from a different date</span>
          </div>
        </label>
      </div>

      <div className="grid grid-cols-2 gap-3 pt-1 border-t border-blue-200">
        <MoveInDateCorrection
          residentId={residentId}
          moveInDate={moveInDate}
          residentMoveInDate={residentMoveInDate}
          onCorrected={(oldDate, newDate) => {
            const updates = draftDatesAfterMoveInCorrection(draft, oldDate, newDate);
            if (Object.keys(updates).length) onDraftChange(updates);
          }}
        />
        <div>
          <Label className="text-xs">Billing Start Date</Label>
          {activationMode === "existing_resident_import" ? (
            <ValidatedDateInput
              value={draft?.billing_start_date || today}
              onChange={(e) => onDraftChange({ billing_start_date: e.target.value })}
              className="mt-1 h-9 bg-white"
            />
          ) : (
            <div className="mt-1 p-2 bg-muted rounded text-sm font-mono">
              {safeFormat(billingStartDate)}
            </div>
          )}
          <p className="text-xs text-muted-foreground mt-0.5">
            {activationMode === "existing_resident_import"
              ? `No invoices will be generated for service prior to ${safeFormat(billingStartDate, "MMM d, yyyy", "this date")}. Historical billing is assumed to have been handled outside this system.`
              : "Automatically set to move-in date."}
          </p>
        </div>
      </div>
    </div>
  );
}

// ─── Step 2: Billing Setup ────────────────────────────────────────────────────
// ─── Optional Secondary ("Resident's Portion") Profile Section ────────────────
// Shown for ANY insurance-type primary (Kaiser/Sutter/ILS/CalAIM/MC/etc. —
// everything except a standalone Private Pay or Charity primary). Fully
// OPTIONAL: defaults to "none" so NO secondary profile is created unless the
// operator actively picks Charity or Private Pay. Same controls the MC
// Long-Term flow used previously, now generalized into one reusable block.
// Creation + the full primary-grade flag treatment (billing_setup_complete,
// go_live_date clear, catch-up trigger) live in ActivationWizard.handleActivate.
function SecondaryProfileSection({ draft, onDraftChange }) {
  const secondaryType = draft?.resident_portion_payer_type || "none";
  return (
    <div className="pt-3 border-t space-y-3">
      <Label>
        Secondary Profile (Resident's Portion){" "}
        <span className="text-xs text-muted-foreground font-normal">(optional)</span>
      </Label>
      <p className="text-xs text-muted-foreground">
        For split-payer arrangements where the insurance primary is paired with a
        resident's-portion profile. Leave on “None” to skip — no secondary profile
        will be created.
      </p>
      <RadioGroup
        value={secondaryType}
        onValueChange={(v) => onDraftChange({ resident_portion_payer_type: v })}
        className="space-y-2"
      >
        <div className="flex items-start gap-2">
          <RadioGroupItem value="none" id="rp-none" className="mt-1" />
          <Label htmlFor="rp-none" className="cursor-pointer font-normal">
            <span className="font-semibold">None</span> — no secondary profile (default)
          </Label>
        </div>
        <div className="flex items-start gap-2">
          <RadioGroupItem value="charity" id="rp-charity" className="mt-1" />
          <Label htmlFor="rp-charity" className="cursor-pointer font-normal">
            <span className="font-semibold">Charity / Subsidy</span> ($0/mo)
            <span className="block text-xs text-muted-foreground font-normal">Use when income is not yet established. Convert to Private Pay later via the resident's billing tab.</span>
          </Label>
        </div>
        <div className="flex items-start gap-2">
          <RadioGroupItem value="private_pay" id="rp-private" className="mt-1" />
          <Label htmlFor="rp-private" className="cursor-pointer font-normal">
            <span className="font-semibold">Private Pay (Resident's Portion)</span>
            <span className="block text-xs text-muted-foreground font-normal">Use when resident's monthly contribution is already documented at move-in.</span>
          </Label>
        </div>
      </RadioGroup>
      {secondaryType === "charity" && (
        <div className="bg-blue-50 border border-blue-200 rounded p-2.5 text-xs text-blue-900">
          Charity profile will be created at $0/mo. Convert to Private Pay later via the resident's billing tab once income is established (typically 30–120 days post-move-in).
        </div>
      )}
      {secondaryType === "private_pay" && (
        <div className="space-y-3">
          <div>
            <Label>Resident's Portion Amount (Monthly) *</Label>
            <Input type="number" min="0" step="0.01" value={draft?.resident_portion_amount || ""} onChange={e => onDraftChange({ resident_portion_amount: parseFloat(e.target.value) || 0 })} onWheel={e => e.target.blur()} className="mt-1" placeholder="e.g. 1030" />
            <p className="text-xs text-muted-foreground mt-1">Amount resident pays — will create a Private Pay (Resident's Portion) profile automatically on activation.</p>
          </div>
          <div>
            <Label>Resident's Portion Billing Start Date *</Label>
            <ValidatedDateInput
              // Always visible (both new_move_in and existing_resident_import):
              // the resident's portion frequently starts on a DIFFERENT date
              // than the program-funded primary (e.g. Kaiser starts 06/19 but
              // the resident's portion has its own start). Bind directly to the
              // secondary draft key — no fallback merge with the primary date or
              // today. A `||`-chain in the value prop turns this into a partially
              // controlled input: when the native date input briefly emits "" mid
              // edit, value snaps back to the primary and destroys the in-progress
              // edit. Initial seeding from the primary/move-in is done one-shot in
              // the useEffect in Step2BillingSetup.
              value={draft?.resident_portion_billing_start_date ?? ""}
              onChange={e => onDraftChange({ resident_portion_billing_start_date: e.target.value })}
              className="mt-1 h-9 bg-white"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Defaults to the primary billing start date. Edit if the resident's-portion profile should start billing on a different date than the primary. No invoices will be generated for the resident's portion prior to this date.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Payer authorization window ───────────────────────────────────────────────
// One field group for EVERY payer. Which fields appear, which are required, and
// what they are called come from authorizationPolicy(alias) — the same policy
// the resident-detail billing editor renders, so the wizard and the editor can
// never disagree about what a payer needs:
//
//   • Private Pay / Charity   → nothing shown (no authorization concept)
//   • MasterCare Long-Term    → SBA start date only. An SBA has no expiration
//                               and is never renewed.
//   • MC Recuperative, ILS,
//     ASC, CalAIM, Alta,
//     Kaiser, Sutter          → start + end, BOTH REQUIRED before Step 2 passes
//
// No date here is ever auto-derived from a renewal period: authorization terms
// vary by payer and by resident and are copied off the authorization letter.
function AuthorizationFields({ alias, draft, onDraftChange, showErrors }) {
  const policy = authorizationPolicy(alias);
  if (!alias || (!policy.showStart && !policy.showEnd)) return null;
  const errors = validateAuthorizationDates(draft || {}, policy);

  return (
    <div className="border border-blue-200 bg-blue-50 rounded-lg p-3 space-y-3">
      <p className="text-xs font-semibold text-blue-800 uppercase tracking-wide">Payer Authorization</p>
      {policy.showReference && (
        <div>
          <Label>
            {policy.referenceLabel}{" "}
            <span className="text-xs text-muted-foreground font-normal">(optional)</span>
          </Label>
          <Input
            className="mt-1"
            value={draft?.loa_reference_number || ""}
            onChange={e => onDraftChange({ loa_reference_number: e.target.value })}
            placeholder="e.g. LOA-2025-12345"
          />
        </div>
      )}
      <div className={policy.showEnd ? "grid grid-cols-2 gap-3" : ""}>
        {policy.showStart && (
          <div>
            <Label>
              {policy.startLabel}
              {policy.startRequired && <span className="text-destructive"> *</span>}
            </Label>
            <ValidatedDateInput
              value={draft?.authorization_start_date || ""}
              onChange={e => onDraftChange({ authorization_start_date: e.target.value })}
              className="mt-1"
            />
            {showErrors && errors.authorization_start_date && (
              <p className="text-xs text-destructive mt-0.5">{errors.authorization_start_date}</p>
            )}
          </div>
        )}
        {policy.showEnd && (
          <div>
            <Label>
              {policy.endLabel}
              {policy.endRequired && <span className="text-destructive"> *</span>}
            </Label>
            <ValidatedDateInput
              value={draft?.authorization_exp_date || ""}
              onChange={e => onDraftChange({ authorization_exp_date: e.target.value })}
              className="mt-1"
            />
            {showErrors && errors.authorization_exp_date && (
              <p className="text-xs text-destructive mt-0.5">{errors.authorization_exp_date}</p>
            )}
          </div>
        )}
      </div>
      {policy.note && <p className="text-xs text-blue-700">{policy.note}</p>}
    </div>
  );
}

export function Step2BillingSetup({ residentId, effectiveResidentId, moveInDate, inPersonAssessment, draft, onDraftChange, payerAliases, resident, showErrors, lead }) {
  const [selectedPayer, setSelectedPayer] = useState(draft?.payer_alias_id || "");
  const selectedAlias = payerAliases.find(a => a.id === selectedPayer);
  const [showRateWarning, setShowRateWarning] = useState(false);

  const hasAutoSelected = useRef(false);
  // Tracks whether we've already seeded the secondary "Resident's Portion
  // Billing Start Date" with the primary default. Once seeded (or once the
  // user has touched the field), we never re-derive — re-deriving from the
  // primary on every render is what caused the partial-edit revert bug
  // (intermediate empty values from the native date input fell back to the
  // primary date in the value prop, snapping the field back).
  const hasSeededSecondaryStart = useRef(false);

  useEffect(() => {
    // Guard: run auto-select logic exactly once per component instance.
    // Prevents stale closure re-fire on back/forward navigation remounts.
    if (hasAutoSelected.current) return;
    hasAutoSelected.current = true;

    // Only auto-select payer from assessment if no payer has been chosen yet.
    // Use canonical-equality lookup, NOT alias.alias substring includes() —
    // the latter ambiguously matches "private" against either Private Pay
    // (Full) or Private Pay (Resident's Portion) and silently picks whichever
    // is first in the array.
    // The lead card's payer wins over the assessment's text (effect below); skip the text when the lead names one.
    if (inPersonAssessment?.payer_type_confirmed && !draft?.payer_alias_id && !lead?.payer_alias_id) {
      const alias = findAliasByPayerText(inPersonAssessment.payer_type_confirmed, payerAliases);
      if (alias) { setSelectedPayer(alias.id); onDraftChange({ payer_alias_id: alias.id }); }
    }
    // Pre-fill CIN from resident record first, then pre-assessment as fallback.
    // Only fires if CIN is not already saved in draft.
    if (!draft?.cin_number) {
      const cin = resident?.medi_cal_cin || inPersonAssessment?.cin_number || "";
      if (cin) onDraftChange({ cin_number: cin });
    }
  }, []);

  // Fill the payers the agent already picked on the lead card (owner ask 2026-12-28). Waits until the lead and the payer
  // list are loaded, runs once, and never overwrites a payer already in the draft. The person only checks them.
  const hasLeadPrefilled = useRef(false);
  useEffect(() => {
    if (hasLeadPrefilled.current || !lead || !payerAliases?.length) return;
    hasLeadPrefilled.current = true;
    const fromLead = leadActivationPrefill(lead, payerAliases);
    // One draft write only: the wizard's onDraftChange spreads the current draft, so two calls in a row lose the first.
    const extra = fromLead.resident_portion_payer_type && !draft?.resident_portion_payer_type
      ? { resident_portion_payer_type: fromLead.resident_portion_payer_type } : null;
    if (fromLead.payer_alias_id && !draft?.payer_alias_id) handlePagerChange(fromLead.payer_alias_id, extra);
    else if (extra) onDraftChange(extra);
  }, [lead?.id, payerAliases?.length]);
  const payerFromLead = !!lead?.payer_alias_id && draft?.payer_alias_id === lead.payer_alias_id;

  // Seed the secondary "Resident's Portion Billing Start Date" with a sensible
  // default the first time a Private Pay secondary is selected, and only if the
  // operator hasn't touched it yet (undefined). The box is now ALWAYS visible
  // (both new_move_in and existing_resident_import), so seed in BOTH modes:
  //   - existing_resident_import → primary's billing_start_date
  //   - new_move_in → moveInDate (billing_start_date is unset in this mode)
  // falling back to today only if neither is available. After that one seed, the
  // value is bound directly to its own draft key with no fallback merge — so a
  // brief empty value from the native date input mid-edit doesn't snap back.
  useEffect(() => {
    if (hasSeededSecondaryStart.current) return;
    const secondaryType = draft?.resident_portion_payer_type || "none";
    if (secondaryType !== "private_pay") return;
    if (draft?.resident_portion_billing_start_date !== undefined) return;
    const seed = draft?.billing_start_date || moveInDate || todayPT();
    if (!seed) return;
    hasSeededSecondaryStart.current = true;
    onDraftChange({ resident_portion_billing_start_date: seed });
  }, [draft?.resident_portion_payer_type, draft?.activation_mode, draft?.billing_start_date, draft?.resident_portion_billing_start_date]);

  const handlePagerChange = (aliasId, extraUpdates = null) => {
    setSelectedPayer(aliasId);
    const alias = payerAliases.find(a => a.id === aliasId);
    if (!alias) return;

    // Guard: if the selected payer is already the one saved in draft, do NOT
    // null out rate_amount or overwrite any rate/type/terms fields.
    // This prevents back/forward navigation or spurious re-renders from
    // destroying a rate the user has already entered.
    if (aliasId === draft?.payer_alias_id) return;

    const updates = {
      ...(extraUpdates || {}),
      payer_alias_id: aliasId,
      // Only clear stale rate/type/terms when genuinely switching to a different payer.
      rate_amount: null,
      rate_type: null,
      pay_terms: null,
      payment_terms_days: alias.payment_terms_days || 30,
      billing_type: CANONICAL_TO_BILLING_TYPE[alias.canonical] ?? alias.billing_type,
      // The alias's OWN authorization flag — NOT requires_secondary_profile.
      // Those are unrelated: MasterCare Long-Term needs a resident's-portion
      // profile but is authorized by a non-expiring SBA, and conflating the
      // two put every MC Long-Term profile behind an expiry countdown it
      // does not have.
      authorization_required: alias.authorization_required || false,
      proration_allowed: alias.proration_allowed,
    };
    if (alias.rate_type) updates.rate_type = alias.rate_type === "flat_period" ? "monthly" : alias.rate_type;
    if (alias.default_rate !== null && alias.default_rate !== undefined) updates.rate_amount = alias.default_rate;
    if (isAVoiceForSeniors(alias)) updates.rate_type = "daily";
    if (isMCRecup(alias)) {
      updates.rate_type = "daily";
      updates.pay_terms = "net_45";
      // FOLLOW-UP: 202.70 hardcoded fallback flagged for follow-up — should
      // come from alias.default_rate. Out of scope for this PR.
      if (alias.default_rate === null || alias.default_rate === undefined) updates.rate_amount = 202.70;
    }
    onDraftChange(updates);
  };

  // Canonical-equality dispatch. Each PayerAlias canonical from
  // verifyPayerAliasConfig/entry.ts gets exactly one branch. Adding a new
  // alias without a branch triggers the fail-fast warning at the bottom.
  const renderPayerFields = () => {
    if (!selectedAlias) return null;

    if (isMCRecup(selectedAlias)) {
      const displayRate = draft?.rate_amount ?? selectedAlias?.default_rate ?? 202.70;
      const isLocked = selectedAlias?.rate_locked === true;
      return (
        <div className="space-y-4">
          <div>
            <Label>Daily Rate</Label>
            {isLocked ? (
              <><div className="mt-1 p-2 bg-muted rounded text-sm font-mono">${Number(displayRate).toFixed(2)}</div><p className="text-xs text-muted-foreground mt-1">Rate set by payer — contact Admin to update</p></>
            ) : (
              <div className="relative mt-1">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                <Input type="number" min="0" step="0.01" value={draft?.rate_amount ?? displayRate} onChange={e => onDraftChange({ rate_amount: parseFloat(e.target.value) || 0 })} onWheel={e => e.target.blur()} className="pl-6" />
              </div>
            )}
          </div>
          <div>
            <Label>Prior Recup Days Used</Label>
            <Input type="number" min="0" max="90" value={draft?.prior_recup_days || 0} onChange={e => onDraftChange({ prior_recup_days: parseInt(e.target.value) || 0 })} onWheel={e => e.target.blur()} className="mt-1" />
          </div>
          <div>
            <Label>Effective Days Remaining</Label>
            <div className="mt-1 p-2 bg-muted rounded text-sm font-mono">{90 - (draft?.prior_recup_days || 0)} days</div>
          </div>
        </div>
      );
    }

    if (isMCLongTerm(selectedAlias)) {
      // Primary (MasterCare portion) fields only. The optional secondary
      // "Resident's Portion" profile is now rendered once for ALL insurance
      // primaries via <SecondaryProfileSection> in the main return below —
      // no longer embedded here.
      return (
        <div className="space-y-4">
          <div>
            <Label>Monthly Rate (MasterCare Portion) *</Label>
            <Input type="number" min="0" step="0.01" value={draft?.rate_amount || inPersonAssessment?.placement_rate_agreed || ""} onChange={e => onDraftChange({ rate_amount: parseFloat(e.target.value) || 0 })} onWheel={e => e.target.blur()} className="mt-1" />
          </div>
          {/* Authorization dates for EVERY payer — including MasterCare — are
              collected once by <AuthorizationFields> below. MasterCare
              Long-Term is authorized by an SBA, which has no expiration date
              and is never renewed, so the 12-month "Auth Exp Date" that used
              to be auto-derived here has been removed outright. */}
        </div>
      );
    }

    if (isPrivatePay(selectedAlias)) {
      return (
        <div className="space-y-4">
          <div>
            <Label>Monthly Rate *</Label>
            <Input type="number" min="0" step="0.01" value={draft?.rate_amount || inPersonAssessment?.placement_rate_agreed || ""} onChange={e => {
              const val = parseFloat(e.target.value) || 0;
              onDraftChange({ rate_amount: val });
              setShowRateWarning(val > 0 && val < 5000);
            }} onWheel={e => e.target.blur()} className="mt-1" />
            {showRateWarning && (
              <div className="mt-2 p-3 bg-yellow-50 border border-yellow-300 rounded space-y-3">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-yellow-700 flex-shrink-0" />
                  <p className="text-sm font-semibold text-yellow-900">Below standard rate — Authorization required</p>
                </div>
                <div>
                  <Label className="text-xs text-yellow-800">Reason Code *</Label>
                  <Select value={draft?.rate_exception_reason || ""} onValueChange={v => onDraftChange({ rate_exception_reason: v })}>
                    <SelectTrigger className="mt-1 h-8 text-xs bg-white"><SelectValue placeholder="Select reason..." /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="negotiated">Negotiated Exception</SelectItem>
                      <SelectItem value="family">Family Discount</SelectItem>
                      <SelectItem value="cm">Case Manager Agreement</SelectItem>
                      <SelectItem value="trial">Trial Rate</SelectItem>
                      <SelectItem value="other">Other</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs text-yellow-800">Authorized By * <span className="font-normal">(name of manager/director who approved)</span></Label>
                  <Input
                    placeholder="Name of the manager or director who approved"
                    value={draft?.rate_exception_authorized_by || ""}
                    onChange={e => onDraftChange({ rate_exception_authorized_by: e.target.value })}
                    className="mt-1 h-8 text-xs bg-white"
                  />
                </div>
                <div>
                  <Label className="text-xs text-yellow-800">Notes <span className="font-normal">(optional — context for why rate was reduced)</span></Label>
                  <Textarea
                    placeholder="e.g. Case manager requested reduced rate due to limited funds. Approved verbally by the director on 4/28."
                    value={draft?.rate_exception_notes || ""}
                    onChange={e => onDraftChange({ rate_exception_notes: e.target.value })}
                    className="mt-1 text-xs bg-white min-h-[60px]"
                  />
                </div>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Checkbox checked={draft?.late_fee_ack !== false} onCheckedChange={checked => onDraftChange({ late_fee_ack: checked })} id="late-ack" />
            <Label htmlFor="late-ack" className="text-sm cursor-pointer">Late fees enabled — uncheck to disable</Label>
          </div>
        </div>
      );
    }

    if (isKaiser(selectedAlias) || isSutter(selectedAlias) || isAlta(selectedAlias)) {
      return (
        <div className="space-y-4">
          <div>
            <Label>Rate *</Label>
            <Input type="number" min="0" step="0.01" value={draft?.rate_amount || inPersonAssessment?.placement_rate_agreed || ""} onChange={e => onDraftChange({ rate_amount: parseFloat(e.target.value) || 0 })} onWheel={e => e.target.blur()} className="mt-1" />
          </div>
          <div>
            <Label>Portal Notes</Label>
            <Textarea placeholder="e.g. Kaiser login: xxx@yyy.com" value={draft?.portal_notes || ""} onChange={e => onDraftChange({ portal_notes: e.target.value })} className="mt-1 min-h-[72px]" />
            <p className="text-xs text-muted-foreground mt-1">Login credentials and portal-specific notes — visible to accounting when processing invoices.</p>
          </div>
        </div>
      );
    }

    if (isASC(selectedAlias) || isILS(selectedAlias)) {
      const showPortalNotes = selectedAlias?.requires_manual_portal_upload === true;
      return (
        <div className="space-y-4">
          <div>
            <Label>Monthly Rate *</Label>
            <Input type="number" min="0" step="0.01" value={draft?.rate_amount || inPersonAssessment?.placement_rate_agreed || ""} onChange={e => onDraftChange({ rate_amount: parseFloat(e.target.value) || 0 })} onWheel={e => e.target.blur()} className="mt-1" />
          </div>
          {showPortalNotes && (
            <div>
              <Label>Portal Notes</Label>
              <Textarea placeholder="e.g. portal login, contract notes" value={draft?.portal_notes || ""} onChange={e => onDraftChange({ portal_notes: e.target.value })} className="mt-1 min-h-[72px]" />
              <p className="text-xs text-muted-foreground mt-1">Login credentials and portal-specific notes — visible to accounting when processing invoices.</p>
            </div>
          )}
        </div>
      );
    }

    if (isCalAIM(selectedAlias)) {
      const SOC_TOOLTIP = "Share of Cost — the monthly amount Medi-Cal requires the resident to contribute toward care before Medi-Cal coverage begins. Leave blank if the resident has no SOC determination.";
      return (
        <div className="space-y-4">
          <div>
            <Label>Daily Rate *</Label>
            <Input type="number" min="0" step="0.01" value={draft?.rate_amount || inPersonAssessment?.placement_rate_agreed || ""} onChange={e => onDraftChange({ rate_amount: parseFloat(e.target.value) || 0 })} onWheel={e => e.target.blur()} className="mt-1" />
            <p className="text-xs text-muted-foreground mt-1">Billed by actual days of occupancy (prorate by days).</p>
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <Label htmlFor="soc-amount">SOC Amount <span className="text-xs text-muted-foreground font-normal">(if applicable)</span></Label>
              <TooltipProvider delayDuration={150}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type="button" tabIndex={-1} className="text-muted-foreground hover:text-foreground" aria-label="What is SOC?">
                      <Info className="w-3.5 h-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">{SOC_TOOLTIP}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
            <Input id="soc-amount" type="number" min="0" step="0.01" value={draft?.soc_amount || ""} onChange={e => onDraftChange({ soc_amount: parseFloat(e.target.value) || null })} className="mt-1" />
            <p className="text-xs text-muted-foreground mt-1">{SOC_TOOLTIP}</p>
          </div>
          {selectedAlias?.requires_manual_portal_upload === true && (
            <div>
              <Label>Portal Notes</Label>
              <Textarea placeholder="e.g. portal login, member ID notes" value={draft?.portal_notes || ""} onChange={e => onDraftChange({ portal_notes: e.target.value })} className="mt-1 min-h-[72px]" />
              <p className="text-xs text-muted-foreground mt-1">Login credentials and portal-specific notes — visible to accounting when processing invoices.</p>
            </div>
          )}
        </div>
      );
    }

    if (isAVoiceForSeniors(selectedAlias)) {
      return (
        <div>
          <Label>Daily Rate *</Label>
          <Input type="number" min="0" step="0.01" value={draft?.rate_amount || ""} onChange={e => onDraftChange({ rate_amount: parseFloat(e.target.value) || 0 })} onWheel={e => e.target.blur()} className="mt-1" />
          <p className="text-xs text-muted-foreground mt-1">The amount this payer pays per day. Full days in the hospital are not billed. The resident&apos;s own share goes on a separate Private Pay (Resident&apos;s Portion) profile.</p>
        </div>
      );
    }

    if (isCharity(selectedAlias)) {
      const displayRate = selectedAlias?.default_rate ?? 0;
      return (
        <div className="space-y-4">
          <div>
            <Label>Monthly Rate</Label>
            <div className="mt-1 p-2 bg-muted rounded text-sm font-mono">${Number(displayRate).toFixed(2)}</div>
            <p className="text-xs text-muted-foreground mt-1">
              Charity rate is fixed at $0/mo. Convert to a paid payer (Private Pay, etc.) once income is established via the resident's billing tab.
            </p>
          </div>
          <div>
            <Label>Notes <span className="text-xs text-muted-foreground font-normal">(optional — e.g. funding source, expected income date)</span></Label>
            <Textarea value={draft?.portal_notes || ""} onChange={e => onDraftChange({ portal_notes: e.target.value })} className="mt-1 min-h-[60px]" />
          </div>
        </div>
      );
    }

    // Defensive fail-fast: a future PayerAlias canonical without a branch
    // here will surface as a console warning rather than silently rendering
    // an empty form. This is the trap that the original includes()-based
    // dispatch let ILS/ASC/CalAIM/Charity fall into.
    console.warn("[Step2BillingSetup] No render branch for canonical:", selectedAlias?.canonical);
    return null;
  };

  return (
    <div className="space-y-6">
      <div>
        <Label>Select Payer *</Label>
        {payerFromLead && (
          <p className="mt-1 text-xs text-blue-700">Filled in from the lead card. Check it is right.</p>
        )}
        {lead?.is_transition && (
          <p className="mt-1 text-xs text-muted-foreground">Transition on the lead card: {lead.transition_from || "?"} → {lead.transition_to || "?"}</p>
        )}
        <Select value={selectedPayer} onValueChange={(v) => handlePagerChange(v)}>
          <SelectTrigger className="mt-1"><SelectValue placeholder="Select payer..." /></SelectTrigger>
          <SelectContent>
            {payerAliases.map(a => (<SelectItem key={a.id} value={a.id}>{a.alias}</SelectItem>))}
          </SelectContent>
        </Select>
      </div>

      {selectedPayer && (
        <>
          <div>
            <Label>Payment Terms (days)</Label>
            <div className="mt-1 p-2 bg-muted rounded text-sm font-mono">{selectedAlias?.payment_terms_days || 30} days</div>
          </div>

          {/* ─── Billing Activation: separate move-in date from billing start date ─── */}
          <BillingActivationSection
            residentId={effectiveResidentId || resident?.id}
            residentMoveInDate={resident ? (resident.move_in_date ? String(resident.move_in_date).slice(0, 10) : null) : undefined}
            moveInDate={moveInDate}
            draft={draft}
            onDraftChange={onDraftChange}
          />
          <div>
            <Label>Medi-Cal / CIN # {draft?.activation_mode === 'existing_resident_import' ? <span className="text-xs text-muted-foreground font-normal">(optional — saved to resident record)</span> : <span className="text-xs text-muted-foreground font-normal">(saved to resident record)</span>}</Label>
            <Input placeholder="e.g. 12345678A" value={draft?.cin_number || ""} onChange={e => onDraftChange({ cin_number: e.target.value })} className="mt-1 font-mono" />
          </div>
          <AuthorizationFields alias={selectedAlias} draft={draft} onDraftChange={onDraftChange} showErrors={showErrors} />
          {renderPayerFields()}
          {/* Optional secondary ("Resident's Portion") profile — shown for any
              insurance-type primary (everything except a standalone Private Pay
              or Charity primary). Defaults to "none"; skipping creates nothing. */}
          {selectedAlias && !isPrivatePay(selectedAlias) && !isCharity(selectedAlias) && (
            <SecondaryProfileSection draft={draft} onDraftChange={onDraftChange} />
          )}
        </>
      )}
    </div>
  );
}

// ─── Step 3: Billing Contact ──────────────────────────────────────────────────
export function Step3BillingContact({ draft, onDraftChange, inPersonAssessment, selectedAlias }) {
  const [rpType, setRpType] = useState(draft?.rp_type || "same");
  const [sameAsRP, setSameAsRP] = useState(draft?.billing_same_as_rp || false);
  const isMCPayer = isMasterCare(selectedAlias);

  const handleSameAsRPToggle = (checked) => {
    setSameAsRP(checked);
    onDraftChange({ billing_same_as_rp: checked });
    if (checked && rpType === "person") {
      onDraftChange({ billing_same_as_rp: checked, contact_name: draft?.rp_name || "", contact_phone: draft?.rp_phone || "" });
    }
  };

  const handleRPChange = (field, value) => {
    const update = { [field]: value };
    if (sameAsRP) {
      if (field === "rp_name") update.contact_name = value;
      if (field === "rp_phone") update.contact_phone = value;
    }
    onDraftChange(update);
  };

  return (
    <div className="space-y-6">
      <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg">
        <p className="text-sm font-semibold text-blue-900 mb-3">Responsible Party (RP)</p>
        <p className="text-xs text-blue-700 mb-4">The family member, POA, or guardian responsible for this resident. Saved directly to the resident record.</p>
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <input type="radio" id="rp-self" value="self" checked={rpType === "self"} onChange={() => { setRpType("self"); onDraftChange({ rp_type: "self" }); }} className="cursor-pointer" />
            <Label htmlFor="rp-self" className="text-sm cursor-pointer">Self (resident is their own RP)</Label>
          </div>
          <div className="flex items-center gap-3">
            <input type="radio" id="rp-person" value="person" checked={rpType === "person"} onChange={() => { setRpType("person"); onDraftChange({ rp_type: "person" }); }} className="cursor-pointer" />
            <Label htmlFor="rp-person" className="text-sm cursor-pointer">Another Person (family, POA, guardian)</Label>
          </div>
          {rpType === "person" && (
            <div className="ml-6 space-y-3 pt-2">
              <div><Label>RP Name *</Label><Input placeholder="Full name" value={draft?.rp_name || ""} onChange={e => handleRPChange("rp_name", e.target.value)} className="mt-1" /></div>
              <div><Label>RP Phone</Label><Input type="tel" placeholder="(916) 555-1234" value={draft?.rp_phone || ""} onChange={e => handleRPChange("rp_phone", e.target.value)} className="mt-1" /></div>
              <div><Label>RP Email</Label><Input type="email" placeholder="rp@example.com" value={draft?.rp_email || ""} onChange={e => onDraftChange({ rp_email: e.target.value })} className="mt-1" /></div>
            </div>
          )}
        </div>
      </div>
      {isMCPayer && (<div className="p-3 bg-muted rounded text-xs text-muted-foreground"><strong>MasterCare payer selected.</strong> Billing is routed through the payer alias — a separate billing contact is not required.</div>)}
      {rpType === "person" && (
        <div className="flex items-center gap-2">
          <Checkbox id="billing-same-as-rp" checked={sameAsRP} onCheckedChange={handleSameAsRPToggle} />
          <Label htmlFor="billing-same-as-rp" className="text-sm cursor-pointer">Billing contact is the same as Responsible Party</Label>
        </div>
      )}
      <div>
        <Label>{isMCPayer ? "Billing Contact (optional — private pay portion only)" : "Billing Contact Name"}</Label>
        <Input placeholder="Enter billing contact name" value={draft?.contact_name || ""} onChange={e => onDraftChange({ contact_name: e.target.value })} className="mt-1" disabled={sameAsRP} />
      </div>
      <div>
        <Label>Billing Contact Phone {isMCPayer ? "(optional)" : ""}</Label>
        <Input type="tel" placeholder="(916) 555-1234" value={draft?.contact_phone || ""} onChange={e => onDraftChange({ contact_phone: e.target.value })} className="mt-1" disabled={sameAsRP} />
      </div>
    </div>
  );
}

// ─── Step 5A: MC Notification ─────────────────────────────────────────────────
export function Step5AMCNotification({ draft, onDraftChange, facility, resident, moveInDate, careHome, setCurrentStep, currentStep, selectedAlias }) {
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const { toast } = useToast();

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const up = await uploadFileToSupabase(file, 'uploadDischargepaperwork', {});
      if (!up.success || !up.file_url) throw new Error(up.error || "Upload succeeded but no URL returned");
      onDraftChange({ discharge_paperwork_url: up.file_url, discharge_paperwork_filename: file.name, discharge_paperwork_uploaded_at: new Date().toISOString() });
      toast({ title: "✓ Discharge paperwork uploaded successfully" });
    } catch (err) {
      setUploadError(err.message || "Upload failed. Please try again.");
      toast({ title: "Upload Failed", description: err.message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  const buildEmailBody = () => {
    const facilityPhone = facility?.phone ?? facility?.facility_phone ?? "N/A";
    const facilityLicense = facility?.care_home_license_number ?? facility?.license_number ?? "N/A";
    const residentName = resident ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim() : "Resident";
    const facilityName = facility?.name?.replace(/\s*#\d+/, "") || "N/A";
    return `New Resident Move-In Notification\n\nResident Name: ${residentName}\nMedi-Cal / CIN Number: ${draft?.cin_number || "N/A"}\nDate of Birth: ${safeFormat(resident?.date_of_birth, "MMM d, yyyy", "N/A")}\nMove-In Date: ${safeFormat(moveInDate, "MMM d, yyyy", "N/A")}\nFacility: ${facilityName}\nAddress: ${facility?.address || "N/A"}\nPhone: ${facilityPhone}\nLicense Number: ${facilityLicense}\n\nRecuperative Program Resident: Please begin authorization for recuperative care program\n\nDischarge paperwork is attached to this email.\n\nPlease send all communications for this resident to: Billing@sacseniorcarecrm.com. Thank you`;
  };

  const getEmailSubject = () => {
    const residentName = resident ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim() : "New Resident";
    return `New resident accepted — ${residentName}`;
  };

  const handleSend = async () => {
    if (!draft?.discharge_paperwork_url) return;
    setSending(true);
    try {
      const resolvedPhone = facility?.phone ?? facility?.facility_phone;
      const resolvedLicense = facility?.care_home_license_number ?? facility?.license_number;
      if (!resolvedPhone || !resolvedLicense) {
        alert("Phone and license number required — update facility record in Facility Directory before sending");
        setSending(false);
        return;
      }
      const notificationEmail = selectedAlias?.move_in_notification_email || "notification@mastercareplan.com";
      const response = await base44.functions.invoke('sendMCNotificationEmail', {
        to: notificationEmail,
        bcc: "Billing@sacseniorcarecrm.com",
        subject: getEmailSubject(),
        text: buildEmailBody(),
        // The send-mc-notification edge function DOWNLOADS this link itself (no login), so once the discharge-paperwork bucket
        // is private it needs a freshly signed link. While the bucket is public this is the stored link unchanged; if signing
        // fails it is the stored link too (resolveStorageUrl's fallback).
        attachment_url: await resolveStorageUrl(draft.discharge_paperwork_url),
        attachment_filename: draft.discharge_paperwork_filename,
        resident_id: resident?.id,
      });
      if (!response.data?.success) throw new Error(response.data?.error || "Unknown error sending email");
      onDraftChange({ mc_notification_sent: true, mc_notification_sent_at: new Date().toISOString() });

      // Persistent record of the send for the P3.1 Recup Agreement
      // tracking cron (runBillingAlertSweep B.6). Non-blocking — the email
      // send is the canonical action; a failure here only loses the
      // resident's days-overdue ladder, which the wizard's handleActivate
      // backstop will recover from the draft state.
      if (resident?.id) {
        try {
          await base44.entities.Resident.update(resident.id, {
            discharge_paperwork_sent_at: new Date().toISOString(),
          });
        } catch (timestampErr) {
          console.warn('[ActivationSteps] Failed to write discharge_paperwork_sent_at (non-blocking):', timestampErr);
        }
      }

      setShowSuccess(true);
      setTimeout(() => setCurrentStep(5), 2000);
    } catch (err) {
      alert("Failed to send email: " + err.message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-6">
      {draft?.mc_notification_sent && (
        <div className="flex items-start gap-3 p-4 bg-green-50 border border-green-300 rounded-lg">
          <CheckCircle2 className="w-5 h-5 text-green-600 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-semibold text-green-900">Email Already Sent</p>
            <p className="text-xs text-green-700 mt-1">The MasterCare move-in notification was sent on {safeFormat(draft.mc_notification_sent_at, "MMM d, yyyy 'at' h:mm a", "this date")}. To proceed, click "Next" below.</p>
          </div>
        </div>
      )}
      {!draft?.mc_notification_sent && (
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
          <p className="text-sm text-blue-800"><strong>MasterCare Move-In Notification</strong></p>
          <p className="text-xs text-blue-700 mt-2">Upload discharge paperwork, then send notification email to MasterCare.</p>
        </div>
      )}
      {!draft?.mc_notification_sent && (
        <div>
          <Label>Discharge Paperwork *</Label>
          <div className={`mt-1 border-2 border-dashed rounded-lg p-6 text-center ${uploadError ? 'border-destructive bg-destructive/5' : ''}`}>
            {draft?.discharge_paperwork_filename ? (
              <div className="text-sm">
                <p className="font-semibold text-green-700">✓ {draft.discharge_paperwork_filename}</p>
                <p className="text-xs text-muted-foreground mt-1">Ready to send</p>
                <Button size="sm" variant="ghost" className="text-xs text-muted-foreground mt-2" onClick={() => onDraftChange({ discharge_paperwork_url: null, discharge_paperwork_filename: null, discharge_paperwork_uploaded_at: null })}>Replace</Button>
              </div>
            ) : (
              <>
                <Upload className="w-8 h-8 text-muted-foreground mx-auto mb-2" />
                <Label className="text-sm cursor-pointer text-primary">Click to upload discharge paperwork<Input type="file" className="hidden" disabled={uploading} onChange={handleUpload} /></Label>
                {uploading && <p className="text-xs text-muted-foreground mt-2">Uploading...</p>}
              </>
            )}
            {uploadError && <div className="mt-3 text-xs text-destructive font-medium p-2 bg-destructive/10 rounded">{uploadError}</div>}
          </div>
        </div>
      )}
      {!draft?.mc_notification_sent && (
        <div>
          <p className="text-sm font-semibold mb-3">Are you ready to email MasterCare the move-in notification?</p>
          <div className="p-3 bg-blue-50 border border-blue-300 rounded mb-4">
            <p className="text-xs text-blue-700 font-semibold mb-1">Email will be sent to:</p>
            <p className="text-sm font-mono font-semibold text-blue-900">{selectedAlias?.move_in_notification_email || "notification@mastercareplan.com"}</p>
            <p className="text-xs text-blue-700 mt-2">BCC: Billing@sacseniorcarecrm.com</p>
          </div>
          <div className="flex gap-3">
            <Button variant="outline" onClick={() => setShowPreview(true)} disabled={!draft?.discharge_paperwork_url}>Preview Email</Button>
            <Button variant="outline" onClick={() => { onDraftChange({ skip_mc_notification: true, mc_notification_deferred_until: new Date(Date.now() + 86400000).toISOString() }); if (setCurrentStep) setCurrentStep(currentStep + 1); }}>Not Yet — Proceed</Button>
            <Button disabled={!draft?.discharge_paperwork_url || sending} onClick={handleSend} className="bg-primary hover:bg-primary/90">{sending ? "Sending..." : "Yes — Send Now"}</Button>
          </div>
        </div>
      )}
      {showSuccess && (
        <div className="flex items-start gap-3 p-4 bg-green-50 border border-green-300 rounded">
          <CheckCircle2 className="w-5 h-5 text-green-600 mt-0.5 flex-shrink-0" />
          <p className="text-sm text-green-800">Email sent successfully ✅</p>
        </div>
      )}
      <Dialog open={showPreview} onOpenChange={setShowPreview}>
        <DialogContent className="max-w-2xl max-h-96 overflow-y-auto">
          <DialogHeader><DialogTitle>Email Preview</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="border-b pb-3"><p className="text-xs text-muted-foreground">Subject</p><p className="text-sm font-semibold">{getEmailSubject()}</p></div>
            <div><p className="text-xs text-muted-foreground mb-2">Body</p><div className="bg-muted p-4 rounded text-sm whitespace-pre-wrap font-mono text-muted-foreground">{buildEmailBody()}</div></div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Upload Row ───────────────────────────────────────────────────────────────
export function UploadRow({ itemId, label, optional, draft, onDraftChange, residentId }) {
  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Size guard — uploadResidentDocument reads the whole base64 payload into
    // memory and posts it in a single Supabase request. 25 MB ceiling matches
    // WrapPacketSection.
    if (file.size > 25 * 1024 * 1024) {
      alert("File is too large. Maximum file size is 25 MB. Please compress or split the file and try again.");
      e.target.value = "";
      return;
    }

    if (!residentId || !file.name) {
      console.error('[UploadRow] Missing upload data', { residentId, filename: file.name });
      return;
    }
    const up = await uploadFileToSupabase(file, 'uploadResidentDocument', { resident_id: residentId });
    if (!up.success || !up.file_url) {
      alert(`Upload failed: ${up.error || 'no URL returned'}`);
      return;
    }
    onDraftChange({ [`${itemId}_url`]: up.file_url, [`${itemId}_uploaded_at`]: new Date().toISOString(), [`${itemId}_filename`]: file.name });
  };

  const uploaded = draft?.[`${itemId}_uploaded_at`];
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-start justify-between">
          <div className="flex-1">
            <p className="font-semibold text-sm">{label}{optional && <span className="text-muted-foreground font-normal text-xs ml-1">(optional)</span>}</p>
            {uploaded && <p className="text-xs text-green-700 mt-1">✓ Uploaded {safeFormat(uploaded)} — {draft?.[`${itemId}_filename`]}</p>}
          </div>
          <div className="ml-4">
            {!uploaded ? (
              <Label className="cursor-pointer">
                <Button size="sm" variant="outline" asChild><span><Upload className="w-3 h-3 mr-1" />Upload</span></Button>
                <Input type="file" className="hidden" onChange={handleUpload} />
              </Label>
            ) : (
              <Button size="sm" variant="ghost" className="text-xs text-muted-foreground" onClick={() => onDraftChange({ [`${itemId}_url`]: null, [`${itemId}_uploaded_at`]: null, [`${itemId}_filename`]: null })}>Replace</Button>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Additional Documents (wrap packet supplements, MC Recuperative only) ─────
// Multi-row picker for supplementary docs (face sheet, medication list, etc.).
// Each row captures a description + file. On wizard submit they save as
// ResidentDocument with document_type:"wrap_packet_other" — same enum value
// used by the post-activation "Add Other Document" dialog on the Wrap Packet
// card, so submitWrapPacket attaches them alongside the 5 standard docs.
const ADDITIONAL_DOCS_MAX = 10;

function AdditionalDocumentsSection({ draft, onDraftChange, residentId }) {
  const rows = Array.isArray(draft?.additional_documents) ? draft.additional_documents : [];

  const updateRows = (next) => onDraftChange({ additional_documents: next });

  const addRow = () => {
    if (rows.length >= ADDITIONAL_DOCS_MAX) return;
    updateRows([...rows, { document_name: "", file_url: null, filename: null, uploaded_at: null }]);
  };

  const removeRow = (idx) => {
    const next = rows.slice();
    next.splice(idx, 1);
    updateRows(next);
  };

  const setRow = (idx, patch) => {
    const next = rows.slice();
    next[idx] = { ...next[idx], ...patch };
    updateRows(next);
  };

  const handleFile = async (idx, e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // 25 MB guard — uploadResidentDocument reads the whole base64 payload in
    // memory; multi-GB files would OOM the browser tab.
    if (file.size > 25 * 1024 * 1024) {
      alert("File is too large. Maximum file size is 25 MB. Please compress or split the file and try again.");
      e.target.value = "";
      return;
    }

    setRow(idx, { uploading: true });
    try {
      const up = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
      if (!up.success || !up.file_url) throw new Error(up.error || "Upload returned no file URL");
      setRow(idx, {
        file_url: up.file_url,
        filename: file.name,
        uploaded_at: new Date().toISOString(),
        uploading: false,
      });
    } catch (err) {
      console.error("[AdditionalDocs] upload failed:", err);
      setRow(idx, { uploading: false });
      alert(`Upload failed: ${err.message}`);
    } finally {
      e.target.value = "";
    }
  };

  return (
    <div className="space-y-2 border-t pt-4 mt-4">
      <div>
        <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Additional Documents (optional)</p>
        <p className="text-xs text-muted-foreground mt-1">
          Upload any additional documents requested by MasterCare for this resident — for example,
          hospital face sheet, medication list, or any other supplementary documents. These will be
          sent with the Wrap Packet email when submitted.
        </p>
      </div>

      {rows.length === 0 && (
        <p className="text-xs text-muted-foreground italic">No additional documents added.</p>
      )}

      {rows.map((row, idx) => (
        <Card key={idx}>
          <CardContent className="p-3 space-y-2">
            <div className="flex items-start gap-2">
              <div className="flex-1">
                <Label className="text-xs">Document Name / Description *</Label>
                <Input
                  className="mt-1 h-8 text-sm"
                  placeholder="e.g. Hospital Face Sheet, Medication List"
                  value={row.document_name || ""}
                  onChange={e => setRow(idx, { document_name: e.target.value })}
                />
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:text-destructive mt-5"
                onClick={() => removeRow(idx)}
                type="button"
              >
                Remove
              </Button>
            </div>
            <div>
              <Label className="text-xs">File *</Label>
              <Input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                className="mt-1 h-8 text-xs"
                onChange={e => handleFile(idx, e)}
                disabled={row.uploading}
              />
              {row.uploading && <p className="text-xs text-muted-foreground mt-1">Uploading…</p>}
              {row.file_url && row.filename && !row.uploading && (
                <p className="text-xs text-emerald-700 mt-1">✓ {row.filename}</p>
              )}
            </div>
          </CardContent>
        </Card>
      ))}

      <Button
        size="sm"
        variant="outline"
        type="button"
        onClick={addRow}
        disabled={rows.length >= ADDITIONAL_DOCS_MAX}
      >
        + Add Document
      </Button>
      {rows.length >= ADDITIONAL_DOCS_MAX && (
        <p className="text-xs text-muted-foreground">Maximum {ADDITIONAL_DOCS_MAX} additional documents.</p>
      )}
    </div>
  );
}

// ─── PCP Step (activation_mode-aware) ────────────────────────────────────────
// Two flows keyed off draft.activation_mode:
//   new_move_in (default): schedule a future PCP visit OR bypass with category
//   existing_resident_import: record the resident's CURRENT PCP state
//                             (already on Cheema / has existing PCP / on
//                             bypass / unknown). No future-appointment
//                             required for Cheema/existing.
// In both flows, "override" surfaces a categorical reason dropdown + optional
// expiration date so RSC can mark a time-bounded bypass instead of forever.
const PCP_OVERRIDE_CATEGORIES = [
  { value: "hospice",          label: "Hospice" },
  { value: "external_doctor",  label: "External doctor (non-Cheema PCP outside our network)" },
  { value: "family_declined",  label: "Family declined PCP visits" },
  { value: "resident_refused", label: "Resident refused" },
  { value: "other",            label: "Other" },
];

function PCPOverrideFields({ draft, onDraftChange, showErrors }) {
  return (
    <div className="ml-6 space-y-3 p-4 bg-red-50 border border-red-300 rounded-lg">
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
        <p className="text-xs text-red-800 font-semibold">PCP Bypass — No Appointment Scheduled</p>
      </div>
      <p className="text-xs text-red-700">An alert will be raised so RSC can monitor and re-evaluate.</p>
      <div>
        <Label>Bypass Reason Category <span className="text-destructive">*</span></Label>
        <select
          value={draft?.pcp_override_reason_category || ""}
          onChange={e => onDraftChange({ pcp_override_reason_category: e.target.value })}
          className={`mt-1 w-full border rounded-md h-9 px-2 text-sm bg-white ${showErrors && !draft?.pcp_override_reason_category ? "border-destructive" : ""}`}
        >
          <option value="">— Select a category —</option>
          {PCP_OVERRIDE_CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
        {showErrors && !draft?.pcp_override_reason_category && <p className="text-xs text-destructive mt-0.5">Category is required.</p>}
      </div>
      <div>
        <Label>Notes (optional)</Label>
        <Textarea
          placeholder="Additional context for the bypass…"
          value={draft?.pcp_override_reason || ""}
          onChange={e => onDraftChange({ pcp_override_reason: e.target.value })}
          className="mt-1 min-h-[60px]"
        />
      </div>
      <div>
        <Label>Bypass Expires (optional)</Label>
        <ValidatedDateInput
          value={draft?.pcp_override_expires_at || ""}
          onChange={e => onDraftChange({ pcp_override_expires_at: e.target.value })}
          className="mt-1"
        />
        <p className="text-xs text-red-700 mt-1">Leave blank for a permanent bypass. If set, syncSystemHealthAlerts will re-evaluate after this date.</p>
      </div>
    </div>
  );
}

// Exported so the PCP step can be rendered by tests.
export function PCPStep({ draft, onDraftChange, showErrors }) {
  const isExistingImport = draft?.activation_mode === "existing_resident_import";

  // New-move-in option set (4) vs existing-import option set (5).
  const NEW_MOVE_IN_OPTIONS = [
    { value: "cheema",   label: "Cheema PCP — transitioning to Cheema" },
    { value: "existing", label: "Existing PCP — staying with current provider" },
    { value: "override", label: "Bypass — no appointment scheduled (requires category)", emphasis: true },
    { value: PCP_STATUS_MEDICARE, label: PCP_STATUS_LABELS[PCP_STATUS_MEDICARE] },
  ];
  const EXISTING_IMPORT_OPTIONS = [
    { value: "cheema",   label: "Already a Cheema patient" },
    { value: "existing", label: "Has their own existing PCP" },
    { value: "override", label: "On bypass — no PCP needed (requires category)", emphasis: true },
    { value: "unknown",  label: "Unknown — need to investigate later" },
    { value: PCP_STATUS_MEDICARE, label: PCP_STATUS_LABELS[PCP_STATUS_MEDICARE] },
  ];
  const options = isExistingImport ? EXISTING_IMPORT_OPTIONS : NEW_MOVE_IN_OPTIONS;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
          {isExistingImport ? "Primary Care Physician (PCP) — Current Status" : "Primary Care Physician (PCP) Transition"}
        </p>
        <span className="text-xs text-destructive font-semibold">* Required</span>
      </div>
      <p className="text-sm text-foreground">
        {isExistingImport
          ? "What is this resident's current PCP situation?"
          : "Select the resident's primary care arrangement:"}
      </p>
      {showErrors && !draft?.pcp_choice && <p className="text-xs text-destructive font-medium">Please select a PCP option before continuing.</p>}

      <div className="space-y-2">
        {options.map(opt => (
          <div key={opt.value} className="flex items-center gap-3">
            <input
              type="radio"
              id={`pcp_${opt.value}`}
              name="pcp_choice"
              value={opt.value}
              checked={(draft?.pcp_choice || "") === opt.value}
              onChange={() => onDraftChange({ pcp_choice: opt.value })}
              className="cursor-pointer"
            />
            <Label htmlFor={`pcp_${opt.value}`} className={`text-sm cursor-pointer ${opt.emphasis ? "text-amber-700 font-medium" : ""}`}>{opt.label}</Label>
          </div>
        ))}
      </div>

      {/* Cheema branch */}
      {draft?.pcp_choice === "cheema" && (
        <div className="ml-6 space-y-3 p-4 bg-blue-50 border border-blue-200 rounded-lg">
          <p className="text-xs text-blue-800 font-semibold">
            {isExistingImport ? "Cheema patient details" : "First Cheema PCP Appointment"}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>{isExistingImport ? "Last/Next Appointment Date" : "Appointment Date"}</Label>
              <ValidatedDateInput
                value={draft?.cheema_appt_date || ""}
                onChange={e => onDraftChange({ cheema_appt_date: e.target.value })}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-0.5">Optional. Leave blank for existing residents or if the appointment date is unknown.</p>
            </div>
            <div>
              <Label>Appointment Time</Label>
              <Input
                type="time"
                value={draft?.cheema_appt_time || ""}
                onChange={e => onDraftChange({ cheema_appt_time: e.target.value })}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-0.5">Optional.</p>
            </div>
          </div>
          {isExistingImport ? (
            <p className="text-xs text-blue-700">Recording an existing Cheema patient — no future appointment is required.</p>
          ) : (
            <p className="text-xs text-blue-700">⚡ On activation: RSC and Home Admin will be alerted to arrange MotivCare transportation when an appointment is scheduled.</p>
          )}
        </div>
      )}

      {/* Existing-PCP branch */}
      {draft?.pcp_choice === "existing" && (
        <div className="ml-6 space-y-3 p-4 bg-amber-50 border border-amber-200 rounded-lg">
          <p className="text-xs text-amber-800 font-semibold">Existing PCP Details</p>
          <div>
            <Label>Current PCP Name <span className="text-destructive">*</span></Label>
            <Input
              placeholder="Dr. Jane Smith"
              value={draft?.current_pcp_name || ""}
              onChange={e => onDraftChange({ current_pcp_name: e.target.value })}
              className={`mt-1 ${showErrors && !draft?.current_pcp_name?.trim() ? "border-destructive" : ""}`}
            />
            {showErrors && !draft?.current_pcp_name?.trim() && <p className="text-xs text-destructive mt-0.5">Required</p>}
          </div>
          <div>
            <Label>Current PCP Phone <span className="text-destructive">*</span></Label>
            <Input
              placeholder="(916) 555-1234"
              value={draft?.current_pcp_phone || ""}
              onChange={e => onDraftChange({ current_pcp_phone: e.target.value })}
              className={`mt-1 ${showErrors && !draft?.current_pcp_phone?.trim() ? "border-destructive" : ""}`}
            />
            {showErrors && !draft?.current_pcp_phone?.trim() && <p className="text-xs text-destructive mt-0.5">Required</p>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>{isExistingImport ? "Last/Next Appointment Date" : "Appointment Date"}</Label>
              <ValidatedDateInput
                value={draft?.pcp_appointment_date || ""}
                onChange={e => onDraftChange({ pcp_appointment_date: e.target.value })}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-0.5">Optional. Leave blank for existing residents or if the appointment date is unknown.</p>
            </div>
            <div>
              <Label>Appointment Time</Label>
              <Input
                type="time"
                value={draft?.pcp_appointment_time || ""}
                onChange={e => onDraftChange({ pcp_appointment_time: e.target.value })}
                className="mt-1"
              />
              <p className="text-xs text-muted-foreground mt-0.5">Optional.</p>
            </div>
          </div>
          {isExistingImport ? (
            <p className="text-xs text-amber-700">Recording an existing PCP relationship — no future appointment is required.</p>
          ) : (
            <p className="text-xs text-amber-700">⚡ On activation: RSC and Home Admin will be alerted to arrange MotivCare transportation when an appointment is scheduled.</p>
          )}
        </div>
      )}

      {/* Override / bypass branch — shared by both modes */}
      {draft?.pcp_choice === "override" && (
        <PCPOverrideFields draft={draft} onDraftChange={onDraftChange} showErrors={showErrors} />
      )}

      {/* Medicare branch — both modes. No PCP required; chosen doctor optional,
          no appointment date, no alert. */}
      {draft?.pcp_choice === PCP_STATUS_MEDICARE && (
        <div className="ml-6 space-y-3 p-4 bg-sky-50 border border-sky-200 rounded-lg">
          <p className="text-xs text-sky-800 font-semibold">{MEDICARE_PCP_NOTE}</p>
          <p className="text-xs text-sky-800 font-semibold">Chosen doctor (optional)</p>
          <div>
            <Label>Doctor Name</Label>
            <Input
              placeholder="Dr. Jane Smith"
              value={draft?.current_pcp_name || ""}
              onChange={e => onDraftChange({ current_pcp_name: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Doctor Phone</Label>
            <Input
              placeholder="(916) 555-1234"
              value={draft?.current_pcp_phone || ""}
              onChange={e => onDraftChange({ current_pcp_phone: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Doctor Address</Label>
            <Input
              placeholder="123 Main St, Sacramento, CA 95814"
              value={draft?.pcp_address || ""}
              onChange={e => onDraftChange({ pcp_address: e.target.value })}
              className="mt-1"
            />
          </div>
          <div>
            <Label>Notes (optional)</Label>
            <Textarea
              placeholder="Prior PCP information or other notes"
              value={draft?.pcp_notes || ""}
              onChange={e => onDraftChange({ pcp_notes: e.target.value })}
              className="mt-1 min-h-[72px]"
            />
          </div>
        </div>
      )}

      {/* Unknown branch — existing-import only */}
      {isExistingImport && draft?.pcp_choice === "unknown" && (
        <div className="ml-6 space-y-2 p-4 bg-slate-50 border border-slate-300 rounded-lg">
          <p className="text-xs text-slate-800 font-semibold">PCP Status Unknown</p>
          <p className="text-xs text-slate-700">
            On activation, a warning alert will be raised to RSC asking them to determine and update this resident's PCP status. The alert auto-resolves once any PCP status is recorded.
          </p>
        </div>
      )}
    </div>
  );
}

// ─── Step 5B: Documents ───────────────────────────────────────────────────────
export function Step5BDocuments({ resident, draft, onDraftChange, selectedAlias, showErrors, residentId }) {
  const isMCRecupAlias = isMCRecup(selectedAlias);
  const isMCLong = isMCLongTerm(selectedAlias);
  const isKaiserAlias = isKaiser(selectedAlias);
  const isSutterAlias = isSutter(selectedAlias);
  const isPrivatePayAlias = isPrivatePay(selectedAlias);
  // "Minimal" doc list applies to portal/calendar payers without payer-specific
  // requirements: ASC, CalAIM, Alta, ILS. Charity also fits but had no branch
  // before — leaving it routed to the "default" doc list to preserve behavior.
  const isMinimal = isASC(selectedAlias) || isCalAIM(selectedAlias) || isAlta(selectedAlias) || isILS(selectedAlias) || isAVoiceForSeniors(selectedAlias);
  const payeeMethod = draft?.payee_method || "";

  return (
    <div className="space-y-6">
      {isMCRecupAlias && (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Required Documents — MasterCare Recuperative</p>
          <UploadRow itemId="lic602" label="LIC 602 — Physician's Report" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <UploadRow itemId="rate_justification" label="Rate Justification Letter" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <UploadRow itemId="mc_scorecard" label="MasterCare Scorecard" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <div className="p-3 bg-blue-50 border border-blue-200 rounded text-sm text-blue-800">📋 Discharge Paperwork is handled in Step 5A (MasterCare Notification).</div>
          <UploadRow itemId="proof_income" label="Proof of Income (POI) or Charity Letter (LOA)" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <AdditionalDocumentsSection draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
        </div>
      )}
      {isMCLong && (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Required Documents — MasterCare Long Term</p>
          <div className="p-4 bg-amber-50 border border-amber-300 rounded-lg"><p className="text-sm font-bold text-amber-900">⚠ Dual Billing Profile Required</p><p className="text-sm text-amber-800 mt-1">This resident requires TWO billing profiles.</p></div>
          <UploadRow itemId="existing_sba" label="Existing SBA" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <UploadRow itemId="updated_poi" label="Updated POI (if available)" optional draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
        </div>
      )}
      {isKaiserAlias && (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Required Documents — Kaiser</p>
          <UploadRow itemId="loa_letter" label="LOA — Letter of Agreement from Provider" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <Card className={showErrors && !draft?.transition_plan_approved ? "border-destructive" : ""}>
            <CardContent className="p-4">
              <div className="flex items-start gap-3">
                <Checkbox id="transition_plan_kaiser" checked={draft?.transition_plan_approved || false} onCheckedChange={v => onDraftChange({ transition_plan_approved: v })} />
                <Label htmlFor="transition_plan_kaiser" className="text-sm cursor-pointer">Transition plan approved by Mark / Javier <span className="text-destructive">*</span></Label>
              </div>
              {showErrors && !draft?.transition_plan_approved && <p className="text-xs text-destructive mt-2 ml-7">A transition plan approved by Mark or Javier is required before proceeding.</p>}
            </CardContent>
          </Card>
        </div>
      )}
      {isSutterAlias && (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Required Documents — Sutter</p>
          <UploadRow itemId="loa_letter" label="LOA — Letter of Agreement from Provider" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <Card className={showErrors && !draft?.transition_plan_approved ? "border-destructive" : ""}>
            <CardContent className="p-4">
              <div className="flex items-start gap-3">
                <Checkbox id="transition_plan_sutter" checked={draft?.transition_plan_approved || false} onCheckedChange={v => onDraftChange({ transition_plan_approved: v })} />
                <Label htmlFor="transition_plan_sutter" className="text-sm cursor-pointer">Transition plan approved by Mark / Javier <span className="text-destructive">*</span></Label>
              </div>
              {showErrors && !draft?.transition_plan_approved && <p className="text-xs text-destructive mt-2 ml-7">Required.</p>}
            </CardContent>
          </Card>
          <UploadRow itemId="lic602" label="LIC 602 — Physician's Report" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <UploadRow itemId="rate_justification" label="Rate Justification Letter" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <UploadRow itemId="mc_scorecard" label="MasterCare Scorecard" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <UploadRow itemId="discharge_paperwork" label="Discharge Paperwork" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
          <UploadRow itemId="proof_income" label="Proof of Income (POI) or Charity Letter (LOA)" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
        </div>
      )}
      {isPrivatePayAlias && (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Required Documents — Private Pay</p>
          {draft?.activation_mode !== 'existing_resident_import' && (
            <FirstMonthRentCard draft={draft} onDraftChange={onDraftChange} showErrors={showErrors} />
          )}
          <UploadRow itemId="admissions_agreement" label="Admissions Agreement + Addendum + House Rules" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
        </div>
      )}
      {isMinimal && (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Required Documents</p>
          <UploadRow itemId="admissions_agreement" label="Admissions Agreement + Addendum + House Rules" draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
        </div>
      )}
      {!isMCRecupAlias && !isMCLong && !isKaiserAlias && !isSutterAlias && !isPrivatePayAlias && !isMinimal && (
        <div className="p-3 bg-muted rounded text-sm text-muted-foreground">No specific document requirements defined for this payer.</div>
      )}
      <hr />
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Payee Service / AutoPay Setup</p>
          <span className="text-xs text-destructive font-semibold">* Required</span>
        </div>
        <p className="text-sm text-foreground">Is this resident setting up a payment method?</p>
        {showErrors && !draft?.payee_method && <p className="text-xs text-destructive font-medium">Please select a payment method option before continuing.</p>}
        <div className="space-y-2">
          {[{ value: "ceps", label: "CEPS Payee Service" }, { value: "autopay_ach", label: "AutoPay (ACH — 1% fee)" }, { value: "autopay_card", label: "AutoPay (Card — 3% fee)" }, { value: "none", label: "Not at this time" }].map(opt => (
            <div key={opt.value} className="flex items-center gap-3">
              <input type="radio" id={`payee_${opt.value}`} name="payee_method" value={opt.value} checked={payeeMethod === opt.value} onChange={() => onDraftChange({ payee_method: opt.value })} className="cursor-pointer" />
              <Label htmlFor={`payee_${opt.value}`} className="text-sm cursor-pointer">{opt.label}</Label>
            </div>
          ))}
        </div>
        {(payeeMethod === "ceps" || payeeMethod === "autopay_ach" || payeeMethod === "autopay_card") && (
          <UploadRow itemId="payee_form" label={payeeMethod === "ceps" ? "Payee Service Forms" : "AutoPay Authorization Form"} draft={draft} onDraftChange={onDraftChange} residentId={residentId} />
        )}
      </div>
      <hr />
      <PCPStep draft={draft} onDraftChange={onDraftChange} showErrors={showErrors} />
    </div>
  );
}

// ─── Wrap Packet send (Summary step, MasterCare only) ─────────────────────────
// Convenience trigger so staff can email the wrap packet to MasterCare straight
// from the wizard finalize step. Returns null for non-MasterCare residents.
// Enabled only when all required wrap docs are present in the draft; otherwise
// staff send it later from the resident's Billing tab (WrapPacketSection).
// NOT auto-send — a button + recipient-confirm dialog, mirroring the
// resident-detail flow and reusing the same recipient resolution + submit fn.
export function WizardWrapPacketSend({ resident, draft, selectedAlias }) {
  const { toast } = useToast();
  // The submit-wrap-packet function refuses every seat outside its role list; do not offer the send to those seats
  // (the rest of the wizard is unchanged for them).
  const canSend = useCanSendWrapPacket();
  const [open, setOpen] = useState(false);
  const [recipient, setRecipient] = useState("");
  const [loadingRecipient, setLoadingRecipient] = useState(false);
  const [recipientError, setRecipientError] = useState("");
  const [sending, setSending] = useState(false);

  const residentId = resident?.id;
  const allUploaded = allWrapDocsPresentInDraft(draft);
  const alreadySubmitted = !!resident?.wrap_packet_submitted;
  const isValidEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((s || "").trim());

  // Hidden entirely for non-MasterCare residents.
  if (!isMCWrapPacketResident(selectedAlias)) return null;

  const openDialog = async () => {
    setOpen(true);
    setRecipient("");
    setRecipientError("");
    setLoadingRecipient(true);
    try {
      const email = await resolveWrapPacketRecipient(base44);
      if (email) setRecipient(email);
      else setRecipientError("No default recipient configured. Enter the MasterCare email before sending.");
    } catch (err) {
      setRecipientError(`Could not load default recipient: ${err.message}`);
    } finally {
      setLoadingRecipient(false);
    }
  };

  const handleSend = async () => {
    const to = (recipient || "").trim();
    if (!isValidEmail(to)) {
      toast({ title: "Invalid recipient", description: "Enter a valid email address.", variant: "destructive" });
      return;
    }
    if (!residentId) {
      toast({ title: "Cannot send", description: "Resident is not saved yet.", variant: "destructive" });
      return;
    }
    setSending(true);
    try {
      // Persist the wrap docs from the draft so the edge function can enumerate
      // them as ResidentDocument rows. Idempotent (by document_type + file_url),
      // so the activation save won't duplicate these rows afterward.
      await persistResidentDocsIdempotent(residentId, wrapDocsFromDraft(draft));
      // Current user, so the edge function audit-stamps the real submitter
      // (matches WrapPacketSection's resolveActorName convention). Falls back
      // to "Unknown" rather than aborting the send on an auth.me() failure.
      let submittedBy = "Unknown";
      try {
        const me = await base44.auth.me();
        submittedBy = me?.full_name || me?.display_name || me?.email || "Unknown";
      } catch { /* non-blocking — the send is the canonical action */ }
      const resp = await base44.functions.invoke("submitWrapPacket", {
        resident_id: residentId,
        recipient_override: to,
        submitted_by: submittedBy,
      });
      if (resp.data?.success) {
        const count = resp.data?.attachments_count ?? 0;
        const sentTo = resp.data?.sent_to || to;
        toast({ title: "Wrap packet sent", description: `Sent to ${sentTo} — ${count} document(s) attached.` });
        setOpen(false);
      } else {
        throw new Error(resp.data?.error || "Submission failed");
      }
    } catch (err) {
      toast({ title: "Submission failed", description: err.message, variant: "destructive" });
      // Dialog stays open so the operator can retry without re-entering anything.
    } finally {
      setSending(false);
    }
  };

  return (
    <Card>
      <CardContent className="p-6 space-y-3 text-sm">
        <p className="font-semibold text-base mb-1">Wrap Packet</p>
        {alreadySubmitted ? (
          <div className="flex items-center gap-2 text-emerald-700">
            <CheckCircle2 className="w-4 h-4" />
            <span>Wrap packet already submitted{resident?.wrap_packet_submitted_at ? ` on ${safeFormat(resident.wrap_packet_submitted_at)}` : ""}.</span>
          </div>
        ) : !canSend ? (
          <p className="text-muted-foreground">
            Sending the wrap packet from the CRM is not available for your role. Ask an administrator to send it.
          </p>
        ) : (
          <>
            <p className="text-muted-foreground">
              Email the {WRAP_PACKET_REQUIRED_TYPES.length} required documents (plus any extras) to MasterCare. You can also do this later from the resident's Billing tab.
            </p>
            {!allUploaded && (
              <p className="text-xs text-amber-700">
                All {WRAP_PACKET_REQUIRED_TYPES.length} required documents must be uploaded first. Otherwise, send it later from the resident's Billing tab.
              </p>
            )}
            <Button size="sm" onClick={openDialog} disabled={!allUploaded || sending}>
              <Send className="w-3.5 h-3.5 mr-1.5" /> Send Wrap Packet to MasterCare
            </Button>
          </>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Send Wrap Packet to MasterCare</DialogTitle></DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              Confirm the recipient. The {WRAP_PACKET_REQUIRED_TYPES.length} required documents (plus any extras) will be attached and emailed.
            </p>
            <div>
              <Label>Recipient email</Label>
              <Input
                type="email"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder={loadingRecipient ? "Loading…" : "name@mastercareplan.com"}
                className="mt-1"
              />
              {recipientError && <p className="text-xs text-amber-700 mt-1">{recipientError}</p>}
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-4">
            <Button variant="outline" onClick={() => setOpen(false)} disabled={sending}>Cancel</Button>
            <Button onClick={handleSend} disabled={sending || loadingRecipient}>
              {sending ? "Sending…" : "Send"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ─── Step 6: Summary ──────────────────────────────────────────────────────────
// Authorization block on the activation summary. Shows only the dates the
// payer actually has — an SBA-authorized MasterCare Long-Term placement gets a
// start date and no "Expires" line, because an SBA does not expire.
function AuthorizationSummaryCard({ selectedAlias, draft }) {
  const policy = authorizationPolicy(selectedAlias);
  // auth_start_date / auth_end_date are legacy wizard draft keys, still read so
  // a draft saved before this change still renders.
  const start = draft?.authorization_start_date || draft?.auth_start_date || "";
  const end = draft?.authorization_exp_date || draft?.auth_end_date || "";
  const showEnd = policy.showEnd && !!end;
  if (!policy.showStart && !policy.showEnd) return null;
  if (!start && !showEnd && !draft?.auth_number && !draft?.loa_reference_number) return null;

  const reference = draft?.loa_reference_number || draft?.auth_number;
  return (
    <Card>
      <CardContent className="p-6 space-y-3 text-sm">
        <p className="font-semibold text-base mb-2">Authorization</p>
        {reference && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Auth #</span>
            <span className="font-mono font-semibold">{reference}</span>
          </div>
        )}
        {policy.showStart && start && (
          <div className="flex justify-between border-t pt-3">
            <span className="text-muted-foreground">{policy.startLabel}</span>
            <span className="font-semibold">{safeFormat(start)}</span>
          </div>
        )}
        {showEnd && (
          <div className="flex justify-between border-t pt-3">
            <span className="text-muted-foreground">{policy.endLabel}</span>
            <span className="font-semibold">{safeFormat(end)}</span>
          </div>
        )}
        {policy.note && <p className="text-xs text-muted-foreground pt-1">{policy.note}</p>}
      </CardContent>
    </Card>
  );
}

export function Step6Summary({ resident, facility, selectedAlias, draft, moveInDate }) {
  const activationMode = draft?.activation_mode === 'existing_resident_import'
    ? 'existing_resident_import'
    : 'new_move_in';
  const billingStartDate = activationMode === 'existing_resident_import'
    ? (draft?.billing_start_date || moveInDate)
    : moveInDate;
  // Secondary profile preview — shown for ANY insurance-type primary when a
  // secondary was configured (matches the wizard's secondaryConfigured gate:
  // insurance primary + a chosen Charity/Private Pay). Default "none" so the
  // preview reflects exactly what the activation handler will create — nothing
  // unless the operator actively picked a secondary.
  const isInsurancePrimary = !!selectedAlias && !isPrivatePay(selectedAlias) && !isCharity(selectedAlias);
  const secondaryType = draft?.resident_portion_payer_type || "none";
  const showSecondary = isInsurancePrimary && (secondaryType === "charity" || secondaryType === "private_pay");
  const secondaryAmount = Number(draft?.resident_portion_amount || 0);
  return (
    <div className="space-y-6">
      <Card>
        <CardContent className="p-6 space-y-3 text-sm">
          <p className="font-semibold text-base mb-2">Resident & Placement</p>
          <div className="flex justify-between"><span className="text-muted-foreground">Resident</span><span className="font-semibold">{resident?.first_name} {resident?.last_name}</span></div>
          <div className="flex justify-between border-t pt-3"><span className="text-muted-foreground">Facility</span><span className="font-semibold">{facility?.name}</span></div>
          <div className="flex justify-between border-t pt-3"><span className="text-muted-foreground">Move-In Date</span><span className="font-semibold">{safeFormat(moveInDate)}</span></div>
          <div className="flex justify-between border-t pt-3">
            <span className="text-muted-foreground">Billing Start Date</span>
            <span className="font-semibold">{safeFormat(billingStartDate)}</span>
          </div>
          {activationMode === 'existing_resident_import' && (
            <div className="border-t pt-3">
              <div className="bg-blue-50 border border-blue-200 rounded p-2.5 text-xs text-blue-900">
                Imported existing resident. No invoices will be generated for service prior to {safeFormat(billingStartDate, "MMM d, yyyy", "the billing start date")}. Historical billing is assumed to have been handled outside this system.
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-6 space-y-3 text-sm">
          <p className="font-semibold text-base mb-2">Billing Setup</p>
          <div className="flex justify-between"><span className="text-muted-foreground">Payer</span><span className="font-semibold">{selectedAlias?.alias}</span></div>
          <div className="flex justify-between border-t pt-3"><span className="text-muted-foreground">Rate</span><span className="font-semibold">${draft?.rate_amount || "TBD"}</span></div>
          {draft?.rate_exception_reason && (
            <div className="border-t pt-3 p-3 bg-yellow-50 border border-yellow-200 rounded space-y-1">
              <p className="text-xs font-semibold text-yellow-900 uppercase tracking-wide">⚠ Rate Exception on File</p>
              <div className="flex justify-between text-xs"><span className="text-yellow-700">Reason</span><span className="font-semibold text-yellow-900 capitalize">{draft.rate_exception_reason === "cm" ? "Case Manager Agreement" : draft.rate_exception_reason === "negotiated" ? "Negotiated Exception" : draft.rate_exception_reason === "family" ? "Family Discount" : draft.rate_exception_reason === "trial" ? "Trial Rate" : "Other"}</span></div>
              {draft?.rate_exception_authorized_by && <div className="flex justify-between text-xs"><span className="text-yellow-700">Authorized By</span><span className="font-semibold text-yellow-900">{draft.rate_exception_authorized_by}</span></div>}
              {draft?.rate_exception_notes && <p className="text-xs text-yellow-800 mt-1 italic">"{draft.rate_exception_notes}"</p>}
            </div>
          )}
          <div className="flex justify-between border-t pt-3"><span className="text-muted-foreground">Billing Contact</span><span className="font-semibold">{draft?.contact_name || "—"}</span></div>
          {draft?.cin_number && <div className="flex justify-between border-t pt-3"><span className="text-muted-foreground">Medi-Cal / CIN #</span><span className="font-mono font-semibold">{draft.cin_number}</span></div>}
          {showSecondary && (
            <div className="border-t pt-3">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Secondary</span>
                {secondaryType === "charity" ? (
                  <span className="font-semibold text-right">Charity / Subsidy ($0/mo)<br/><span className="text-xs text-muted-foreground font-normal">pending income establishment</span></span>
                ) : (
                  <span className="font-semibold text-right">Private Pay (Resident's Portion) — ${secondaryAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/mo</span>
                )}
              </div>
              {secondaryType === "private_pay" && draft?.resident_portion_billing_start_date && draft.resident_portion_billing_start_date !== billingStartDate && (
                <div className="flex justify-between mt-2 text-xs">
                  <span className="text-muted-foreground">Resident's Portion Billing Start</span>
                  <span className="font-semibold">{safeFormat(draft.resident_portion_billing_start_date)}</span>
                </div>
              )}
              {secondaryType === "private_pay" && secondaryAmount <= 0 && (
                <div className="mt-2 bg-yellow-50 border border-yellow-200 rounded p-2 text-xs text-yellow-900">
                  Private Pay (Resident's Portion) selected but no amount entered. Go back to Step 2 to enter the resident's portion amount.
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      <AuthorizationSummaryCard selectedAlias={selectedAlias} draft={draft} />
      <WizardWrapPacketSend resident={resident} draft={draft} selectedAlias={selectedAlias} />
    </div>
  );
}