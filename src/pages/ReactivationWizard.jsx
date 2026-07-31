import React, { useMemo, useState, useEffect } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { format, parseISO } from "date-fns";
import { ChevronLeft, AlertTriangle, BedDouble, ArrowRight, CheckCircle2, Plus, Trash2, Info, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import { useAuth } from "@/lib/AuthContext";
import { canReactivateResident } from "@/lib/permissions";
import { isInactiveResident } from "@/lib/residentStatus";

// Last calendar day of the month containing `dateStr` (YYYY-MM-DD). Used as the
// default next_invoice_date for each reactivated / new billing profile.
function lastDayOfMonth(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return "";
  const d = parseISO(dateStr);
  if (Number.isNaN(d.getTime())) return "";
  return format(new Date(d.getFullYear(), d.getMonth() + 1, 0), "yyyy-MM-dd");
}

function fmtMoney(n) {
  const v = Number(n || 0);
  return v.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function safeDate(dateStr) {
  if (!dateStr) return "—";
  try {
    return format(parseISO(dateStr), "MMM d, yyyy");
  } catch {
    return dateStr;
  }
}

const STEP_TITLES = ["Prior Stay", "New Placement", "Payer Setup", "Review & Commit"];

export default function ReactivationWizard() {
  const { residentId } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { functionalRole, user: authUser } = useAuth();

  const canReactivate = canReactivateResident(functionalRole, authUser?.role, authUser);

  const [currentStep, setCurrentStep] = useState(1);

  // ── Step 2 (placement) state ──────────────────────────────────────────────
  const [moveInDate, setMoveInDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [moveInTime, setMoveInTime] = useState("");
  const [facilityId, setFacilityId] = useState("");
  const [roomId, setRoomId] = useState("");
  const [bedId, setBedId] = useState("");
  const [notes, setNotes] = useState("");
  const [facilityDefaulted, setFacilityDefaulted] = useState(false);

  // ── Step 3 (payer) state ──────────────────────────────────────────────────
  // Existing profiles: keyed by profile.id -> { enabled, rate_amount, next_invoice_date }
  const [profileCfg, setProfileCfg] = useState({});
  const [seededProfiles, setSeededProfiles] = useState({}); // profile.id -> true once rate seeded
  // New payers: array of { localId, payer_alias_id, payer_name, rate_type, rate_amount, next_invoice_date }
  const [newPayers, setNewPayers] = useState([]);
  // Single primary selection across existing + new: { type: 'existing'|'new', id }
  const [primaryRef, setPrimaryRef] = useState(null);

  // ── Step 4 (commit) state ─────────────────────────────────────────────────
  const [dryRunResult, setDryRunResult] = useState(null);
  const [dryRunError, setDryRunError] = useState(null);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState(null);

  // ── Data ──────────────────────────────────────────────────────────────────
  const { data: resident, isLoading: residentLoading } = useQuery({
    queryKey: ["residents", "by-id", residentId],
    queryFn: () => base44.entities.Resident.filter({ id: residentId }).then((r) => r[0]),
    enabled: !!residentId,
    staleTime: 30000,
  });

  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 30000,
  });

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
    staleTime: 60000,
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ["resident-assignments", residentId],
    queryFn: () => base44.entities.Assignment.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 30000,
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    staleTime: 60000,
  });
  const { data: rooms = [] } = useQuery({
    queryKey: ["all-rooms"],
    queryFn: () => base44.entities.Room.list(),
    staleTime: 60000,
  });
  const { data: beds = [] } = useQuery({
    queryKey: ["all-beds"],
    queryFn: () => base44.entities.Bed.list(),
    staleTime: 60000,
  });
  const { data: activeAssignments = [] } = useQuery({
    queryKey: ["active-assignments"],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" }),
    staleTime: 30000,
  });
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list("name", 500),
    staleTime: 60000,
  });

  // Outstanding invoices from the prior stay (balance > 0, not soft-deleted).
  const { data: outstandingInvoices = [] } = useQuery({
    queryKey: ["reactivation-outstanding", residentId],
    queryFn: async () => {
      const rows = await base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200);
      return (rows || []).filter(
        (i) => (i.balance || 0) > 0 && i.is_soft_deleted !== true && i.status !== "void"
      );
    },
    enabled: !!residentId,
    staleTime: 30000,
  });

  // ── Derived: prior placement (latest assignment) ────────────────────────────
  const aliasById = useMemo(
    () => Object.fromEntries(payerAliases.map((a) => [a.id, a])),
    [payerAliases]
  );
  const facilityById = useMemo(
    () => Object.fromEntries(facilities.map((f) => [f.id, f])),
    [facilities]
  );

  const priorAssignment = useMemo(() => {
    if (!assignments.length) return null;
    return [...assignments].sort(
      (a, b) => new Date(b.start_date || 0) - new Date(a.start_date || 0)
    )[0];
  }, [assignments]);

  const priorFacilityId = useMemo(() => {
    if (priorAssignment?.bed_id) {
      const bed = beds.find((b) => b.id === priorAssignment.bed_id);
      const room = bed ? rooms.find((r) => r.id === bed.room_id) : null;
      if (room?.facility_id) return room.facility_id;
    }
    return resident?.assigned_facility_id || null;
  }, [priorAssignment, beds, rooms, resident]);

  const priorFacility = priorFacilityId ? facilityById[priorFacilityId] : null;

  // Default the new-placement facility to the prior facility (changeable).
  useEffect(() => {
    if (!facilityDefaulted && priorFacilityId && !facilityId) {
      setFacilityId(priorFacilityId);
      setFacilityDefaulted(true);
    }
  }, [facilityDefaulted, priorFacilityId, facilityId]);

  // ── Placement pickers (facility → room → bed) ───────────────────────────────
  const facilitiesWithLLC = useMemo(() => facilities.filter((f) => f.llc_id), [facilities]);
  const occupiedBedIds = useMemo(
    () => new Set(activeAssignments.map((a) => a.bed_id).filter(Boolean)),
    [activeAssignments]
  );
  const filteredRooms = useMemo(
    () => rooms.filter((r) => r.facility_id === facilityId),
    [rooms, facilityId]
  );
  const filteredBeds = useMemo(
    () => beds.filter((b) => b.room_id === roomId && !occupiedBedIds.has(b.id)),
    [beds, roomId, occupiedBedIds]
  );

  const selectedFacility = facilityId ? facilityById[facilityId] : null;
  const selectedLLC = useMemo(() => {
    if (!selectedFacility?.llc_id) return null;
    return llcs.find((l) => l.llc_id === selectedFacility.llc_id) || null;
  }, [selectedFacility, llcs]);

  const handleFacilityChange = (v) => {
    setFacilityId(v);
    setRoomId("");
    setBedId("");
  };
  const handleRoomChange = (v) => {
    setRoomId(v);
    setBedId("");
  };

  // ── Rate suggestions (Step 3) ───────────────────────────────────────────────
  // Fetch suggest_billing_rate for every existing profile that has a payer_alias.
  const profileAliasKey = useMemo(
    () => billingProfiles.map((p) => `${p.id}:${p.payer_alias_id || ""}`).join("|"),
    [billingProfiles]
  );
  const { data: rateSuggestions = {}, isFetching: suggestionsLoading } = useQuery({
    queryKey: ["reactivation-rate-suggestions", residentId, profileAliasKey],
    queryFn: async () => {
      const out = {};
      for (const p of billingProfiles) {
        if (!p.payer_alias_id) continue;
        try {
          const { data, error } = await supabase.rpc("suggest_billing_rate", {
            p_resident_id: residentId,
            p_payer_alias_id: p.payer_alias_id,
          });
          if (error) throw error;
          out[p.id] = data || null;
        } catch (e) {
          out[p.id] = { requires_manual_entry: true, source: `Rate lookup failed: ${e.message}` };
        }
      }
      return out;
    },
    enabled: !!residentId && currentStep >= 3 && billingProfiles.length > 0,
    staleTime: 60000,
  });

  // Seed the editable rate for each enabled profile once its suggestion arrives.
  useEffect(() => {
    if (!Object.keys(rateSuggestions).length) return;
    setProfileCfg((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const p of billingProfiles) {
        const cfg = next[p.id];
        if (!cfg?.enabled) continue;
        if (seededProfiles[p.id]) continue;
        const sug = rateSuggestions[p.id];
        if (sug === undefined) continue; // not yet loaded
        const manual = sug?.requires_manual_entry === true;
        next[p.id] = {
          ...cfg,
          rate_amount:
            cfg.rate_amount !== "" && cfg.rate_amount != null
              ? cfg.rate_amount
              : manual
                ? ""
                : sug?.rate != null
                  ? String(sug.rate)
                  : "",
        };
        changed = true;
      }
      return changed ? next : prev;
    });
    // Mark as seeded outside the setter to avoid re-seeding.
    setSeededProfiles((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const p of billingProfiles) {
        if (!profileCfg[p.id]?.enabled) continue;
        if (next[p.id]) continue;
        if (rateSuggestions[p.id] === undefined) continue;
        next[p.id] = true;
        changed = true;
      }
      return changed ? next : prev;
    });
  }, [rateSuggestions, billingProfiles, profileCfg, seededProfiles]);

  // ── Profile toggle / edit helpers ───────────────────────────────────────────
  const toggleProfile = (profileId, enabled) => {
    setProfileCfg((prev) => {
      const existing = prev[profileId] || {};
      return {
        ...prev,
        [profileId]: {
          enabled,
          rate_amount: existing.rate_amount ?? "",
          next_invoice_date: existing.next_invoice_date || lastDayOfMonth(moveInDate),
        },
      };
    });
    if (!enabled) {
      // If this was the primary, clear it.
      setPrimaryRef((pr) => (pr?.type === "existing" && pr.id === profileId ? null : pr));
      setSeededProfiles((prev) => {
        const next = { ...prev };
        delete next[profileId];
        return next;
      });
    }
  };

  const updateProfileCfg = (profileId, patch) => {
    setProfileCfg((prev) => ({ ...prev, [profileId]: { ...prev[profileId], ...patch } }));
  };

  const addNewPayer = () => {
    const localId = `new_${newPayers.length}_${Math.floor(performance.now())}`;
    setNewPayers((prev) => [
      ...prev,
      {
        localId,
        payer_alias_id: "",
        payer_name: "",
        rate_type: "monthly",
        rate_amount: "",
        next_invoice_date: lastDayOfMonth(moveInDate),
      },
    ]);
  };

  const updateNewPayer = (localId, patch) => {
    setNewPayers((prev) => prev.map((np) => (np.localId === localId ? { ...np, ...patch } : np)));
  };

  const removeNewPayer = (localId) => {
    setNewPayers((prev) => prev.filter((np) => np.localId !== localId));
    setPrimaryRef((pr) => (pr?.type === "new" && pr.id === localId ? null : pr));
  };

  const setPrimary = (type, id) => setPrimaryRef({ type, id });

  // ── Build the profiles payload for the RPC ──────────────────────────────────
  const buildProfilesPayload = () => {
    const payload = [];
    for (const p of billingProfiles) {
      const cfg = profileCfg[p.id];
      if (!cfg?.enabled) continue;
      payload.push({
        billing_profile_id: p.id,
        rate_amount: Number(cfg.rate_amount),
        is_primary: primaryRef?.type === "existing" && primaryRef.id === p.id,
        recurring_enabled: true,
        next_invoice_date: cfg.next_invoice_date || null,
      });
    }
    for (const np of newPayers) {
      const alias = aliasById[np.payer_alias_id];
      payload.push({
        payer_alias_id: np.payer_alias_id,
        payer_name: np.payer_name || alias?.alias || "",
        rate_type: np.rate_type,
        rate_amount: Number(np.rate_amount),
        is_primary: primaryRef?.type === "new" && primaryRef.id === np.localId,
        next_invoice_date: np.next_invoice_date || null,
      });
    }
    return payload;
  };

  // ── Validation ──────────────────────────────────────────────────────────────
  const enabledProfiles = billingProfiles.filter((p) => profileCfg[p.id]?.enabled);
  const totalConfigured = enabledProfiles.length + newPayers.length;

  const step2Valid = !!moveInDate && !!facilityId;

  const payerValidation = useMemo(() => {
    const errors = [];
    if (totalConfigured === 0) errors.push("Reactivate at least one billing profile or add a new payer.");
    // Existing enabled profiles need a rate.
    for (const p of enabledProfiles) {
      const cfg = profileCfg[p.id];
      const alias = aliasById[p.payer_alias_id];
      const label = p.payer_name || alias?.alias || "Profile";
      if (cfg.rate_amount === "" || cfg.rate_amount == null || Number.isNaN(Number(cfg.rate_amount))) {
        errors.push(`Enter a rate for "${label}".`);
      }
    }
    // New payers need alias + rate.
    newPayers.forEach((np, idx) => {
      if (!np.payer_alias_id) errors.push(`Select a payer for new payer #${idx + 1}.`);
      if (np.rate_amount === "" || np.rate_amount == null || Number.isNaN(Number(np.rate_amount))) {
        errors.push(`Enter a rate for new payer #${idx + 1}.`);
      }
    });
    // Exactly one primary among configured profiles.
    const primaryValid =
      (primaryRef?.type === "existing" && enabledProfiles.some((p) => p.id === primaryRef.id)) ||
      (primaryRef?.type === "new" && newPayers.some((np) => np.localId === primaryRef.id));
    if (totalConfigured > 0 && !primaryValid) errors.push("Mark exactly one profile as primary.");
    return errors;
  }, [enabledProfiles, newPayers, profileCfg, primaryRef, totalConfigured, aliasById]);

  const step3Valid = payerValidation.length === 0;

  // ── RPC calls ───────────────────────────────────────────────────────────────
  const callReactivate = async (dryRun) => {
    const { data, error } = await supabase.rpc("reactivate_resident", {
      p_resident_id: residentId,
      p_move_in_date: moveInDate,
      p_facility_id: facilityId,
      p_profiles: buildProfilesPayload(),
      p_move_in_time: moveInTime || null,
      p_bed_id: bedId || null,
      p_notes: notes || null,
      p_dry_run: dryRun,
    });
    if (error) throw new Error(error.message || "Reactivation failed.");
    if (data && data.ok === false) throw new Error(data.error || "Reactivation failed.");
    return data;
  };

  const runDryRun = async () => {
    setDryRunLoading(true);
    setDryRunError(null);
    setDryRunResult(null);
    try {
      const data = await callReactivate(true);
      setDryRunResult(data);
    } catch (e) {
      setDryRunError(e.message);
    } finally {
      setDryRunLoading(false);
    }
  };

  // Auto-run the dry-run preview whenever Step 4 is entered.
  useEffect(() => {
    if (currentStep === 4 && !dryRunResult && !dryRunLoading && !dryRunError) {
      runDryRun();
    }
  }, [currentStep]);

  const handleCommit = async () => {
    setCommitting(true);
    setCommitError(null);
    try {
      const data = await callReactivate(false);
      toast({
        title: "✓ Resident reactivated",
        description: data?.stay_number ? `New stay #${data.stay_number} started.` : undefined,
      });
      navigate(`/residents/${residentId}`);
    } catch (e) {
      setCommitError(e.message);
      toast({ title: "Reactivation failed", description: e.message, variant: "destructive" });
    } finally {
      setCommitting(false);
    }
  };

  const goNext = () => {
    if (currentStep === 2 && !step2Valid) {
      toast({ title: "Placement incomplete", description: "Move-in date and home are required.", variant: "destructive" });
      return;
    }
    if (currentStep === 3 && !step3Valid) {
      toast({ title: "Payer setup incomplete", description: payerValidation[0], variant: "destructive" });
      return;
    }
    if (currentStep === 4) return;
    // Reset the preview when leaving/re-entering step 4.
    if (currentStep === 3) {
      setDryRunResult(null);
      setDryRunError(null);
    }
    setCurrentStep((s) => Math.min(4, s + 1));
  };

  // ── Guards ──────────────────────────────────────────────────────────────────
  if (!canReactivate) {
    return (
      <div className="min-h-screen bg-background">
        <PageHeader title="Reactivate Resident" description="Access denied" />
        <div className="max-w-2xl mx-auto p-6">
          <Card>
            <CardContent className="py-10 text-center space-y-2">
              <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto" />
              <p className="font-medium">You don't have permission to reactivate residents.</p>
              <p className="text-sm text-muted-foreground">
                Reactivation is limited to administrators and resident services.
              </p>
              <Button variant="outline" onClick={() => navigate(`/residents/${residentId}`)}>
                Back to resident
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <PageHeader
        title="Reactivate Resident"
        description={resident ? `${resident.first_name} ${resident.last_name}` : residentLoading ? "Loading…" : "Resident"}
      >
        <Link
          to={`/residents/${residentId}`}
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition"
        >
          <ChevronLeft className="w-4 h-4" />
          Back to resident
        </Link>
      </PageHeader>

      <div className="max-w-3xl mx-auto p-6 space-y-6">
        {/* Non-blocking status note */}
        {resident && !isInactiveResident(resident.status) && (
          <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-start gap-2">
            <Info className="w-4 h-4 mt-0.5 shrink-0" />
            <span>This resident's status is not currently discharged. Reactivation is intended for residents who previously left and are returning.</span>
          </div>
        )}

        {/* Step indicator */}
        <div className="flex gap-2">
          {[1, 2, 3, 4].map((step) => (
            <button
              key={step}
              onClick={() => step < currentStep && setCurrentStep(step)}
              disabled={step > currentStep}
              className={`flex-1 py-2 rounded font-semibold text-xs transition ${
                currentStep === step
                  ? "bg-primary text-primary-foreground"
                  : step < currentStep
                    ? "bg-muted text-muted-foreground hover:bg-muted/80"
                    : "bg-muted/50 text-muted-foreground/60 cursor-not-allowed"
              }`}
            >
              {step}. {STEP_TITLES[step - 1]}
            </button>
          ))}
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{`Step ${currentStep} — ${STEP_TITLES[currentStep - 1]}`}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* ── STEP 1: PRIOR STAY ─────────────────────────────────────── */}
            {currentStep === 1 && (
              <div className="space-y-5">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Previous Home</p>
                    <p className="text-sm font-medium">{priorFacility?.name || "—"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Prior Status</p>
                    <p className="text-sm font-medium capitalize">{(resident?.status || "—").replace(/_/g, " ")}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Prior Move-In</p>
                    <p className="text-sm font-medium">{safeDate(priorAssignment?.start_date)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Discharge Date</p>
                    <p className="text-sm font-medium">
                      {safeDate(resident?.discharge_date || priorAssignment?.end_date)}
                    </p>
                  </div>
                </div>

                <Separator />

                <div>
                  <p className="text-xs text-muted-foreground uppercase tracking-wide mb-2">Prior Billing Profiles</p>
                  {billingProfiles.length === 0 ? (
                    <p className="text-sm text-muted-foreground italic">No prior billing profiles on file.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {billingProfiles.map((p) => {
                        const alias = aliasById[p.payer_alias_id];
                        return (
                          <div key={p.id} className="flex items-center justify-between text-sm border rounded-md px-3 py-2">
                            <span className="font-medium">{p.payer_name || alias?.alias || "Unknown payer"}</span>
                            <span className="text-muted-foreground">
                              {p.rate_amount != null ? fmtMoney(p.rate_amount) : "—"}
                              {p.rate_type ? `/${p.rate_type === "daily" ? "day" : "mo"}` : ""}
                              {p.status && p.status !== "active" ? ` · ${p.status}` : ""}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {outstandingInvoices.length > 0 && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-900 space-y-1.5">
                    <p className="font-semibold flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4" />
                      This resident has {fmtMoney(outstandingInvoices.reduce((s, i) => s + (i.balance || 0), 0))} in
                      outstanding invoices from their prior stay
                    </p>
                    <p className="text-xs text-amber-800">
                      Invoice{outstandingInvoices.length > 1 ? "s" : ""}:{" "}
                      {outstandingInvoices.map((i) => i.number || i.invoice_number || i.id).join(", ")}
                    </p>
                    <p className="text-xs text-amber-800/80">This does not block reactivation.</p>
                  </div>
                )}
              </div>
            )}

            {/* ── STEP 2: NEW PLACEMENT ──────────────────────────────────── */}
            {currentStep === 2 && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>Move-In Date *</Label>
                    <Input type="date" value={moveInDate} onChange={(e) => setMoveInDate(e.target.value)} />
                  </div>
                  <div>
                    <Label>Move-In Time (optional)</Label>
                    <Input type="time" value={moveInTime} onChange={(e) => setMoveInTime(e.target.value)} />
                  </div>
                </div>

                <div>
                  <Label>Home / Facility *</Label>
                  <Select value={facilityId} onValueChange={handleFacilityChange}>
                    <SelectTrigger><SelectValue placeholder="Choose facility" /></SelectTrigger>
                    <SelectContent>
                      {facilitiesWithLLC.length > 0 ? (
                        facilitiesWithLLC.map((f) => (
                          <SelectItem key={f.id} value={f.id}>
                            {f.name}
                            {f.id === priorFacilityId ? " (prior home)" : ""}
                          </SelectItem>
                        ))
                      ) : (
                        <div className="p-2 text-xs text-muted-foreground">No facilities with LLC assigned</div>
                      )}
                    </SelectContent>
                  </Select>
                  {selectedFacility && (
                    <p className="text-xs text-muted-foreground mt-1">
                      LLC: <span className="font-medium">{selectedLLC ? `${selectedLLC.name} (${selectedLLC.llc_id})` : selectedFacility.llc_id || "—"}</span>
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label>Room (optional)</Label>
                    <Select value={roomId} onValueChange={handleRoomChange} disabled={!facilityId}>
                      <SelectTrigger>
                        <SelectValue placeholder={facilityId ? "Choose room" : "Select facility first"} />
                      </SelectTrigger>
                      <SelectContent>
                        {filteredRooms.map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            Room {r.room_number}{r.floor ? ` (Floor ${r.floor})` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="flex items-center gap-1.5">
                      Bed <span className="text-xs text-muted-foreground font-normal">(vacant only)</span>
                    </Label>
                    <Select value={bedId} onValueChange={setBedId} disabled={!roomId}>
                      <SelectTrigger>
                        <SelectValue placeholder={roomId ? (filteredBeds.length ? "Choose bed" : "No vacant beds") : "Select room first"} />
                      </SelectTrigger>
                      <SelectContent>
                        {filteredBeds.map((b) => (
                          <SelectItem key={b.id} value={b.id}>
                            <div className="flex items-center gap-2"><BedDouble className="w-3.5 h-3.5" />Bed {b.bed_label}</div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {roomId && filteredBeds.length === 0 && (
                      <p className="text-xs text-destructive mt-1">No vacant beds in this room.</p>
                    )}
                  </div>
                </div>

                <div>
                  <Label>Notes (optional)</Label>
                  <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Reason for return, context…" rows={2} />
                </div>
              </div>
            )}

            {/* ── STEP 3: PAYER SETUP ────────────────────────────────────── */}
            {currentStep === 3 && (
              <div className="space-y-5">
                <div>
                  <p className="text-sm font-medium mb-2">Existing billing profiles</p>
                  {billingProfiles.length === 0 ? (
                    <p className="text-sm text-muted-foreground italic">No existing profiles — add a new payer below.</p>
                  ) : (
                    <div className="space-y-3">
                      {billingProfiles.map((p) => {
                        const alias = aliasById[p.payer_alias_id];
                        const cfg = profileCfg[p.id];
                        const enabled = !!cfg?.enabled;
                        const sug = rateSuggestions[p.id];
                        const manual = sug?.requires_manual_entry === true;
                        const isPrimary = primaryRef?.type === "existing" && primaryRef.id === p.id;
                        return (
                          <div key={p.id} className="border rounded-md p-3 space-y-3">
                            <div className="flex items-center justify-between">
                              <div>
                                <p className="text-sm font-medium">{p.payer_name || alias?.alias || "Unknown payer"}</p>
                                {p.rate_type && <p className="text-xs text-muted-foreground">{p.rate_type === "daily" ? "Daily rate" : "Monthly rate"}</p>}
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="text-xs text-muted-foreground">{enabled ? "Reactivate" : "Skip"}</span>
                                <Switch checked={enabled} onCheckedChange={(v) => toggleProfile(p.id, v)} />
                              </div>
                            </div>

                            {enabled && (
                              <div className="grid grid-cols-2 gap-3">
                                <div>
                                  <Label className="text-xs">Rate {manual ? "*" : ""}</Label>
                                  <Input
                                    type="number"
                                    step="0.01"
                                    value={cfg?.rate_amount ?? ""}
                                    placeholder={manual ? "Enter rate" : suggestionsLoading ? "Loading…" : ""}
                                    onChange={(e) => updateProfileCfg(p.id, { rate_amount: e.target.value })}
                                  />
                                  {sug?.source && (
                                    <p className={`text-[11px] mt-1 ${manual ? "text-amber-600" : "text-muted-foreground"}`}>{sug.source}</p>
                                  )}
                                  {!sug && suggestionsLoading && (
                                    <p className="text-[11px] mt-1 text-muted-foreground flex items-center gap-1">
                                      <Loader2 className="w-3 h-3 animate-spin" /> Looking up suggested rate…
                                    </p>
                                  )}
                                </div>
                                <div>
                                  <Label className="text-xs">Next Invoice Date</Label>
                                  <Input
                                    type="date"
                                    value={cfg?.next_invoice_date || ""}
                                    onChange={(e) => updateProfileCfg(p.id, { next_invoice_date: e.target.value })}
                                  />
                                </div>
                                <div className="col-span-2 flex items-center gap-2">
                                  <input
                                    type="radio"
                                    id={`primary-existing-${p.id}`}
                                    name="primary-profile"
                                    checked={isPrimary}
                                    onChange={() => setPrimary("existing", p.id)}
                                    className="h-4 w-4"
                                  />
                                  <Label htmlFor={`primary-existing-${p.id}`} className="text-xs font-normal cursor-pointer">
                                    Primary profile
                                  </Label>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <Separator />

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-sm font-medium">Add a new payer</p>
                    <Button size="sm" variant="outline" onClick={addNewPayer}>
                      <Plus className="w-3.5 h-3.5 mr-1.5" />Add payer
                    </Button>
                  </div>

                  {newPayers.length > 0 && (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900 mb-3 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                      <span>
                        Creating a NEW billing profile may trigger catch-up invoicing. Confirm the rate and next-invoice
                        date carefully before committing.
                      </span>
                    </div>
                  )}

                  <div className="space-y-3">
                    {newPayers.map((np, idx) => {
                      const isPrimary = primaryRef?.type === "new" && primaryRef.id === np.localId;
                      return (
                        <div key={np.localId} className="border rounded-md p-3 space-y-3">
                          <div className="flex items-center justify-between">
                            <p className="text-sm font-medium">New payer #{idx + 1}</p>
                            <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={() => removeNewPayer(np.localId)}>
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <div className="col-span-2">
                              <Label className="text-xs">Payer *</Label>
                              <Select
                                value={np.payer_alias_id}
                                onValueChange={(v) => {
                                  const alias = aliasById[v];
                                  updateNewPayer(np.localId, { payer_alias_id: v, payer_name: alias?.alias || "" });
                                }}
                              >
                                <SelectTrigger><SelectValue placeholder="Choose payer" /></SelectTrigger>
                                <SelectContent>
                                  {payerAliases
                                    .filter((a) => a.active !== false)
                                    .map((a) => (
                                      <SelectItem key={a.id} value={a.id}>{a.alias}</SelectItem>
                                    ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <div>
                              <Label className="text-xs">Rate Type</Label>
                              <Select value={np.rate_type} onValueChange={(v) => updateNewPayer(np.localId, { rate_type: v })}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="monthly">Monthly</SelectItem>
                                  <SelectItem value="daily">Daily</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            <div>
                              <Label className="text-xs">Rate *</Label>
                              <Input
                                type="number"
                                step="0.01"
                                value={np.rate_amount}
                                onChange={(e) => updateNewPayer(np.localId, { rate_amount: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label className="text-xs">Next Invoice Date</Label>
                              <Input
                                type="date"
                                value={np.next_invoice_date || ""}
                                onChange={(e) => updateNewPayer(np.localId, { next_invoice_date: e.target.value })}
                              />
                            </div>
                            <div className="flex items-center gap-2">
                              <input
                                type="radio"
                                id={`primary-new-${np.localId}`}
                                name="primary-profile"
                                checked={isPrimary}
                                onChange={() => setPrimary("new", np.localId)}
                                className="h-4 w-4"
                              />
                              <Label htmlFor={`primary-new-${np.localId}`} className="text-xs font-normal cursor-pointer">
                                Primary profile
                              </Label>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {payerValidation.length > 0 && (
                  <div className="text-xs text-muted-foreground space-y-0.5">
                    {payerValidation.map((e, i) => (
                      <p key={i} className="flex items-center gap-1.5"><span className="text-amber-500">•</span>{e}</p>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ── STEP 4: REVIEW & COMMIT ────────────────────────────────── */}
            {currentStep === 4 && (
              <div className="space-y-4">
                {dryRunLoading && (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground py-6 justify-center">
                    <Loader2 className="w-4 h-4 animate-spin" /> Computing preview…
                  </div>
                )}

                {dryRunError && (
                  <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/30 text-sm text-destructive space-y-2">
                    <p className="font-medium flex items-center gap-2"><AlertTriangle className="w-4 h-4" />Preview failed</p>
                    <p className="text-xs">{dryRunError}</p>
                    <Button size="sm" variant="outline" onClick={runDryRun}>Retry preview</Button>
                  </div>
                )}

                {dryRunResult && (
                  <>
                    <div className="grid grid-cols-2 gap-4 text-sm">
                      <div>
                        <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Status</p>
                        <p>
                          <span className="capitalize">{(resident?.status || "—").replace(/_/g, " ")}</span>
                          <ArrowRight className="w-3.5 h-3.5 inline mx-1.5 text-muted-foreground" />
                          <span className="font-medium capitalize">{(dryRunResult.resident?.status || "active").replace(/_/g, " ")}</span>
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Move-In</p>
                        <p>
                          <span>{safeDate(priorAssignment?.start_date)}</span>
                          <ArrowRight className="w-3.5 h-3.5 inline mx-1.5 text-muted-foreground" />
                          <span className="font-medium">{safeDate(moveInDate)}</span>
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Facility</p>
                        <p className="font-medium">{selectedFacility?.name || "—"}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">LLC</p>
                        <p className="font-medium">{selectedLLC ? `${selectedLLC.name} (${selectedLLC.llc_id})` : selectedFacility?.llc_id || "—"}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Stay Number</p>
                        <p className="font-medium">{dryRunResult.stay_number ?? "—"}</p>
                      </div>
                    </div>

                    <Separator />

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">
                          Profiles to reactivate ({dryRunResult.profiles_reactivated ?? enabledProfiles.length})
                        </p>
                        <div className="space-y-1">
                          {enabledProfiles.map((p) => {
                            const alias = aliasById[p.payer_alias_id];
                            const cfg = profileCfg[p.id];
                            const isPrimary = primaryRef?.type === "existing" && primaryRef.id === p.id;
                            return (
                              <div key={p.id} className="text-sm flex items-center justify-between">
                                <span>
                                  {p.payer_name || alias?.alias || "Payer"}
                                  {isPrimary && <Badge className="ml-1.5 bg-primary/10 text-primary hover:bg-primary/10">Primary</Badge>}
                                </span>
                                <span className="text-muted-foreground">{fmtMoney(cfg?.rate_amount)}</span>
                              </div>
                            );
                          })}
                          {enabledProfiles.length === 0 && <p className="text-sm text-muted-foreground italic">None</p>}
                        </div>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">
                          New profiles ({dryRunResult.profiles_created ?? newPayers.length})
                        </p>
                        <div className="space-y-1">
                          {newPayers.map((np) => {
                            const alias = aliasById[np.payer_alias_id];
                            const isPrimary = primaryRef?.type === "new" && primaryRef.id === np.localId;
                            return (
                              <div key={np.localId} className="text-sm flex items-center justify-between">
                                <span>
                                  {np.payer_name || alias?.alias || "Payer"}
                                  {isPrimary && <Badge className="ml-1.5 bg-primary/10 text-primary hover:bg-primary/10">Primary</Badge>}
                                </span>
                                <span className="text-muted-foreground">{fmtMoney(np.rate_amount)}</span>
                              </div>
                            );
                          })}
                          {newPayers.length === 0 && <p className="text-sm text-muted-foreground italic">None</p>}
                        </div>
                      </div>
                    </div>

                    {Array.isArray(dryRunResult.actions) && dryRunResult.actions.some((a) => a?.warning) && (
                      <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-900 space-y-1">
                        <p className="font-semibold flex items-center gap-2"><AlertTriangle className="w-4 h-4" />Warnings</p>
                        <ul className="text-xs space-y-0.5 ml-4 list-disc">
                          {dryRunResult.actions
                            .filter((a) => a?.warning)
                            .map((a, i) => (
                              <li key={i}>{a.warning}</li>
                            ))}
                        </ul>
                      </div>
                    )}

                    {Array.isArray(dryRunResult.actions) && dryRunResult.actions.length > 0 && (
                      <div>
                        <p className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Planned actions</p>
                        <ul className="text-xs text-muted-foreground space-y-0.5 ml-4 list-disc">
                          {dryRunResult.actions.map((a, i) => (
                            <li key={i}>{a?.description || a?.action || a?.type || JSON.stringify(a)}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="p-2.5 rounded bg-muted text-xs text-muted-foreground">
                      This is a preview only — no changes have been saved yet.
                    </div>

                    {commitError && (
                      <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/30 text-sm text-destructive">
                        {commitError}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Navigation */}
        <div className="flex gap-3 justify-between">
          <Button variant="outline" onClick={() => navigate(`/residents/${residentId}`)}>Cancel</Button>
          <div className="flex gap-3">
            {currentStep > 1 && (
              <Button variant="outline" onClick={() => setCurrentStep((s) => Math.max(1, s - 1))} disabled={committing}>
                Previous
              </Button>
            )}
            {currentStep < 4 && (
              <Button onClick={goNext} className="bg-primary hover:bg-primary/90">Next</Button>
            )}
            {currentStep === 4 && (
              <Button
                onClick={handleCommit}
                disabled={committing || dryRunLoading || !dryRunResult || !!dryRunError}
                className="bg-green-600 hover:bg-green-700"
              >
                {committing ? (
                  <><Loader2 className="w-4 h-4 mr-1.5 animate-spin" />Reactivating…</>
                ) : (
                  <><CheckCircle2 className="w-4 h-4 mr-1.5" />Confirm reactivation</>
                )}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
