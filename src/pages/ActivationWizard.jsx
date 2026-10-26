import React, { useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseISO, addDays } from "date-fns";
import { computeNextInvoiceDate } from "@/lib/computeNextInvoiceDate";
import { computeNextInvoiceDateFromStart, payTermsStringFromDays, CANONICAL_TO_BILLING_TYPE } from "@/lib/billingProfileDefaults";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { computeActivationScore } from "@/lib/computeActivationScore";
import { PCP_STATUS_MEDICARE, medicarePcpUpdates, resolveOverrideAlertsForMedicare } from "@/lib/pcpStatus";
import { persistResidentDocsIdempotent } from "@/lib/residentDocs";
import ErrorBoundary from "@/components/ui/ErrorBoundary";
import { allDatesPassValidation, validateYearInRange, currentYearPT } from "@/lib/dateValidation";
import { authorizationPolicy, validateAuthorizationDates } from "@/lib/authorizationPolicy";
import {
  isMCRecup as aliasIsMCRecup,
  isMCLongTerm as aliasIsMCLongTerm,
  isPrivatePay as aliasIsPrivatePay,
  isPrivatePayFull as aliasIsPrivatePayFull,
  isKaiser as aliasIsKaiser,
  isSutter as aliasIsSutter,
  isCharity as aliasIsCharity,
  isDailyRateAlias,
  PAYER_CANONICAL,
  getCanonical,
} from "@/lib/payerCanonical";

// Some aliases (Charity/Subsidy is the canonical example) are intentionally
// non-billable: $0 rate, no recurring schedule, no invoices generated. They
// exist on the resident for revenue-at-risk reporting and as a placeholder
// the operator converts to a paid payer once income is established. The
// post-activation validator must NOT enforce recurring_enabled / next_invoice_date
// on these profiles — recurringBillingRun already skips them.
function isBillableAlias(alias, profile) {
  if (!alias) return true;
  if (aliasIsCharity(alias)) return false;
  if (alias.manual_only === true) return false;
  if (alias.automation_enabled === false && Number(profile?.rate_amount ?? alias.default_rate ?? 0) === 0) return false;
  return true;
}
import { ChevronLeft, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import ConvertToResidentDialog from "@/components/leads/ConvertToResidentDialog";
import {
  Step1PlacementDetails,
  Step2BillingSetup,
  Step3BillingContact,
  Step5AMCNotification,
  Step5BDocuments,
  Step6Summary,
} from "@/components/activation/ActivationSteps";

// ─── Main Wizard ─────────────────────────────────────────────────────────────
// Date keys persisted in the wizard draft. Any value not matching
// YYYY-MM-DD is dropped on hydration to prevent malformed strings (e.g. "0",
// "0026-") from poisoning render-time format(parseISO(...)) calls. See
// safeFormat() for the rendering-side defense.
const WIZARD_DRAFT_DATE_KEYS = [
  "billing_start_date",
  "resident_portion_billing_start_date",
  "auth_start_date",
  "auth_end_date",
  "authorization_start_date",
  "authorization_exp_date",
  "cheema_appt_date",
  "pcp_appointment_date",
  "pcp_override_expires_at",
  "move_in_date",
];

function loadAndSanitizeDraft(residentId) {
  const stored = localStorage.getItem(`wizard_draft_${residentId}`);
  if (!stored) return {};
  try {
    const parsed = JSON.parse(stored);
    if (!parsed || typeof parsed !== "object") return {};
    for (const key of WIZARD_DRAFT_DATE_KEYS) {
      if (parsed[key] != null && !/^\d{4}-\d{2}-\d{2}$/.test(parsed[key])) {
        delete parsed[key];
      }
    }
    return parsed;
  } catch {
    return {};
  }
}

function ActivationWizardBody() {
  const { residentId } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [currentStep, setCurrentStep] = useState(1);
  const [draft, setDraft] = useState(() => loadAndSanitizeDraft(residentId));
  const [backConfirm, setBackConfirm] = useState(false);
  const [convertDialogOpen, setConvertDialogOpen] = useState(false);
  const [fallbackResidentId, setFallbackResidentId] = useState(null);
  const [showDepositDialog, setShowDepositDialog] = useState(false);
  const [showStep5Errors, setShowStep5Errors] = useState(false);
  // Step 2 authorization-window errors — surfaced only once the operator has
  // tried to advance, matching the showStep5Errors pattern.
  const [showStep2Errors, setShowStep2Errors] = useState(false);

  // Fetch resident
  const { data: resident } = useQuery({
    queryKey: ["residents", "by-id", residentId],
    queryFn: () => base44.entities.Resident.filter({ id: residentId }).then(r => r[0]),
    enabled: !!residentId && residentId !== "null",
  });

  // Load the originating lead (needed to get the real lead.id for ConvertToResidentDialog)
  const { data: originatingLead } = useQuery({
    queryKey: ["lead-by-resident", residentId],
    queryFn: () => base44.entities.Lead.filter({ converted_resident_id: residentId }).then(r => r[0] || null),
    enabled: !!residentId,
  });

  // Also try to find lead where the URL param IS the lead ID (pre-conversion flow)
  const { data: leadById } = useQuery({
    queryKey: ["lead-direct", residentId],
    queryFn: () => base44.entities.Lead.filter({ id: residentId }).then(r => r[0] || null),
    enabled: !!residentId && !originatingLead,
  });

  const resolvedLead = originatingLead || leadById;

  // Fallback: search by lead name + DOB if resident not found directly
  const { data: fallbackMatches = [] } = useQuery({
    queryKey: ["fallback-resident-search", residentId],
    queryFn: async () => {
      if (!resident || fallbackResidentId) return [];
      const lead = await base44.entities.Lead.filter({ id: residentId }).then(l => l[0]);
      if (!lead) return [];
      const res = await base44.functions.invoke('findResidentByNameAndDOB', {
        first_name: lead.first_name, last_name: lead.last_name, date_of_birth: lead.date_of_birth,
      });
      return res.data?.residents || [];
    },
    enabled: !resident && !fallbackResidentId,
  });

  React.useEffect(() => {
    if (!resident && fallbackMatches.length > 0 && !fallbackResidentId) {
      const matched = fallbackMatches[0];
      if (matched) {
        setFallbackResidentId(matched.id);
        base44.entities.Lead.update(residentId, { converted_resident_id: matched.id }).catch(() => {});
        qc.invalidateQueries({ queryKey: ["residents"] });
      }
    }
  }, [fallbackMatches, resident, fallbackResidentId, residentId, qc]);

  const effectiveResidentId = resident?.id || fallbackResidentId;

  const { data: assignment } = useQuery({
    queryKey: ["assignment", effectiveResidentId],
    queryFn: async () => {
      if (!effectiveResidentId) return null;
      const assignments = await base44.entities.Assignment.filter({ resident_id: effectiveResidentId, status: "active" });
      return assignments[0] || null;
    },
    enabled: !!effectiveResidentId,
  });

  const { data: room } = useQuery({
    queryKey: ["room", assignment?.bed_id],
    queryFn: async () => {
      if (!assignment?.bed_id) return null;
      const beds = await base44.entities.Bed.filter({ id: assignment.bed_id });
      const bed = beds[0];
      if (!bed) return null;
      const rooms = await base44.entities.Room.filter({ id: bed.room_id });
      return rooms[0];
    },
    enabled: !!assignment?.bed_id,
  });

  const { data: facility } = useQuery({
    queryKey: ["facility", room?.facility_id],
    queryFn: async () => {
      if (!room?.facility_id) return null;
      const facs = await base44.entities.Facility.filter({ id: room.facility_id });
      return facs[0];
    },
    enabled: !!room?.facility_id,
  });

  const { data: careHome } = useQuery({
    queryKey: ["carehome", facility?.id],
    queryFn: async () => {
      if (!facility?.id) return null;
      const homes = await base44.entities.CareHome.filter({ facility_id: facility.id });
      return homes[0];
    },
    enabled: !!facility?.id,
  });

  const { data: bed } = useQuery({
    queryKey: ["bed", assignment?.bed_id],
    queryFn: async () => {
      if (!assignment?.bed_id) return null;
      const beds = await base44.entities.Bed.filter({ id: assignment.bed_id });
      return beds[0];
    },
    enabled: !!assignment?.bed_id,
  });

  const { data: inPersonAssessment } = useQuery({
    queryKey: ["assessment", effectiveResidentId],
    queryFn: async () => {
      if (!effectiveResidentId) return null;
      const assessments = await base44.entities.InPersonAssessment.filter({ resident_id: effectiveResidentId });
      return assessments[0];
    },
    enabled: !!effectiveResidentId,
  });

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.filter({ active: true }),
  });

  const handleDraftChange = (updates) => {
    const newDraft = { ...draft, ...updates };
    setDraft(newDraft);
    localStorage.setItem(`wizard_draft_${residentId}`, JSON.stringify(newDraft));
  };

  const selectedAlias = payerAliases.find(a => a.id === draft?.payer_alias_id);
  const isMCRecup = aliasIsMCRecup(selectedAlias);
  const isMCLongTerm = aliasIsMCLongTerm(selectedAlias);

  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  const moveInDate = assignment?.start_date || new Date().toISOString().split('T')[0];

  const handleActivate = async () => {
    try {
      // ─── DATE-YEAR VALIDATION ─────────────────────────────────────────────
      // Block submission if any operator-entered date has a year outside
      // [currentYear-1, currentYear+1]. Prevents the Patricia Greene
      // class of bug (year 0026 → 1926 cascade into invoice prefixes).
      const dateFieldsToValidate = [
        draft?.billing_start_date,
        draft?.auth_start_date,
        draft?.auth_end_date,
        draft?.authorization_start_date,
        draft?.authorization_exp_date,
        draft?.cheema_appt_date,
        draft?.pcp_appointment_date,
        draft?.pcp_override_expires_at,
      ];
      if (!allDatesPassValidation(dateFieldsToValidate)) {
        const offending = dateFieldsToValidate
          .map(d => ({ d, v: validateYearInRange(d) }))
          .filter(x => x.v.kind === "error");
        toast({
          title: "Invalid Year on Date Field",
          description: `One or more date fields has an out-of-range year (must be within ±1 of ${currentYearPT()}): ${offending.map(o => o.d).join(", ")}. Please correct before activating.`,
          variant: "destructive",
        });
        return;
      }

      // ─── PRE-FLIGHT VALIDATION ───────────────────────────────────────────
      if (!selectedAlias) {
        toast({ title: "Billing Setup Incomplete", description: "No payer selected. Please go back to Step 2 and select a payer.", variant: "destructive" });
        return;
      }
      // Rate-locked aliases (e.g. Charity / Subsidy with default_rate=0) are
      // exempt from the rate>0 check — their rate is set by spec, not operator.
      if (!selectedAlias.rate_locked && (!draft?.rate_amount || draft.rate_amount <= 0)) {
        toast({ title: "Rate Required", description: "Please go back to Step 2 and enter a valid rate amount.", variant: "destructive" });
        return;
      }
      // ─── Optional secondary ("Resident's Portion") profile ───────────────
      // Offered for ANY insurance-type primary — everything EXCEPT a standalone
      // Private Pay or Charity primary. Fully optional: when the operator leaves
      // the Step 2 secondary selector on "none" (the default), no secondary
      // profile is created and no error is raised. Previously this was gated on
      // isMCLongTerm only and always created a (charity) secondary.
      const isInsurancePrimary = !!selectedAlias && !aliasIsPrivatePay(selectedAlias) && !aliasIsCharity(selectedAlias);
      const secondaryType = draft?.resident_portion_payer_type || "none";
      const secondaryConfigured = isInsurancePrimary && (secondaryType === "charity" || secondaryType === "private_pay");

      // Private-Pay secondary requires a portion amount. Charity secondary
      // creates at $0/mo with no amount needed.
      if (secondaryConfigured && secondaryType === "private_pay" && (!draft?.resident_portion_amount || draft.resident_portion_amount <= 0)) {
        toast({ title: "Resident's Portion Required", description: "Private Pay secondary selected. Enter the resident's portion amount in Step 2 or switch the secondary to Charity / Subsidy (or None).", variant: "destructive" });
        return;
      }
      if (!facility?.billing_entity_id) {
        toast({ title: "Facility Configuration Error", description: "This facility has no billing entity configured. Contact admin.", variant: "destructive" });
        return;
      }

      // ─── Save Responsible Party + Medi-Cal CIN # to Resident record ─────
      const rpUpdates = {};
      if (draft?.rp_type === "person") {
        rpUpdates.responsible_party_name = draft.rp_name || null;
        rpUpdates.responsible_party_phone = draft.rp_phone || null;
        rpUpdates.responsible_party_email = draft.rp_email || null;
      }
      if (draft?.cin_number?.trim()) {
        rpUpdates.medi_cal_cin = draft.cin_number.trim();
        console.log("[ActivationWizard] Writing medi_cal_cin:", draft.cin_number.trim(), "→ residentId:", effectiveResidentId);
      }
      if (Object.keys(rpUpdates).length > 0) {
        await base44.entities.Resident.update(effectiveResidentId, rpUpdates);
        console.log("[ActivationWizard] Resident fields written:", Object.keys(rpUpdates).join(", "));
      }

      // ─── Check for existing active BillingProfile ────────────────────────
      const existingProfiles = await base44.entities.BillingProfile.filter({
        resident_id: effectiveResidentId, status: "active",
      });

      const payTermsDays = selectedAlias?.payment_terms_days || 30;
      const payTermsMap = { 10: "net_10", 15: "net_15", 30: "net_30", 45: "net_45", 60: "net_60", 90: "net_90" };
      const payTerms = isMCRecup ? "net_45" : (payTermsMap[payTermsDays] || "net_30");

      // ─── Billing activation mode (separate move-in date from billing start date) ─
      // For "existing_resident_import" the user has chosen a billing start date that
      // is later than the historical move-in date — usually because the resident was
      // already billed through QuickBooks before being added to the CRM. We anchor
      // BillingProfile.start_date and next_invoice_date to that billing start date
      // to suppress backdated catch-up invoices. Move-in date is preserved on the
      // Assignment record (and in move_in_date_override on the profile for editor
      // continuity) for length-of-stay, 602 expiration, and recoup timing.
      const activationMode = draft?.activation_mode === 'existing_resident_import'
        ? 'existing_resident_import'
        : 'new_move_in';
      const effectiveBillingStart = activationMode === 'existing_resident_import'
        ? (draft?.billing_start_date || moveInDate)
        : moveInDate;
      const isImported = activationMode === 'existing_resident_import';

      // ─── Prepaid import anchor (20th-of-month convention ONLY) ───────────────
      // Private Pay (Full + Resident's Portion) bill on the 20th and PREPAY the
      // FOLLOWING calendar month (the May-20 invoice covers June 1–30). For an
      // existing-resident import there is NO admission catch-up (start_date is in
      // the future, so computeAdmissionCatchUp defers), which means the FIRST
      // recurring run must itself bill the billing-start month. recurringBillingRun
      // bills (fire-month + 1), so the fire date must be the 20th of the month
      // BEFORE the billing-start month (Jul 1 start → Jun 20 fire → bills July).
      // NOT applied for new_move_in: there the catch-up covers the start month and
      // the 20th-of-start-month anchor correctly prepays start+1.
      // Gated on '20th_of_month' so Alta (1st_of_month) and ILS (15th_of_month)
      // are never affected. Does not touch the shared computeNextInvoiceDateFromStart.
      const prepaidImportAnchor = (startStr) => {
        if (!startStr) return null;
        const [yy, mm] = startStr.split('-').map(Number);
        if (!yy || !mm) return null;
        const pm = mm === 1 ? 12 : mm - 1;
        const py = mm === 1 ? yy - 1 : yy;
        return `${py}-${String(pm).padStart(2, '0')}-20`;
      };

      // ─── PRIVATE PAY FULL: Lock critical parameters ────────────────────────
      // Private Pay Full requires monthly rate_type, flat rate_amount, and
      // advance invoice generation when activated after 20th. These MUST be locked
      // and never change, so catch-up invoice generation always works correctly.
      const isPrivatePayFull = aliasIsPrivatePayFull(selectedAlias);

      // Anchor next_invoice_date to the BILLING start, never to move-in.
      // For the legacy "new_move_in" path, billing start === move-in, so behavior is unchanged.
      let computedNextInvoiceDate = selectedAlias?.invoice_schedule === 'admission_date_anchored'
        // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
        ? addDays(parseISO(effectiveBillingStart), selectedAlias?.billing_period_days || 30).toISOString().split('T')[0]
        : (draft?.next_invoice_date
            || computeNextInvoiceDateFromStart(effectiveBillingStart, selectedAlias)
            || computeNextInvoiceDate(effectiveBillingStart, selectedAlias));

      // Existing-import prepaid offset (20th convention only — see helper above).
      if (isImported && !draft?.next_invoice_date
          && selectedAlias?.invoice_schedule === '20th_of_month') {
        computedNextInvoiceDate = prepaidImportAnchor(effectiveBillingStart) || computedNextInvoiceDate;
      }

      // The primary profile must always have a derivable next_invoice_date
      // (billable aliases only — Charity et al. skip recurring config by design).
      // If it can't be derived, surface a SPECIFIC message naming the input
      // that's missing instead of letting the generic post-create validator fire.
      if (isBillableAlias(selectedAlias, { rate_amount: draft?.rate_amount }) && !computedNextInvoiceDate) {
        const missing = !effectiveBillingStart
          ? "billing_start_date"
          : !selectedAlias?.invoice_schedule
            ? `${selectedAlias?.alias || "payer alias"}.invoice_schedule`
            : "next_invoice_date";
        toast({
          title: "Cannot Compute First Invoice Date",
          description: `Missing required input to derive next_invoice_date: ${missing}. Please go back to Step 2 and confirm the billing start date and payer schedule before activating.`,
          variant: "destructive",
        });
        return;
      }

      const profileData = {
        resident_id: effectiveResidentId,
        payer_name: selectedAlias?.alias || draft?.payer_name,
        payer_alias_id: selectedAlias?.id,
        billing_entity_id: facility?.billing_entity_id,
        payer_type: selectedAlias?.canonical,
        billing_setup_complete: false,
        billing_type: draft?.billing_type
          || (selectedAlias?.canonical && CANONICAL_TO_BILLING_TYPE[selectedAlias.canonical])
          || "standard",
        billing_contact_name: draft?.contact_name || selectedAlias?.alias || "MasterCare",
        billing_contact_phone: draft?.contact_phone,
        // rate_type: only MC Recuperative is daily-rate. EVERY other payer
        // (CalAIM, MC LT, Kaiser, Sutter, ILS, Alta, Private Pay, Charity) is
        // a flat MONTHLY rate. usage_based governs hold/absence adjustments,
        // not rate granularity. Delegates to the shared isDailyRateAlias so
        // there is one source of truth (src/lib/payerCanonical.js).
        rate_type: isDailyRateAlias(selectedAlias) ? "daily" : "monthly",
        rate_amount: draft?.rate_amount ?? selectedAlias?.default_rate ?? (isMCRecup ? 202.70 : 0),
        pay_terms: payTerms,
        start_date: effectiveBillingStart,
        activation_mode: activationMode,
        is_imported: isImported,
        // Preserve historical move-in inside the profile for editor continuity
        // (the standalone Edit Profile dialog reads this field).
        move_in_date_override: isImported ? moveInDate : undefined,
        // Recoup timer is anchored to historical move-in regardless of import mode —
        // it tracks cumulative days under MasterCare Recuperative care, not billing.
        recoup_start_date: isMCRecup ? moveInDate : undefined,
        hold_services: (isMCLongTerm || isMCRecup || selectedAlias?.hold_services) ? true : false,
        authorization_required: selectedAlias?.authorization_required || isMCLongTerm || isMCRecup || false,
        authorization_start_date: draft?.authorization_start_date || draft?.auth_start_date || null,
        // An SBA has no expiration date, so an SBA-authorized payer never
        // carries one — the wizard no longer derives a 12-month expiry for
        // MasterCare Long-Term (see AuthorizationFields in ActivationSteps).
        authorization_exp_date: authorizationPolicy(selectedAlias).showEnd
          ? (draft?.authorization_exp_date || draft?.auth_end_date || null)
          : null,
        loa_reference_number: draft?.loa_reference_number || draft?.auth_number || null,
        status: "active",
        billing_active: true,
        is_primary: true,
        recurring_enabled: true,
        recurring_frequency: selectedAlias?.invoice_schedule === '15th_and_last' ? "semi_monthly" : "monthly",
        next_invoice_date: computedNextInvoiceDate,
        late_fee_enabled: selectedAlias?.late_fee_enabled || false,
        late_fee_amount: selectedAlias?.late_fee_amount || null,
        grace_period_days: selectedAlias?.late_fee_days || null,
        notes: draft?.portal_notes || undefined,
        rate_exception_reason: draft?.rate_exception_reason || null,
        rate_exception_authorized_by: draft?.rate_exception_authorized_by || null,
        rate_exception_notes: draft?.rate_exception_notes || null,
      };

      let billingProfile;
      if (existingProfiles.length > 0) {
        billingProfile = await base44.entities.BillingProfile.update(existingProfiles[0].id, profileData);
      } else {
        billingProfile = await base44.entities.BillingProfile.create(profileData);
      }

      // ─── Optional secondary ("Resident's Portion") profile ───────────────
      // Created for ANY insurance-type primary when the operator picked a
      // secondary in Step 2 (secondaryConfigured). The resident's-portion
      // profile inherits the same activation_mode as the primary — if the
      // resident is being imported, neither the primary nor the resident-portion
      // profile should generate backdated invoices.
      //
      // Operator picks the secondary type in Step 2:
      //   - "none" (default): no secondary profile created.
      //   - "charity": Charity / Subsidy at $0/mo. Used when the resident's
      //     income is not yet established — convert later via the billing tab.
      //   - "private_pay": Private Pay (Resident's Portion) at the entered
      //     monthly amount. Used when income is documented at move-in.
      //
      // CRITICAL: the secondary gets the SAME full treatment as the primary
      // below (billing_setup_complete=true + go_live_date cleared in one write,
      // then the catch-up trigger). See the secondary sentinel block after the
      // primary's catch-up fire — that is the Richard Shields fix.
      let secondaryProfile = null;
      let secondaryAlias = null;
      let secondaryAuditPayload = null;
      if (secondaryConfigured) {
        if (secondaryType === "charity") {
          const charityAlias = payerAliases.find(a => getCanonical(a) === PAYER_CANONICAL.CHARITY);
          if (!charityAlias) {
            console.warn("[ActivationWizard] No charity_subsidy PayerAlias found — secondary profile not created");
          } else {
            secondaryAlias = charityAlias;
            const charityNextInvoiceDate = computeNextInvoiceDateFromStart(effectiveBillingStart, charityAlias)
              || computeNextInvoiceDate(effectiveBillingStart, charityAlias)
              || computeNextInvoiceDate(effectiveBillingStart, selectedAlias);
            secondaryProfile = await base44.entities.BillingProfile.create({
              resident_id: effectiveResidentId,
              payer_name: charityAlias.alias || "Charity / Subsidy",
              payer_alias_id: charityAlias.id,
              payer_type: "CharitySubsidy",
              billing_type: charityAlias.billing_type || "calendar_based",
              billing_contact_name: draft?.contact_name || "Resident",
              billing_contact_phone: draft?.contact_phone,
              rate_type: "monthly",
              rate_amount: 0,
              pay_terms: payTermsStringFromDays(charityAlias?.payment_terms_days) ?? null,
              start_date: effectiveBillingStart,
              activation_mode: activationMode,
              is_imported: isImported,
              move_in_date_override: isImported ? moveInDate : undefined,
              status: "active",
              billing_active: true,
              // Charity is automation_enabled: false per spec — keep recurring off
              // so $0 invoices don't get generated. Operator converts to a paid
              // payer when income is established.
              recurring_enabled: charityAlias.automation_enabled === true,
              recurring_frequency: "monthly",
              next_invoice_date: charityNextInvoiceDate,
              is_primary: false,
              late_fee_enabled: false,
            });
            secondaryAuditPayload = {
              secondary_type: "charity",
              secondary_payer_alias: charityAlias.alias,
              secondary_payer_alias_id: charityAlias.id,
              secondary_rate_amount: 0,
              secondary_profile_id: secondaryProfile.id,
            };
          }
        } else if (secondaryType === "private_pay" && draft?.resident_portion_amount) {
          const privPayAlias = payerAliases.find(a => getCanonical(a) === PAYER_CANONICAL.PRIVATE_PAY_RESIDENT);
          secondaryAlias = privPayAlias;
          // The Resident's Portion profile can start billing on a date INDEPENDENT
          // of the program-funded primary (e.g. Kaiser starts 06/19 but the
          // resident's portion has its own start). The wizard now exposes an
          // always-visible start-date box for BOTH new_move_in and
          // existing_resident_import, so honor the entered date whenever it is
          // set, in either mode. Falls back to the primary effectiveBillingStart
          // when the operator left it blank (and for legacy in-flight drafts).
          const secondaryBillingStart = draft?.resident_portion_billing_start_date || effectiveBillingStart;
          let secondaryNextInvoiceDate = computeNextInvoiceDateFromStart(secondaryBillingStart, privPayAlias)
            || computeNextInvoiceDate(secondaryBillingStart, privPayAlias)
            || computeNextInvoiceDate(secondaryBillingStart, selectedAlias);
          // Same prepaid-import offset for the Resident's Portion (20th, forward).
          if (isImported && privPayAlias?.invoice_schedule === '20th_of_month') {
            secondaryNextInvoiceDate = prepaidImportAnchor(secondaryBillingStart) || secondaryNextInvoiceDate;
          }
          // Bed-lease residents: SSC never bills the Resident's Portion — it is
          // collected by the leasing home. Keep the profile for record so history
          // and reporting are intact, but force recurring off and clear the
          // next-invoice date so the recurring engine can't pick it up. The DB
          // trigger enforces the same rule server-side.
          const bedLeaseResidentPortion = resident?.placement_type === "bed_lease";
          secondaryProfile = await base44.entities.BillingProfile.create({
            resident_id: effectiveResidentId,
            payer_name: "Private Pay (Resident's Portion)",
            payer_alias_id: privPayAlias?.id || null,
            payer_type: "PrivatePay",
            billing_type: "private_pay",
            billing_contact_name: draft?.contact_name || "Resident",
            billing_contact_phone: draft?.contact_phone,
            rate_type: "monthly",
            rate_amount: draft.resident_portion_amount,
            pay_terms: payTermsStringFromDays(privPayAlias?.payment_terms_days) ?? null,
            start_date: secondaryBillingStart,
            activation_mode: activationMode,
            is_imported: isImported,
            move_in_date_override: isImported ? moveInDate : undefined,
            status: "active",
            billing_active: true,
            recurring_enabled: !bedLeaseResidentPortion,
            recurring_frequency: "monthly",
            next_invoice_date: bedLeaseResidentPortion ? null : secondaryNextInvoiceDate,
            is_primary: false,
            late_fee_enabled: privPayAlias?.late_fee_enabled || false,
            late_fee_amount: privPayAlias?.late_fee_amount || null,
            grace_period_days: privPayAlias?.late_fee_days || null,
          });
          secondaryAuditPayload = {
            secondary_type: "private_pay",
            secondary_payer_alias: privPayAlias?.alias || "Private Pay (Resident's Portion)",
            secondary_payer_alias_id: privPayAlias?.id || null,
            secondary_rate_amount: draft.resident_portion_amount,
            secondary_profile_id: secondaryProfile.id,
            secondary_billing_start_date: secondaryBillingStart,
            secondary_billing_start_overridden: secondaryBillingStart !== effectiveBillingStart,
          };
        }
      }

      // ─── Kaiser LOA Invoice ──────────────────────────────────────────────
      const isKaiser = aliasIsKaiser(selectedAlias);
      if (isKaiser && activationMode !== 'existing_resident_import') {
        // Skip Kaiser inline LOA Invoice 1 for existing-resident imports — billing
        // starts at the declared billing_start_date via recurringBillingRun, not at
        // historical move-in. Operator manually triggers Invoice 1 via the resident
        // detail page when ready to bill (same pattern as Sutter LOA imports).
        const existingKaiserInvoices = await base44.entities.AccountingInvoice.filter({
          billing_profile_id: billingProfile.id, status: { $nin: ['void'] },
        });
        if (existingKaiserInvoices.length === 0) {
          await base44.functions.invoke('generateKaiserLOAInvoice', { billing_profile_id: billingProfile.id, invoice_number: 1 });
        }
      } else if (isKaiser && activationMode === 'existing_resident_import') {
        // Audit the skip so the boundary decision is on the record.
        try {
          const performer = await resolveCurrentActor(base44).catch(() => null);
          await logBillingAudit({
            resident_id: effectiveResidentId,
            entity_type: "BillingProfile",
            entity_id: billingProfile.id,
            action: "created",
            performed_by: displayActor(performer),
            notes: "Kaiser LOA Invoice 1 skipped: existing_resident_import. Manual generation required when ready to bill from billing_start_date.",
            // Identity keys (profile_id, resident_id) intentionally omitted —
            // notes already names the entities and the audit row's entity_id
            // links the BillingProfile. Storing only the meaningful diff keeps
            // the rendered "Changed: ..." line readable.
            field_changes: JSON.stringify({
              activation_mode: activationMode,
              start_date: effectiveBillingStart,
              payer_alias: selectedAlias?.alias,
            }),
          });
        } catch (auditErr) {
          console.warn("[ActivationWizard] Kaiser-skip audit log failed (non-fatal):", auditErr?.message);
        }
      }

      // ─── Save PCP data to Resident ───────────────────────────────────────
      const residentUpdates = { pcp_status: draft?.pcp_choice || null };
      const resName = `${resident?.first_name} ${resident?.last_name}`;
      if (draft?.pcp_choice === "cheema") {
        residentUpdates.cheema_pcp = true;
        residentUpdates.cheema_appt_date = draft.cheema_appt_date || null;
        residentUpdates.cheema_appt_time = draft.cheema_appt_time || null;
      } else if (draft?.pcp_choice === "existing") {
        residentUpdates.cheema_pcp = false;
        residentUpdates.current_pcp_name = draft.current_pcp_name || null;
        residentUpdates.current_pcp_phone = draft.current_pcp_phone || null;
        residentUpdates.pcp_appointment_date = draft.pcp_appointment_date || null;
        residentUpdates.pcp_appointment_time = draft.pcp_appointment_time || null;
      } else if (draft?.pcp_choice === "override") {
        residentUpdates.cheema_pcp = false;
        residentUpdates.pcp_override_reason = draft.pcp_override_reason || null;
        residentUpdates.pcp_override_reason_category = draft.pcp_override_reason_category || null;
        residentUpdates.pcp_override_expires_at = draft.pcp_override_expires_at || null;
        residentUpdates.pcp_override_resolved_at = null;
        residentUpdates.pcp_override_by = resident?.created_by || "staff";
        residentUpdates.pcp_override_date = new Date().toISOString();
      } else if (draft?.pcp_choice === "unknown") {
        residentUpdates.pcp_status = "unknown";
      } else if (draft?.pcp_choice === PCP_STATUS_MEDICARE) {
        // Medicare: no PCP required. Optional chosen doctor only; no
        // appointment, bypass fields or alert. pcp_address is written only
        // once the column exists (select * returns the key).
        Object.assign(residentUpdates, medicarePcpUpdates(draft, {
          hasAddressColumn: Object.prototype.hasOwnProperty.call(resident || {}, "pcp_address"),
        }));
      }

      // P3.1 backstop: if the discharge-paperwork email was sent from this
      // wizard but the inline write in ActivationSteps.handleSend didn't
      // land for any reason (network blip, race with the Step5 advance),
      // recover the timestamp from draft so the cron's day-counter starts.
      if (draft?.mc_notification_sent_at && !resident?.discharge_paperwork_sent_at) {
        residentUpdates.discharge_paperwork_sent_at = draft.mc_notification_sent_at;
      }

      // D3 — Pre-stamp wrap-packet and SBA resolution for imported residents
      // already on MasterCare Long-Term. These residents were wrapped before
      // import, so they should never enter pending state, never show a
      // Submit Wrap Packet requirement, and never trigger the B.7 SBA
      // conversion-overdue ladder. Only set if not already populated.
      if (isMCLongTerm && draft?.activation_mode === 'existing_resident_import') {
        const nowTs = new Date().toISOString();
        if (!resident?.wrap_packet_resolved_at) {
          residentUpdates.wrap_packet_resolved_at = nowTs;
        }
        if (!resident?.sba_received_at) {
          residentUpdates.sba_received_at = nowTs;
        }
      }

      await base44.entities.Resident.update(effectiveResidentId, residentUpdates);

      // Fire PCP alerts. existing_resident_import "Already Cheema" / "Has
      // existing PCP" record current state and do not surface an
      // appointment-scheduled alert — only invoke firePCPAlert for the
      // override path (which raises the canonical pcp_override alert) and
      // the new-move-in scheduled paths.
      const isExistingImport = draft?.activation_mode === "existing_resident_import";
      if (draft?.pcp_choice === "override") {
        base44.functions.invoke('firePCPAlert', {
          pcp_choice: draft.pcp_choice, resident_id: effectiveResidentId, res_name: resName,
          pcp_override_reason: draft.pcp_override_reason,
        }).catch(err => console.error("PCP alert failed:", err));
      } else if (!isExistingImport && (draft?.pcp_choice === "cheema" || draft?.pcp_choice === "existing")) {
        base44.functions.invoke('firePCPAlert', {
          pcp_choice: draft.pcp_choice, resident_id: effectiveResidentId, res_name: resName,
          cheema_appt_date: draft.cheema_appt_date, cheema_appt_time: draft.cheema_appt_time,
          pcp_appointment_date: draft.pcp_appointment_date, pcp_appointment_time: draft.pcp_appointment_time,
          current_pcp_name: draft.current_pcp_name,
        }).catch(err => console.error("PCP alert failed:", err));
      } else if (draft?.pcp_choice === PCP_STATUS_MEDICARE) {
        // No alert for Medicare. Close a stale bypass alert if one is open.
        await resolveOverrideAlertsForMedicare(base44, effectiveResidentId, "PCP status set to Medicare - No PCP required via activation wizard");
      } else if (draft?.pcp_choice === "unknown") {
        // existing_resident_import path with no known PCP — raise pcp_unknown_at_import.
        try {
          await base44.entities.SystemAlert.create({
            alert_domain: 'compliance',
            alert_type: 'pcp_unknown_at_import',
            severity: 'warning',
            assigned_role: 'resident_services_coordinator',
            notify_roles: ['resident_services_coordinator'],
            resident_id: effectiveResidentId,
            triggered_at: new Date().toISOString(),
            triggered_by_action: 'activation_wizard',
            context_key: `pcp_unknown_${effectiveResidentId}`,
            title: `PCP status unknown — ${resName}`,
            description: 'Resident imported without PCP status determined. Investigate and update.',
            action_url: `/residents/${effectiveResidentId}?tab=transportation`,
            escalation_status: 'none',
          });
        } catch (err) {
          console.warn("[ActivationWizard] pcp_unknown_at_import create failed (non-blocking):", err);
        }
      }

      // ─── Save uploaded documents ─────────────────────────────────────────
      // Persisted idempotently (by document_type + file_url) so this save and the
      // Summary-step "Send Wrap Packet" button — which may persist the wrap docs
      // first — never create duplicate rows, in whichever order they run.
      const docMappings = [
        { key: 'loa_letter', label: 'LOA — Letter of Agreement from Provider', type: 'loa' },
        { key: 'lic602', label: "LIC 602 — Physician's Report", type: 'lic_602' },
        { key: 'rate_justification', label: 'Rate Justification Letter', type: 'rate_justification' },
        { key: 'mc_scorecard', label: 'MasterCare Scorecard', type: 'mc_scorecard' },
        { key: 'discharge_paperwork', label: 'Discharge Paperwork', type: 'discharge_paperwork' },
        { key: 'proof_income', label: 'Proof of Income / Charity Letter', type: 'poi_charity_letter' },
        { key: 'existing_sba', label: 'Existing SBA', type: 'sba' },
        { key: 'updated_poi', label: 'Updated POI', type: 'poi_charity_letter' },
        { key: 'admissions_agreement', label: 'Admissions Agreement + Addendum + House Rules', type: 'form_604' },
        { key: 'payee_form', label: 'Payee / AutoPay Authorization Form', type: 'payee_form' },
      ];
      const standardDocsToSave = docMappings
        .filter(doc => !!draft?.[`${doc.key}_url`])
        .map(doc => ({
          document_type: doc.type,
          document_name: draft?.[`${doc.key}_filename`] || doc.label,
          file_url: draft[`${doc.key}_url`],
          uploaded_at: draft?.[`${doc.key}_uploaded_at`] || new Date().toISOString(),
        }));

      // Additional Documents (wrap packet supplements). Each entry already has a
      // file_url + uploaded_at (set by the picker) and a user-entered description
      // (document_name). Saved as document_type:'wrap_packet_other' so
      // submitWrapPacket attaches them alongside the 5 standard docs — same enum
      // the post-activation "Add Other Document" dialog uses.
      const additionalDocsToSave = (Array.isArray(draft?.additional_documents) ? draft.additional_documents : [])
        .filter(d => !!d?.file_url && !!d?.document_name?.trim())
        .map(d => ({
          document_type: 'wrap_packet_other',
          document_name: d.document_name.trim(),
          file_url: d.file_url,
          uploaded_at: d.uploaded_at || new Date().toISOString(),
        }));

      await persistResidentDocsIdempotent(effectiveResidentId, [...standardDocsToSave, ...additionalDocsToSave]);

      localStorage.removeItem(`wizard_draft_${residentId}`);

      // ─── POST-ACTIVATION VERIFICATION ───────────────────────────────────
      // Verify the PRIMARY profile we just created/updated by its known ID.
      // The previous implementation filtered by {resident_id, status:"active"}
      // and read verifyProfiles[0], which could surface the secondary
      // Charity/Subsidy profile (created after the primary, sorted -created_date
      // first by Base44 default). Charity is non-billable by design
      // (recurring_enabled=false) so that check would fire a false "Billing
      // Profile Incomplete" toast on a perfectly valid activation.
      const primaryProfile = await base44.entities.BillingProfile.get(billingProfile.id);

      if (!primaryProfile) {
        await base44.functions.invoke('auditActivationFailure', {
          resident_id: effectiveResidentId,
          resident_name: `${resident?.first_name} ${resident?.last_name}`,
          payer_alias: selectedAlias?.alias,
          error_type: 'no_billing_profile_created',
        }).catch(err => console.error("Audit function failed:", err));
        toast({ title: "⚠️ Critical: Activation Incomplete", description: "Billing profile failed to create. System audit triggered. Contact billing admin.", variant: "destructive" });
        return;
      }

      // Only billable aliases must have recurring_enabled + next_invoice_date.
      // Non-billable aliases (Charity/Subsidy and any manual_only/$0-rate alias)
      // intentionally have no recurring config and are skipped by
      // recurringBillingRun — they don't need to clear this check.
      if (isBillableAlias(selectedAlias, primaryProfile) && (!primaryProfile.recurring_enabled || !primaryProfile.next_invoice_date)) {
        const missingFields = [
          !primaryProfile.recurring_enabled && "recurring_enabled",
          !primaryProfile.next_invoice_date && "next_invoice_date",
        ].filter(Boolean).join(", ");
        await base44.functions.invoke('auditActivationFailure', {
          resident_id: effectiveResidentId,
          resident_name: `${resident?.first_name} ${resident?.last_name}`,
          payer_alias: selectedAlias?.alias,
          error_type: 'incomplete_profile_config',
          profile_id: primaryProfile.id,
        }).catch(err => console.error("Audit function failed:", err));
        toast({
          title: "⚠️ Billing Profile Incomplete",
          description: `Primary profile (${selectedAlias?.alias}) is missing required recurring fields: ${missingFields}. System audit triggered.`,
          variant: "destructive",
        });
        return;
      }

      // ─── SENTINEL: Mark billing setup as complete ────────────────────────
      // This triggers the catch-up invoice automation via UPDATE event.
      // CRITICAL: go_live_date (the catch-up function's distributed lock) MUST be cleared
      // in the SAME update call as billing_setup_complete — two separate writes would let
      // the automation fire between them and see the stale lock, silently skipping invoice generation.
      await base44.entities.BillingProfile.update(primaryProfile.id, {
        go_live_date: null,
        billing_setup_complete: true,
      });

      // ─── Fire the catch-up automation (Supabase Edge Function) ────────────
      // Replaces the Base44 entity-hook that used to fire on this sentinel
      // UPDATE. The Edge Function loads the profile by id, generates any
      // admission catch-up invoice(s), and stamps go_live_date. Wrapped so a
      // failure here is non-fatal to activation — the sweepMissedAdmissionInvoices
      // backstop (when ported) and a NULL go_live_date both surface the miss.
      try {
        await base44.functions.invoke('triggerCatchUpOnProfileCreate', {
          profile_id: primaryProfile.id,
        });
      } catch (catchUpErr) {
        console.warn("[ActivationWizard] triggerCatchUpOnProfileCreate invoke failed (non-fatal):", catchUpErr?.message);
      }

      // ─── Secondary profile: SAME full treatment as the primary ───────────
      // (Richard Shields fix.) Previously the secondary was created with status/
      // billing_active/recurring fields but NEVER got billing_setup_complete=true,
      // its go_live_date cleared, or the catch-up trigger fired — so it didn't
      // appear in the Generate Invoice dropdown and never produced catch-up
      // invoices. Mirror the primary's sentinel + catch-up exactly. Done AFTER
      // the primary's catch-up fires so the primary profile is fully live first
      // (triggerCatchUpOnProfileCreate raises an alert if a Resident's-Portion
      // profile is seen without a primary). Non-fatal: the primary is already
      // activated, so secondary issues warn but never abort the flow.
      if (secondaryProfile) {
        try {
          const verifiedSecondary = await base44.entities.BillingProfile.get(secondaryProfile.id);
          if (!verifiedSecondary) {
            console.warn("[ActivationWizard] Secondary profile not found post-create:", secondaryProfile.id);
            await base44.functions.invoke('auditActivationFailure', {
              resident_id: effectiveResidentId,
              resident_name: `${resident?.first_name} ${resident?.last_name}`,
              payer_alias: secondaryAuditPayload?.secondary_payer_alias,
              error_type: 'no_secondary_billing_profile_created',
            }).catch(err => console.error("Audit function failed:", err));
          } else {
            // Billable secondaries (Private Pay Resident's Portion) MUST have
            // recurring_enabled + next_invoice_date. Non-billable Charity/Subsidy
            // is skipped by recurringBillingRun and is exempt — same rule as the
            // primary's post-create check.
            if (isBillableAlias(secondaryAlias, verifiedSecondary) && (!verifiedSecondary.recurring_enabled || !verifiedSecondary.next_invoice_date)) {
              const missingSecondary = [
                !verifiedSecondary.recurring_enabled && "recurring_enabled",
                !verifiedSecondary.next_invoice_date && "next_invoice_date",
              ].filter(Boolean).join(", ");
              await base44.functions.invoke('auditActivationFailure', {
                resident_id: effectiveResidentId,
                resident_name: `${resident?.first_name} ${resident?.last_name}`,
                payer_alias: secondaryAuditPayload?.secondary_payer_alias,
                error_type: 'incomplete_secondary_profile_config',
                profile_id: secondaryProfile.id,
              }).catch(err => console.error("Audit function failed:", err));
              toast({
                title: "⚠️ Secondary Profile Incomplete",
                description: `Secondary profile (${secondaryAuditPayload?.secondary_payer_alias}) is missing required recurring fields: ${missingSecondary}. Primary was activated; review the secondary in the resident's billing tab.`,
                variant: "destructive",
              });
            }
            // Sentinel: clear go_live_date and set billing_setup_complete in the
            // SAME write (matches the primary — avoids the lock-race that would
            // let the catch-up see a stale go_live_date and skip generation).
            await base44.entities.BillingProfile.update(secondaryProfile.id, {
              go_live_date: null,
              billing_setup_complete: true,
            });
            // Fire the catch-up trigger identically to the primary.
            try {
              await base44.functions.invoke('triggerCatchUpOnProfileCreate', {
                profile_id: secondaryProfile.id,
              });
            } catch (secCatchUpErr) {
              console.warn("[ActivationWizard] secondary triggerCatchUpOnProfileCreate invoke failed (non-fatal):", secCatchUpErr?.message);
            }
          }
        } catch (secErr) {
          console.warn("[ActivationWizard] Secondary profile finalization failed (non-fatal — primary already activated):", secErr?.message);
        }
      }

      // ─── Audit log: record activation mode + dates for compliance/forensics ──
      // BillingAuditLog.action enum is constrained to:
      //   ["created","edited","voided","deleted","paid","credit_memo","status_change","resent"].
      // We use "created" (the closest in-enum value); activation-specific context lives
      // in `notes` and `field_changes`. For an existing_resident_import, this entry is
      // the official record explaining why no invoices exist between move_in_date and
      // billing_start_date.
      try {
        const performer = await resolveCurrentActor(base44).catch(() => null);
        await logBillingAudit({
          resident_id: effectiveResidentId,
          entity_type: "BillingProfile",
          entity_id: primaryProfile.id,
          action: "created",
          performed_by: displayActor(performer),
          notes: `Activation Wizard: ${activationMode === 'existing_resident_import' ? 'Existing resident import' : 'New move-in'} | move_in_date=${moveInDate} | billing_start_date=${effectiveBillingStart} | payer=${selectedAlias?.alias}${secondaryAuditPayload ? ` | secondary=${secondaryAuditPayload.secondary_payer_alias} ($${secondaryAuditPayload.secondary_rate_amount}/mo)` : ''}`,
          // Drop payer_alias_id — payer_alias already carries the human name
          // and the raw UUID would render as "payer: <uuid>" if unresolved.
          field_changes: JSON.stringify({
            activation_mode: activationMode,
            move_in_date: moveInDate,
            billing_start_date: effectiveBillingStart,
            payer_alias: selectedAlias?.alias,
            ...(secondaryAuditPayload || {}),
          }),
        });
      } catch (auditErr) {
        console.warn("[ActivationWizard] BillingAuditLog write failed (non-fatal):", auditErr?.message);
      }

      // ─── Fire verify-new-resident alerts (accounting + RSC) ──────────────
      // Inline trigger: BillingProfile has been created/updated for this
      // resident via the wizard. Fires for BOTH activation_mode values
      // (new_move_in and existing_resident_import). Wrapped in try/catch so
      // a SystemAlert failure does NOT break the activation flow — the cron
      // backstop in runBillingAlertSweep (verify_new_resident_sweep) will
      // catch any missing alerts within 24h.
      try {
        const residentName = `${resident?.first_name || ""} ${resident?.last_name || ""}`.trim() || "resident";
        const nowIso = new Date().toISOString();
        await base44.entities.SystemAlert.create({
          alert_type: 'accountant_verify_new_resident_billing',
          alert_domain: 'billing_setup',
          assigned_role: 'accounting_manager',
          severity: 'warning',
          escalation_status: 'none',
          context_key: `verify_new_resident_billing_${effectiveResidentId}`,
          triggered_by_action: 'activation_wizard',
          triggered_at: nowIso,
          title: `Verify billing setup — ${residentName}`,
          description: 'New resident activated. Verify (1) billing profile set up correctly for the payer alias, (2) first invoice generated correctly, (3) recurring billing is enabled.',
          resident_id: effectiveResidentId,
          action_url: `/residents/${effectiveResidentId}?tab=billing`,
        });
        await base44.entities.SystemAlert.create({
          alert_type: 'rsc_verify_new_resident_setup',
          alert_domain: 'compliance',
          assigned_role: 'resident_services_coordinator',
          severity: 'warning',
          escalation_status: 'none',
          context_key: `verify_new_resident_setup_${effectiveResidentId}`,
          triggered_by_action: 'activation_wizard',
          triggered_at: nowIso,
          title: `Verify resident setup — ${residentName}`,
          description: 'New resident activated. Verify resident setup is complete — assignment, insurance, LIC 602, PCP scheduling.',
          resident_id: effectiveResidentId,
          action_url: `/residents/${effectiveResidentId}?tab=compliance`,
        });
      } catch (alertErr) {
        console.warn("[ActivationWizard] Verify alert creation failed (non-blocking):", alertErr);
      }

      // ─── Recompute activation_score immediately (Day-0 accuracy) ─────────
      // Without this, the Pipeline / PendingActivations UI would show the
      // stale pre-wizard score until the next 6h sweep. We feed the same
      // canonical formula that the sweep + backfill use; wrap packet and
      // assessment usually aren't done yet, so the typical Day-0 result is
      // 50-65 depending on auth applicability and whether a billing contact
      // was added. Non-blocking — the sweep will heal anything we miss.
      try {
        const activeProfiles = await base44.entities.BillingProfile.filter({ resident_id: effectiveResidentId, status: 'active' });
        // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
        const nowStr = new Date().toISOString().split('T')[0];
        // Wrap-packet applicability is decided by the selected payer alias —
        // already in scope. Mirror src/lib/wrapPacket.js isMCWrapPacketResident.
        const requiresWrapPacket = aliasIsMCRecup(selectedAlias) || aliasIsMCLongTerm(selectedAlias);
        const { score } = computeActivationScore({
          profiles: activeProfiles || [],
          requiresWrapPacket,
          wrapPacketSubmitted: resident?.wrap_packet_submitted === true,
          nowStr,
        });
        await base44.entities.Resident.update(effectiveResidentId, { activation_score: score });
      } catch (scoreErr) {
        console.warn("[ActivationWizard] activation_score recompute failed (non-blocking — sweep will heal):", scoreErr);
      }

      navigate(`/residents/${effectiveResidentId}`);
      toast({ title: "✓ Resident activated successfully" });
    } catch (err) {
      console.error("[ActivationWizard] handleActivate error:", err);
      await base44.functions.invoke('auditActivationFailure', {
        resident_id: effectiveResidentId,
        resident_name: `${resident?.first_name} ${resident?.last_name}`,
        payer_alias: selectedAlias?.alias,
        error_type: 'exception_thrown',
        error_message: err.message,
        error_stack: err.stack?.slice(0, 500),
      }).catch(auditErr => console.error("Audit function failed:", auditErr));
      toast({ title: "Activation Failed", description: err.message || "An unexpected error occurred. System audit triggered.", variant: "destructive" });
    }
  };

  const confirmBackToPipeline = async () => {
    base44.functions.invoke('fireActivationIncompleteAlert', {
      resident_id: residentId,
      resident_name: `${resident?.first_name} ${resident?.last_name}`,
    }).catch(err => console.error("Alert failed:", err));
    navigate("/pipeline");
  };

  return (
    <div className="min-h-screen bg-background">
      <PageHeader
        title="Activate Resident"
        description={resident ? `${resident.first_name} ${resident.last_name}` : "Loading..."}
      >
        <Link to="/pipeline" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition">
          <ChevronLeft className="w-4 h-4" />Back to Pipeline
        </Link>
      </PageHeader>

      <div className="max-w-3xl mx-auto p-6 space-y-6">
        {/* Step Indicator */}
        <div className="flex gap-2">
          {(isMCRecup ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5]).map((step, idx) => (
            <button
              key={step}
              onClick={() => setCurrentStep(step)}
              className={`flex-1 py-2 rounded font-semibold text-xs transition ${currentStep === step ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/80"}`}
            >
              {idx + 1}
            </button>
          ))}
        </div>

        {/* Step Content */}
        <Card>
          <CardHeader>
            <CardTitle>
              {currentStep === 1 && "Confirm Placement Details"}
              {currentStep === 2 && "Billing Setup"}
              {currentStep === 3 && "Billing Contact & Responsible Party"}
              {currentStep === 4 && (isMCRecup ? "MasterCare Notification" : "Move-In Documents")}
              {currentStep === 5 && (isMCRecup ? "Move-In Documents" : "Activation Summary")}
              {currentStep === 6 && isMCRecup && "Activation Summary"}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            {currentStep === 1 && (
              <Step1PlacementDetails resident={resident} assignment={assignment} room={room} facility={facility} bed={bed} inPersonAssessment={inPersonAssessment} onNeedConvert={() => setConvertDialogOpen(true)} />
            )}
            {currentStep === 2 && (
              <Step2BillingSetup residentId={residentId} moveInDate={moveInDate} inPersonAssessment={inPersonAssessment} draft={draft} onDraftChange={handleDraftChange} payerAliases={payerAliases} resident={resident} showErrors={showStep2Errors} />
            )}
            {currentStep === 3 && (
              <Step3BillingContact draft={draft} onDraftChange={handleDraftChange} inPersonAssessment={inPersonAssessment} selectedAlias={selectedAlias} />
            )}
            {currentStep === 4 && isMCRecup && (
              <Step5AMCNotification draft={draft} onDraftChange={handleDraftChange} facility={facility} careHome={careHome} resident={resident} moveInDate={moveInDate} setCurrentStep={setCurrentStep} currentStep={currentStep} selectedAlias={selectedAlias} />
            )}
            {currentStep === 4 && !isMCRecup && (
              <Step5BDocuments resident={resident} draft={draft} onDraftChange={handleDraftChange} selectedAlias={selectedAlias} showErrors={showStep5Errors} residentId={effectiveResidentId || residentId} />
            )}
            {currentStep === 5 && isMCRecup && (
              <Step5BDocuments resident={resident} draft={draft} onDraftChange={handleDraftChange} selectedAlias={selectedAlias} showErrors={showStep5Errors} residentId={effectiveResidentId || residentId} />
            )}
            {currentStep === 5 && !isMCRecup && (
              <Step6Summary resident={resident} facility={facility} selectedAlias={selectedAlias} draft={draft} moveInDate={moveInDate} />
            )}
            {currentStep === 6 && isMCRecup && (
              <Step6Summary resident={resident} facility={facility} selectedAlias={selectedAlias} draft={draft} moveInDate={moveInDate} />
            )}
          </CardContent>
        </Card>

        {/* Navigation */}
        <div className="flex gap-3 justify-between">
          <Button variant="outline" onClick={() => setBackConfirm(true)}>Back to Pipeline</Button>
          <div className="flex gap-3">
            {currentStep > 1 && (
              <Button variant="outline" onClick={() => setCurrentStep(currentStep - 1)}>Previous</Button>
            )}
            {(isMCRecup ? currentStep < 6 : currentStep < 5) && (
              <Button
                onClick={() => {
                  // Step 2 validation — MC payers require CIN
                  if (currentStep === 2) {
                    // Medi-Cal/CIN is required for MC payers on NEW move-ins only.
                    // existing_resident_import skips this gate — many imported
                    // residents have lived with us for years and the CIN is
                    // not always on file.
                    if ((isMCRecup || isMCLongTerm) && draft?.activation_mode !== 'existing_resident_import' && !draft?.cin_number?.trim()) {
                      toast({ title: "Medi-Cal/CIN Number Required", description: "MasterCare Recuperative and Long-Term require a Medi-Cal/CIN number.", variant: "destructive" });
                      return;
                    }
                    // Authorization window. Payers that authorize a fixed period
                    // (ILS / ASC / CalAIM / Alta / Kaiser / Sutter / MC
                    // Recuperative) stop paying the day it lapses, so the dates
                    // are captured here rather than discovered on a rejected
                    // invoice. The same validator gates the billing-profile
                    // editor — see src/lib/authorizationPolicy.js.
                    const authErrors = validateAuthorizationDates(
                      draft || {},
                      authorizationPolicy(selectedAlias),
                    );
                    if (Object.keys(authErrors).length > 0) {
                      setShowStep2Errors(true);
                      toast({
                        title: "Authorization dates required",
                        description: Object.values(authErrors).join(" "),
                        variant: "destructive",
                      });
                      return;
                    }
                    setShowStep2Errors(false);
                  }
                  // Step documents validation
                  if ((isMCRecup && currentStep === 5) || (!isMCRecup && currentStep === 4)) {
                    // Deposit acknowledgment is only required for NEW move-ins.
                    // existing_resident_import skips it — the resident already
                    // lives with us and no new deposit is collected.
                    if (aliasIsPrivatePay(selectedAlias) && draft?.activation_mode !== 'existing_resident_import' && !draft?.deposit_collected) { setShowDepositDialog(true); return; }
                    if ((aliasIsKaiser(selectedAlias) || aliasIsSutter(selectedAlias)) && !draft?.transition_plan_approved) { setShowStep5Errors(true); return; }
                    const payeeOk = !!draft?.payee_method;
                    const pcpOk = !!draft?.pcp_choice;
                    const pcpFieldsOk = (() => {
                      // Cheema/PCP appointment date+time are OPTIONAL in both
                      // new_move_in and existing_resident_import modes — the
                      // resident may already be a Cheema patient with no known
                      // next appointment, or the date may simply be unknown at
                      // the time of activation. Operators can still fill them
                      // in when available, and they persist to the Resident
                      // record either way.
                      if (draft?.pcp_choice === "cheema") return true;
                      if (draft?.pcp_choice === "existing") return !!draft?.current_pcp_name?.trim() && !!draft?.current_pcp_phone?.trim();
                      // P2.5b: bypass requires a categorical reason ONLY. Notes
                      // (pcp_override_reason) are optional and the expiration
                      // date is optional (blank = permanent bypass).
                      if (draft?.pcp_choice === "override") return !!draft?.pcp_override_reason_category;
                      return true;
                    })();
                    if (!payeeOk || !pcpOk || !pcpFieldsOk) { setShowStep5Errors(true); return; }
                    setShowStep5Errors(false);
                  }
                  setCurrentStep(currentStep + 1);
                }}
                className="bg-primary hover:bg-primary/90"
              >
                Next
              </Button>
            )}
            {(isMCRecup ? currentStep === 6 : currentStep === 5) && (
              <Button onClick={handleActivate} className="bg-green-600 hover:bg-green-700">Activate Resident</Button>
            )}
          </div>
        </div>
      </div>

      {/* Back Confirmation Dialog */}
      <Dialog open={backConfirm} onOpenChange={setBackConfirm}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Exit Wizard?</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Are you sure? Your billing setup is incomplete. Progress will be saved.</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBackConfirm(false)}>Continue Activation</Button>
            <Button variant="destructive" onClick={confirmBackToPipeline}>Exit to Pipeline</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Convert to Resident Dialog */}
      <ConvertToResidentDialog
        open={convertDialogOpen}
        onOpenChange={(open) => { setConvertDialogOpen(open); if (!open) qc.invalidateQueries({ queryKey: ["assignment", effectiveResidentId] }); }}
        lead={resident ? { first_name: resident.first_name, last_name: resident.last_name, date_of_birth: resident.date_of_birth, gender: resident.gender, care_level: resolvedLead?.care_level || "medium", id: resolvedLead?.id || residentId, converted_resident_id: resident.id } : null}
      />

      {/* Deposit Blocking Dialog */}
      <Dialog open={showDepositDialog} onOpenChange={setShowDepositDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="w-5 h-5" />Deposit Required
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-foreground">Collecting the $500 deposit is not optional. Please collect this deposit before the resident moves in.</p>
          <DialogFooter>
            <Button onClick={() => setShowDepositDialog(false)}>Go Back &amp; Collect Deposit</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
// ─── Default export wraps the body in an ErrorBoundary that, on catch,
// removes the wizard_draft_<residentId> key from localStorage so the bad
// value can't re-poison the next mount. See src/components/ui/ErrorBoundary.jsx.
export default function ActivationWizard() {
  const { residentId } = useParams();
  return (
    <ErrorBoundary clearStorageKey={`wizard_draft_${residentId}`}>
      <ActivationWizardBody />
    </ErrorBoundary>
  );
}
