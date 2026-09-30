import React, { useState, useMemo, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Building2 } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { ArrowLeftRight } from "lucide-react";
import IntercompanyTransferDialog from "./IntercompanyTransferDialog";
import SetUpAutopayButton from "./SetUpAutopayButton";
import BillingFlagsSection from "./BillingFlagsSection";
import BillingProfileSection from "./BillingProfileSection";
import InvoiceList from "./InvoiceList";
import PaymentHistory from "./PaymentHistory.jsx";
import StatementsTab from "./StatementsTab";
import BillingAuditTrail from "./BillingAuditTrail";
import RecoupDaysPanel from "./RecoupDaysPanel";
import HoldHistory from "./HoldHistory.jsx";
import WrapPacketSection from "./WrapPacketSection";
import SbaStatusSection from "./SbaStatusSection";
import ResidentIncomeSection from "./ResidentIncomeSection";
import IncomeSetupSection from "./IncomeSetupSection";
import DischargePendingBanner from "./DischargePendingBanner";
import BedLeasePrivatePayBanner from "./BedLeasePrivatePayBanner";
import ResidentCollectionsTab from "./ResidentCollectionsTab";
import BillingActivityTab from "./BillingActivityTab";
import PniTab from "./PniTab";
import VerifyNewResidentBanner from "@/components/alerts/VerifyNewResidentBanner";
import IntakeChecklistSection from "@/components/compliance/IntakeChecklistSection";
import { format, parseISO } from "date-fns";
import { Calendar, CreditCard, FileText, History, Activity } from "lucide-react";
import { isMCWrapPacketResident } from "@/lib/wrapPacket";
import { isMCRecup, getPrimaryProfile } from "@/lib/payerCanonical";
import { computeIntakeChecklist } from "@/lib/computeIntakeChecklist";

export default function ResidentBillingTab({ resident, focusSubTab, onFocusSubTabHandled }) {
  const residentId = resident?.id;
  const qc = useQueryClient();
  // ?sub deep-links a billing sub-view (e.g. ?sub=invoices). Initialize from it
  // on mount, defaulting to "profiles" when absent. Display-only — this only
  // chooses which existing sub-tab is initially visible.
  const [searchParams] = useSearchParams();
  const subParam = searchParams.get("sub");
  // ?focus=<checklist key> opens one editor inside the Billing Profiles
  // sub-tab. It is the same mechanism the billing checklist uses; the query
  // param exists so a link from elsewhere in the app can land on the field it
  // is asking about — an auth_renewal task's "Enter new authorization dates"
  // button is the first caller (?focus=authorization).
  const focusParam = searchParams.get("focus");
  const [activeTab, setActiveTab] = useState(() => searchParams.get("sub") || "profiles");
  // Billing-checklist item click → jump to the Billing Profiles sub-tab and tell
  // BillingProfileSection which editor to open/scroll to.
  const [focusTarget, setFocusTarget] = useState(null);
  const handleBillingItemAction = (key) => () => {
    setActiveTab("profiles");
    setFocusTarget(key);
  };
  // Parent-driven sub-tab focus (e.g. the active-hold banner's "View hold
  // history" → "holds"). focusSubTab carries a nonce, so a fresh object
  // identity on every request re-fires this effect even when the caller asks
  // for the same sub-tab after the user has navigated elsewhere. We report the
  // focus as handled so the parent can clear it — mirroring the focusTarget /
  // onFocusHandled reset above, which keeps a stale request from re-forcing the
  // sub-tab on a later remount (Radix unmounts inactive tab content).
  useEffect(() => {
    if (focusSubTab?.tab) {
      setActiveTab(focusSubTab.tab);
      onFocusSubTabHandled?.();
    }
  }, [focusSubTab, onFocusSubTabHandled]);
  // Keep the visible sub-tab in sync with ?sub so deep-links / assistant
  // co-navigation select the right sub-view even when this component is already
  // mounted (the initializer above only runs once). No-op when ?sub is absent,
  // so manual sub-tab clicks and the parent focus mechanism are unaffected.
  useEffect(() => {
    if (subParam) setActiveTab(subParam);
  }, [subParam]);
  // Consume ?focus once per value. BillingProfileSection clears focusTarget
  // through onFocusHandled after acting on it, so this must not re-fire on
  // every render — hence the effect keys on focusParam alone.
  useEffect(() => {
    if (!focusParam) return;
    setActiveTab("profiles");
    setFocusTarget(focusParam);
  }, [focusParam]);
  const [ictOpen, setIctOpen] = useState(false);
  const [pendingLogInvoice, setPendingLogInvoice] = useState(null);
  const [pendingPTPInvoice, setPendingPTPInvoice] = useState(null);
  // Global payer + facility filters — shared across Invoices, Activity, Collections tabs
  const [payerFilter, setPayerFilter] = useState("all");
  const [facilityFilter, setFacilityFilter] = useState("all");

  const { data: holdEvents = [] } = useQuery({
    queryKey: ["hold-events", residentId],
    queryFn: () => base44.entities.ResidentHoldEvent.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 30000,
  });

  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 30000,
  });

  const { data: allFacilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    staleTime: 60000,
  });

  // facility id → facility record
  const facilityMap = useMemo(
    () => Object.fromEntries(allFacilities.map(f => [f.id, f])),
    [allFacilities]
  );

  // Fetch aliases so we can resolve payer names from IDs (avoids UUID showing in filter)
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
    staleTime: 60000,
  });

  // Build payer options from billing profiles.
  // Label resolution priority: payer_name → alias.alias (resolved from payer_alias_id) → never UUID
  const payerOptions = useMemo(() => {
    const seen = new Set();
    const options = [];
    for (const p of profiles) {
      const key = p.payer_alias_id || p.payer_name;
      // Resolve label: use payer_name first, then look up alias by ID, never fall back to raw UUID
      const resolvedAlias = p.payer_alias_id
        ? payerAliases.find(a => a.id === p.payer_alias_id)
        : null;
      const label = p.payer_name || resolvedAlias?.alias || null;
      if (key && label && !seen.has(key)) {
        seen.add(key);
        options.push({ id: key, label });
      }
    }
    return options;
  }, [profiles, payerAliases]);

  // facilityOptions — derived from the invoices query in InvoiceList (shared cache key)
  // We compute them here so all tabs share the same options list
  // We rely on the cached invoice data rather than fetching again
  const { data: invoicesForFacilityOptions = [] } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 100),
    enabled: !!residentId,
    staleTime: 30000,
  });

  const facilityOptions = useMemo(() => {
    const seen = new Set();
    const opts = [];
    for (const inv of invoicesForFacilityOptions) {
      if (inv.facility_id && !seen.has(inv.facility_id)) {
        seen.add(inv.facility_id);
        const fac = facilityMap[inv.facility_id];
        if (fac) {
          const label = fac.home_number ? `#${fac.home_number} ${fac.name}` : fac.name;
          opts.push({ id: inv.facility_id, label });
        }
      }
    }
    return opts;
  }, [invoicesForFacilityOptions, facilityMap]);

  // Resolve the primary profile with the SAME canonical helper the intake
  // engine (computeIntakeChecklist) uses — getPrimaryProfile excludes
  // secondary-payer aliases (Private Pay Resident's Portion / Charity), so the
  // tab's primaryAlias / isMCWrapPacket match the engine's wrap applicability by
  // construction. The old naive `find(is_primary && active) || find(active)`
  // could surface a secondary profile and hide the WrapPacketSection.
  const primaryProfile = getPrimaryProfile(profiles, payerAliases);
  const recoupProfiles = profiles.filter(p => p.billing_type === "recuperative" && p.status === "active");

  // Show Wrap Packet section for any MasterCare resident (Recuperative OR
  // Long-Term). Long-Term residents may still need the checklist visible for
  // historical / already-wrapped review; the suppress-submit branch inside
  // WrapPacketSection handles the "no live submission needed" case.
  const primaryAlias = primaryProfile?.payer_alias_id
    ? payerAliases.find(a => a.id === primaryProfile.payer_alias_id)
    : null;
  const isMCWrapPacket = isMCWrapPacketResident(primaryAlias);
  // Legacy boolean — still referenced below for non-wrap-packet UI gates.
  // Source of truth is the payer alias canonical (resolved by payer_alias_id
  // above), NOT denormalized payer_name / canonical substring matching.
  const isMCRecuperative = isMCRecup(primaryAlias);

  // Billing-checklist completion for this resident — same engine the
  // IntakeChecklistSection on this tab uses. Gates the accounting verify action.
  const billingTrack = computeIntakeChecklist({ resident, profiles, aliases: payerAliases, insurancePolicies: [] }).billing;
  const allBillingDone = billingTrack.applicableCount > 0 && billingTrack.doneCount === billingTrack.applicableCount;
  const openBillingItems = billingTrack.items.filter(i => i.applicable && !i.done).map(i => i.label);

  // Active hold = hold_start set and no hold_end (status === "active")
  const activeHold = holdEvents.find(h => h.status === "active");

  // Derive billing hold impact from payer alias hold_adjustment_type (display only)
  const billingStatusInfo = useMemo(() => {
    if (!primaryProfile) return { label: "Not Set Up", color: "text-muted-foreground" };
    if (primaryProfile.billing_active === false) return { label: "Pending Go-Live", color: "text-amber-600" };
    if (primaryProfile.status === "paused") return { label: "Paused", color: "text-amber-600" };
    if (primaryProfile.status !== "active") return { label: "Inactive", color: "text-muted-foreground" };

    if (!activeHold) return { label: "Active", color: "text-emerald-600" };

    // Determine hold adjustment behavior from the primary profile's payer alias
    const alias = payerAliases.find(a => a.id === primaryProfile.payer_alias_id);
    const holdAdjType = alias?.hold_adjustment_type || "none";

    if (holdAdjType === "none") {
      // Billing never pauses regardless of hold
      return { label: "Active — On Hold", color: "text-amber-600" };
    }

    if (holdAdjType === "recuperative_rules") {
      // First 24h billed, then $0 — check if we're past 24h
      const holdStart = new Date(activeHold.hold_start);
      const hoursOut = (Date.now() - holdStart.getTime()) / (1000 * 60 * 60);
      if (hoursOut <= 24) {
        return { label: "Active — On Hold", color: "text-amber-600" };
      }
      return { label: "On Hold", color: "text-red-600" };
    }

    if (holdAdjType === "long_term_rules") {
      // Billing reduces then pauses after 31 days
      const holdStart = new Date(activeHold.hold_start);
      const daysOut = (Date.now() - holdStart.getTime()) / (1000 * 60 * 60 * 24);
      if (daysOut <= 15) {
        return { label: "Active — On Hold", color: "text-amber-600" };
      }
      return { label: "On Hold", color: "text-red-600" };
    }

    // hospitalization_only or manual_override — show On Hold
    return { label: "On Hold", color: "text-red-600" };
  }, [primaryProfile, activeHold, payerAliases]);

  return (
    <div className="space-y-4">
      <BedLeasePrivatePayBanner resident={resident} />
      <DischargePendingBanner holdEvents={holdEvents} />
      <VerifyNewResidentBanner
        residentId={resident.id}
        kind="billing"
        gateReady={allBillingDone}
        doneCount={billingTrack.doneCount}
        applicableCount={billingTrack.applicableCount}
        openItems={openBillingItems}
      />
      <IntakeChecklistSection residentId={resident.id} track="billing" onItemAction={handleBillingItemAction} />
      {/* BILLING FLAGS — the resident's payment-behaviour chips. Sits at the
          top of the tab, above the profile cards, because these describe the
          resident as a payer rather than any one profile. */}
      <div className="bg-card border rounded-lg p-3">
        <BillingFlagsSection residentId={residentId} />
      </div>
      {/* Header summary row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-card border rounded-lg p-3">
          <p className="text-xs text-muted-foreground flex items-center gap-1.5 mb-1">
            <Calendar className="w-3.5 h-3.5" /> Move-In Date
          </p>
          <p className="font-semibold text-sm">
            {resident?.move_in_date ? format(parseISO(resident.move_in_date), "MMM d, yyyy") : "—"}
          </p>
        </div>
        <div className="bg-card border rounded-lg p-3">
          <p className="text-xs text-muted-foreground flex items-center gap-1.5 mb-1">
            <CreditCard className="w-3.5 h-3.5" />
            {primaryProfile?.is_imported ? "Go-Live Date" : "Billing Start"}
          </p>
          <p className="font-semibold text-sm">
            {primaryProfile?.start_date ? format(parseISO(primaryProfile.start_date), "MMM d, yyyy") : "—"}
          </p>
          {primaryProfile?.is_imported && primaryProfile?.move_in_date_override && (
            <p className="text-xs text-muted-foreground mt-0.5">
              Move-in: {format(parseISO(primaryProfile.move_in_date_override), "MMM d, yyyy")}
            </p>
          )}
        </div>
        <div className="bg-card border rounded-lg p-3">
          <p className="text-xs text-muted-foreground flex items-center gap-1.5 mb-1">
            <FileText className="w-3.5 h-3.5" /> Primary Payer
          </p>
          <p className="font-semibold text-sm truncate">{primaryProfile?.payer_name || "—"}</p>
        </div>
        <div className="bg-card border rounded-lg p-3">
          <p className="text-xs text-muted-foreground flex items-center gap-1.5 mb-1">
            <Activity className="w-3.5 h-3.5" /> Billing Status
          </p>
          <p className={`font-semibold text-sm ${billingStatusInfo.color}`}>
            {billingStatusInfo.label}
          </p>
        </div>
      </div>

      {/* SBA status — self-gates to MasterCare residents. Sits outside
          WrapPacketSection on purpose: that card collapses once the packet is
          resolved, which is exactly when a transfer can leave the resident
          needing a revised SBA. Read-only: the revised SBA is closed out by
          uploading the document, never by typing a date. */}
      <SbaStatusSection
        resident={resident}
        primaryAlias={primaryAlias}
        onResidentUpdated={() => qc.invalidateQueries({ queryKey: ["residents"] })}
      />

      {/* Wrap Packet section — MasterCare residents (Recup OR Long-Term) */}
      {isMCWrapPacket && (
        <WrapPacketSection
          resident={resident}
          primaryAlias={primaryAlias}
          primaryProfile={primaryProfile}
          onResidentUpdated={() => {
            // Invalidate resident query so parent re-fetches updated wrap_packet_submitted fields
            qc.invalidateQueries({ queryKey: ["residents"] });
          }}
        />
      )}

      {/* What the resident actually receives each month — reference data for
          collections, shown for every resident. Never a billing input. */}
      <ResidentIncomeSection
        resident={resident}
        onResidentUpdated={() => qc.invalidateQueries({ queryKey: ["residents"] })}
      />

      {/* Income Setup — self-gates to charity-secondary residents */}
      <IncomeSetupSection
        resident={resident}
        profiles={profiles}
        payerAliases={payerAliases}
        onResidentUpdated={() => qc.invalidateQueries({ queryKey: ["residents"] })}
      />

      {/* Recoup panels if applicable */}
      {recoupProfiles.length > 0 && (
        <div className="space-y-2">
          {recoupProfiles.map(p => (
            <RecoupDaysPanel key={p.id} profile={p} allProfiles={profiles} />
          ))}
        </div>
      )}

      {/* Resident-scoped billing actions. This row sits ABOVE the sub-tabs on
          purpose: both controls are about the resident as a payer, not about
          any one invoice, so they must stay reachable whichever sub-tab is
          open. Set Up Autopay self-gates to billing-office roles and renders
          nothing for anyone else. */}
      <div className="flex justify-end gap-2">
        <SetUpAutopayButton resident={resident} />
        {/* Cross-LLC actions — opens prefilled to this resident so the OM can
            record a misrouted payment from the tab where they noticed it. */}
        <Button variant="outline" size="sm" onClick={() => setIctOpen(true)}>
          <ArrowLeftRight className="w-3.5 h-3.5 mr-1.5" /> New Intercompany Transfer
        </Button>
      </div>
      <IntercompanyTransferDialog
        open={ictOpen}
        onOpenChange={setIctOpen}
        resident={resident}
        onCreated={() => {
          qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
          qc.invalidateQueries({ queryKey: ["intercompany-transfers"] });
        }}
      />

      {/* Main tabbed billing sections */}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="flex-wrap h-auto gap-1">
          <TabsTrigger value="profiles">Billing Profiles</TabsTrigger>
          <TabsTrigger value="invoices">Invoices</TabsTrigger>
          <TabsTrigger value="payments">Payments</TabsTrigger>
          <TabsTrigger value="statements">Statements</TabsTrigger>
          <TabsTrigger value="activity">Billing Activity</TabsTrigger>
          <TabsTrigger value="collections">Collections</TabsTrigger>
          <TabsTrigger value="pni">PNI</TabsTrigger>
          <TabsTrigger value="audit">Audit Trail</TabsTrigger>
          <TabsTrigger value="holds">Hold History</TabsTrigger>
        </TabsList>

        <TabsContent value="profiles" className="mt-4">
          <BillingProfileSection
            residentId={residentId}
            resident={resident}
            focusTarget={focusTarget}
            onFocusHandled={() => setFocusTarget(null)}
          />
        </TabsContent>

        <TabsContent value="invoices" className="mt-4">
          <InvoiceList
            residentId={residentId}
            resident={resident}
            profiles={profiles}
            payerFilter={payerFilter}
            payerOptions={payerOptions}
            onPayerFilterChange={setPayerFilter}
            facilityFilter={facilityFilter}
            facilityOptions={facilityOptions}
            onFacilityFilterChange={setFacilityFilter}
            facilityMap={facilityMap}
            onLogActivity={(inv) => { setPendingLogInvoice(inv); setActiveTab("collections"); }}
            onAddPTP={(inv) => { setPendingPTPInvoice(inv); setActiveTab("collections"); }}
          />
        </TabsContent>

        <TabsContent value="payments" className="mt-4">
          <PaymentHistory
            residentId={residentId}
            resident={resident}
            invoices={invoicesForFacilityOptions}
            facilityMap={facilityMap}
            payerAliases={payerAliases}
            payerFilter={payerFilter}
            payerOptions={payerOptions}
            onPayerFilterChange={setPayerFilter}
          />
        </TabsContent>

        <TabsContent value="statements" className="mt-4">
          <StatementsTab resident={resident} />
        </TabsContent>

        <TabsContent value="activity" className="mt-4">
          <BillingActivityTab
            residentId={residentId}
            payerFilter={payerFilter}
            payerOptions={payerOptions}
            onPayerFilterChange={setPayerFilter}
            facilityFilter={facilityFilter}
            facilityOptions={facilityOptions}
            onFacilityFilterChange={setFacilityFilter}
            facilityMap={facilityMap}
          />
        </TabsContent>

        <TabsContent value="collections" className="mt-4">
          <ResidentCollectionsTab
            residentId={residentId}
            resident={resident}
            payerFilter={payerFilter}
            payerOptions={payerOptions}
            onPayerFilterChange={setPayerFilter}
            facilityFilter={facilityFilter}
            facilityOptions={facilityOptions}
            onFacilityFilterChange={setFacilityFilter}
            facilityMap={facilityMap}
            autoOpenLogActivity={pendingLogInvoice}
            autoOpenPTP={pendingPTPInvoice}
            onAutoHandled={() => { setPendingLogInvoice(null); setPendingPTPInvoice(null); }}
          />
        </TabsContent>

        <TabsContent value="audit" className="mt-4">
          <BillingAuditTrail residentId={residentId} />
        </TabsContent>

        <TabsContent value="pni" className="mt-4">
          <PniTab residentId={residentId} resident={resident} />
        </TabsContent>

        <TabsContent value="holds" className="mt-4">
          <HoldHistory residentId={residentId} resident={resident} billingProfiles={profiles} />
        </TabsContent>
      </Tabs>
    </div>
  );
}