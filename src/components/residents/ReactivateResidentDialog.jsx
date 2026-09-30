import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import {
  AlertTriangle, ArrowRight, BedDouble, Check, CheckCircle2, ChevronsUpDown,
  Loader2, Lock, Plus, ShieldAlert, Trash2,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import { useAuth } from "@/lib/AuthContext";
import { canOverrideDoNotReadmit } from "@/lib/permissions";
import { LIVE_RESIDENT_STATUSES } from "@/lib/residentStatus";
import { todayLA } from "@/lib/dateLA";
import {
  RATE_TYPES, RECURRING_FREQUENCIES, bedLabel, buildProfilesPayload, classifyRpcError,
  collectWarnings, describeAction, facilityLabel, lastDayOfMonth, requiresCatchUpAck,
  toTimeString, validatePayerRows, validatePlacement,
} from "@/lib/reactivation";
import { logDischargeReversalAudit } from "@/lib/dischargeAudit";
import { displayActor } from "@/lib/billingAudit";
import { isPrivatePay } from "@/lib/payerCanonical";
import { BED_LEASE_PRIVATE_PAY_BANNER_TEXT } from "@/lib/bedLeasePrivatePay";

/**
 * ReactivateResidentDialog — 4-step wizard for a discharged resident who has
 * moved back in.
 *
 * ALL writes happen inside the live `reactivate_resident` Postgres RPC, which
 * closes the previous resident_stay, opens the next one, flips the resident to
 * active, re-points bed/room/facility/LLC, and reactivates or creates billing
 * profiles — in one transaction. This component never writes a row itself.
 *
 * Step 3 is a MANDATORY preview: the same RPC is called with p_dry_run = true,
 * which performs every write and then rolls back, returning the resulting plan
 * as JSON. p_dry_run = false is never sent until that preview has succeeded.
 *
 * Rate prefill comes from `suggest_billing_rate`, which reads the resident's
 * last full-month invoice for the payer. When it reports requires_manual_entry
 * the field is left empty and Next stays blocked until a rate is typed.
 */

const STEPS = [
  { n: 1, title: "Where & when" },
  { n: 2, title: "Payer setup" },
  { n: 3, title: "Preview" },
  { n: 4, title: "Confirm" },
];

function fmtMoney(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  return v.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function safeDate(dateStr) {
  if (!dateStr) return "—";
  try {
    return format(parseISO(String(dateStr).slice(0, 10)), "MMM d, yyyy");
  } catch {
    return String(dateStr);
  }
}

function prettyStatus(status) {
  return String(status || "—").replace(/_/g, " ");
}

let rowSeq = 0;
const nextRowKey = () => `row_${++rowSeq}`;

export default function ReactivateResidentDialog({ open, onOpenChange, resident, onReactivated }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualFunctionalRole, actualUser } = useAuth();
  const canOverrideDnr = canOverrideDoNotReadmit(actualFunctionalRole, actualUser?.role, actualUser);

  const residentId = resident?.id || null;
  const residentName = [resident?.first_name, resident?.last_name].filter(Boolean).join(" ") || "Resident";
  // Bed-lease resident: SSC never bills the Private Pay portion. Any PP row on
  // the reactivation wizard must ship with recurring off — the DB trigger
  // enforces this too.
  const isBedLeaseResident = resident?.placement_type === "bed_lease";

  // ── Wizard state ──────────────────────────────────────────────────────────
  const [step, setStep] = useState(1);

  // Step 1
  const [facilityId, setFacilityId] = useState("");
  const [facilityPickerOpen, setFacilityPickerOpen] = useState(false);
  const [moveInDate, setMoveInDate] = useState(todayLA());
  const [moveInTime, setMoveInTime] = useState("");
  const [bedId, setBedId] = useState("");
  const [notes, setNotes] = useState("");
  const [facilityDefaulted, setFacilityDefaulted] = useState(false);

  // Step 2 — one unified row list (existing profiles + newly added payers)
  const [rows, setRows] = useState([]);
  const [rowsSeeded, setRowsSeeded] = useState(false);

  // Step 3 / 4
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState(null);
  const [ack, setAck] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState(null);

  // Blocking panels (do-not-readmit / not authorized) + override
  const [block, setBlock] = useState(null); // { kind, message }
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideActive, setOverrideActive] = useState(false);

  const suggestionCache = useRef(new Map());

  // Full reset every time the dialog opens, so a second run never inherits the
  // first run's preview, override, or payer rows.
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setFacilityId("");
    setFacilityDefaulted(false);
    setMoveInDate(todayLA());
    setMoveInTime("");
    setBedId("");
    setNotes("");
    setRows([]);
    setRowsSeeded(false);
    setPreview(null);
    setPreviewLoading(false);
    setPreviewError(null);
    setAck(false);
    setCommitting(false);
    setCommitError(null);
    setBlock(null);
    setOverrideReason("");
    setOverrideActive(false);
    suggestionCache.current = new Map();
  }, [open, residentId]);

  // ── Data ──────────────────────────────────────────────────────────────────
  // Homes: active main care homes only (bed-lease / partner facilities are not
  // valid reactivation destinations).
  const { data: homes = [], isLoading: homesLoading } = useQuery({
    queryKey: ["reactivation-homes"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("facility")
        .select("id, name, display_name, home_number, llc_id, status, facility_type")
        .eq("status", "active")
        .eq("facility_type", "main");
      if (error) throw error;
      return (data || []).sort((a, b) =>
        facilityLabel(a).localeCompare(facilityLabel(b), undefined, { numeric: true })
      );
    },
    enabled: open,
    staleTime: 60000,
  });

  const { data: profiles = [], isLoading: profilesLoading } = useQuery({
    queryKey: ["reactivation-billing-profiles", residentId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("billing_profile")
        .select("id, payer_alias_id, payer_name, rate_amount, rate_type, status, recurring_enabled, recurring_frequency, is_primary")
        .eq("resident_id", residentId)
        .eq("is_soft_deleted", false);
      if (error) throw error;
      return data || [];
    },
    enabled: open && !!residentId,
    staleTime: 30000,
  });

  // Last invoice date per billing profile (shown on each existing row).
  const { data: lastInvoiceByProfile = {} } = useQuery({
    queryKey: ["reactivation-last-invoice", residentId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("accounting_invoice")
        .select("billing_profile_id, period_end, date")
        .eq("resident_id", residentId)
        .eq("is_soft_deleted", false);
      if (error) throw error;
      const out = {};
      for (const inv of data || []) {
        if (!inv.billing_profile_id) continue;
        const d = inv.period_end || inv.date;
        if (!d) continue;
        if (!out[inv.billing_profile_id] || d > out[inv.billing_profile_id]) out[inv.billing_profile_id] = d;
      }
      return out;
    },
    enabled: open && !!residentId,
    staleTime: 60000,
  });

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["reactivation-payer-aliases"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("payer_alias")
        .select("id, alias, canonical, active, rate_type, default_rate")
        .eq("active", true)
        .order("alias");
      if (error) throw error;
      return data || [];
    },
    enabled: open,
    staleTime: 60000,
  });

  // Beds in the selected home, with their room number.
  const { data: homeBeds = [], isLoading: bedsLoading } = useQuery({
    queryKey: ["reactivation-beds", facilityId],
    queryFn: async () => {
      const { data: rooms, error: roomErr } = await supabase
        .from("room")
        .select("id, room_number")
        .eq("facility_id", facilityId);
      if (roomErr) throw roomErr;
      const roomIds = (rooms || []).map((r) => r.id);
      if (roomIds.length === 0) return [];
      const roomById = Object.fromEntries((rooms || []).map((r) => [r.id, r]));
      const { data: beds, error: bedErr } = await supabase
        .from("bed")
        .select("id, bed_label, room_id")
        .in("room_id", roomIds);
      if (bedErr) throw bedErr;
      return (beds || [])
        .map((b) => ({ ...b, room_number: roomById[b.room_id]?.room_number || null }))
        .sort((a, b) => bedLabel(a).localeCompare(bedLabel(b), undefined, { numeric: true }));
    },
    enabled: open && !!facilityId,
    staleTime: 30000,
  });

  // Bed occupancy. Primary signal per spec: a live, non-soft-deleted resident
  // pointing at the bed. The RPC additionally rejects a bed held by an ACTIVE
  // assignment, so those are folded in too — a bed the RPC would reject must
  // never be offered here.
  const { data: bedOccupants = {} } = useQuery({
    queryKey: ["reactivation-bed-occupants"],
    queryFn: async () => {
      const [{ data: residents, error: resErr }, { data: assigns, error: asgErr }] = await Promise.all([
        supabase
          .from("resident")
          .select("id, first_name, last_name, assigned_bed_id")
          .in("status", LIVE_RESIDENT_STATUSES)
          .eq("is_soft_deleted", false)
          .not("assigned_bed_id", "is", null),
        supabase.from("assignment").select("bed_id, resident_id").eq("status", "active"),
      ]);
      if (resErr) throw resErr;
      if (asgErr) throw asgErr;
      const nameById = Object.fromEntries(
        (residents || []).map((r) => [r.id, [r.first_name, r.last_name].filter(Boolean).join(" ")])
      );
      const out = {};
      for (const r of residents || []) {
        out[r.assigned_bed_id] = { resident_id: r.id, name: nameById[r.id] || "Occupied" };
      }
      for (const a of assigns || []) {
        if (!a.bed_id || out[a.bed_id]) continue;
        out[a.bed_id] = { resident_id: a.resident_id, name: nameById[a.resident_id] || "Occupied" };
      }
      return out;
    },
    enabled: open,
    staleTime: 30000,
  });

  // ── Derived ───────────────────────────────────────────────────────────────
  const aliasById = useMemo(() => Object.fromEntries(payerAliases.map((a) => [a.id, a])), [payerAliases]);
  const selectedHome = useMemo(() => homes.find((h) => h.id === facilityId) || null, [homes, facilityId]);
  const selectedBed = useMemo(() => homeBeds.find((b) => b.id === bedId) || null, [homeBeds, bedId]);

  // Default the home to the resident's previous facility — changeable, since
  // the whole point of the flow is that they may return to a different home.
  useEffect(() => {
    if (!open || facilityDefaulted || facilityId || homes.length === 0) return;
    const prior = resident?.assigned_facility_id;
    if (prior && homes.some((h) => h.id === prior)) setFacilityId(prior);
    setFacilityDefaulted(true);
  }, [open, facilityDefaulted, facilityId, homes, resident?.assigned_facility_id]);

  // Seed one row per existing (non-soft-deleted) billing profile. Rows start
  // switched OFF: reactivating a payer is an explicit, per-payer decision.
  useEffect(() => {
    if (!open || rowsSeeded || profilesLoading) return;
    setRows(
      profiles.map((p) => {
        const aliasForRow = aliasById[p.payer_alias_id];
        const bedLeasePP = isBedLeaseResident && (isPrivatePay(aliasForRow) || p.payer_name === "Private Pay (Resident's Portion)");
        return {
          key: nextRowKey(),
          kind: "existing",
          billing_profile_id: p.id,
          payer_alias_id: p.payer_alias_id || null,
          payer_name: p.payer_name || aliasForRow?.alias || "Unknown payer",
          enabled: false,
          rate_amount: "",
          rate_type: p.rate_type || "monthly",
          recurring_enabled: bedLeasePP ? false : (p.recurring_enabled !== false),
          recurring_frequency: p.recurring_frequency || "monthly",
          is_primary: false,
          next_invoice_date: "",
          suggestion: undefined,
          suggestionLoading: false,
          prior_rate_amount: p.rate_amount,
          prior_status: p.status,
        };
      })
    );
    setRowsSeeded(true);
  }, [open, rowsSeeded, profilesLoading, profiles, aliasById]);

  const patchRow = (key, patch) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  // Rate suggestions: fire suggest_billing_rate for every row switched ON that
  // has a payer alias and no suggestion yet. Results are cached per alias.
  useEffect(() => {
    if (!open || !residentId) return;
    const pending = rows.filter(
      (r) => r.enabled && r.payer_alias_id && r.suggestion === undefined && !r.suggestionLoading
    );
    if (pending.length === 0) return;

    const pendingKeys = new Set(pending.map((r) => r.key));
    setRows((prev) => prev.map((r) => (pendingKeys.has(r.key) ? { ...r, suggestionLoading: true } : r)));

    const apply = (key, result) =>
      setRows((prev) =>
        prev.map((r) => {
          if (r.key !== key) return r;
          const next = { ...r, suggestion: result, suggestionLoading: false };
          const empty = r.rate_amount === "" || r.rate_amount == null;
          if (empty && result && !result.requires_manual_entry && result.rate != null) {
            next.rate_amount = String(result.rate);
          }
          return next;
        })
      );

    pending.forEach(async (row) => {
      const cached = suggestionCache.current.get(row.payer_alias_id);
      if (cached) {
        apply(row.key, cached);
        return;
      }
      try {
        const { data, error } = await supabase.rpc("suggest_billing_rate", {
          p_resident_id: residentId,
          p_payer_alias_id: row.payer_alias_id,
        });
        if (error) throw error;
        const result = data || { requires_manual_entry: true, source: "No suggestion returned." };
        suggestionCache.current.set(row.payer_alias_id, result);
        apply(row.key, result);
      } catch (e) {
        apply(row.key, { requires_manual_entry: true, source: `Rate lookup failed: ${e.message}` });
      }
    });
  }, [open, residentId, rows]);

  const toggleRow = (key, enabled) => {
    setRows((prev) => {
      const anyOtherPrimary = prev.some((r) => r.key !== key && r.enabled && r.is_primary);
      const next = prev.map((r) => {
        if (r.key !== key) return r;
        return {
          ...r,
          enabled,
          // First payer switched on becomes primary; switching off releases it.
          is_primary: enabled ? (anyOtherPrimary ? r.is_primary : true) : false,
          next_invoice_date: enabled ? r.next_invoice_date || lastDayOfMonth(moveInDate) : r.next_invoice_date,
        };
      });
      // Exactly one primary is required. If switching a row off orphaned the
      // primary flag, hand it to the first payer still switched on.
      if (!next.some((r) => r.enabled && r.is_primary)) {
        const first = next.find((r) => r.enabled);
        if (first) return next.map((r) => (r.key === first.key ? { ...r, is_primary: true } : r));
      }
      return next;
    });
  };

  const setPrimary = (key) =>
    setRows((prev) => prev.map((r) => ({ ...r, is_primary: r.key === key })));

  const addPayerRow = (aliasId) => {
    const alias = aliasById[aliasId];
    const bedLeasePP = isBedLeaseResident && isPrivatePay(alias);
    setRows((prev) => [
      ...prev,
      {
        key: nextRowKey(),
        kind: "new",
        billing_profile_id: null,
        payer_alias_id: aliasId,
        payer_name: alias?.alias || "",
        enabled: true,
        rate_amount: "",
        rate_type: alias?.rate_type === "daily" ? "daily" : "monthly",
        recurring_enabled: !bedLeasePP,
        recurring_frequency: "monthly",
        is_primary: prev.every((r) => !(r.enabled && r.is_primary)),
        next_invoice_date: bedLeasePP ? "" : lastDayOfMonth(moveInDate),
        suggestion: undefined,
        suggestionLoading: false,
      },
    ]);
  };

  const removeRow = (key) =>
    setRows((prev) => {
      const next = prev.filter((r) => r.key !== key);
      if (next.some((r) => r.enabled && r.is_primary)) return next;
      const first = next.find((r) => r.enabled);
      return first ? next.map((r) => (r.key === first.key ? { ...r, is_primary: true } : r)) : next;
    });

  const placementErrors = validatePlacement({ facilityId, moveInDate });
  const payerErrors = validatePayerRows(rows);
  const enabledRows = rows.filter((r) => r.enabled);
  const availableAliases = payerAliases.filter(
    (a) => !rows.some((r) => r.payer_alias_id === a.id)
  );

  const warnings = collectWarnings(preview);
  const needsAck = requiresCatchUpAck(preview);
  const canCommit = !!preview && !previewError && (!needsAck || ack) && !committing;

  // ── RPC ───────────────────────────────────────────────────────────────────
  const callRpc = async ({ dryRun, override }) => {
    // Belt-and-suspenders: strip recurring flags from any bed-lease PP row on the
    // way to the RPC, even if the UI lock or the seeding above was bypassed. The
    // DB trigger enforces the same rule server-side.
    const sanitizedRows = rows.map((r) => {
      const rowAlias = aliasById[r.payer_alias_id];
      const bedLeasePP = isBedLeaseResident && (isPrivatePay(rowAlias) || r.payer_name === "Private Pay (Resident's Portion)");
      return bedLeasePP ? { ...r, recurring_enabled: false, next_invoice_date: "" } : r;
    });
    const { data, error } = await supabase.rpc("reactivate_resident", {
      p_resident_id: residentId,
      p_move_in_date: moveInDate,
      p_facility_id: facilityId,
      p_profiles: buildProfilesPayload(sanitizedRows),
      p_move_in_time: toTimeString(moveInTime),
      p_bed_id: bedId || null,
      p_notes: notes.trim() || null,
      p_dry_run: dryRun,
      p_override_do_not_readmit: !!override,
      p_override_reason: override ? overrideReason.trim() : null,
    });
    if (error) throw new Error(error.message || "Reactivation failed.");
    if (data && data.ok === false) throw new Error(data.error || "Reactivation failed.");
    return data;
  };

  const runPreview = async ({ override = overrideActive } = {}) => {
    setPreviewLoading(true);
    setPreviewError(null);
    setPreview(null);
    setAck(false);
    setCommitError(null);
    try {
      const data = await callRpc({ dryRun: true, override });
      setPreview(data);
      setBlock(null);
      if (override) setOverrideActive(true);
    } catch (e) {
      const { kind, message } = classifyRpcError(e);
      if (kind === "do_not_readmit" || kind === "not_authorized") setBlock({ kind, message });
      else setPreviewError(message);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCommit = async () => {
    // Hard rule: never call the RPC for real until the preview has succeeded.
    if (!preview || previewError) return;
    setCommitting(true);
    setCommitError(null);
    try {
      const data = await callRpc({ dryRun: false, override: overrideActive });

      // Billing audit trail. Reactivation IS the discharge-reversal path — it
      // is how a discharge entered in error gets undone — and it restarts
      // billing, so it belongs on the resident's Billing Audit Trail just as
      // loudly as the discharge did. Additive and best-effort: the RPC has
      // already committed and the helper swallows its own failures, so this
      // can never fail or roll back the reactivation.
      await logDischargeReversalAudit({
        residentId,
        result: data,
        performedBy: actualUser ? displayActor(actualUser) : undefined,
      });

      toast({
        title: "Resident reactivated",
        description: `${residentName} is active again${data?.stay_number ? ` — stay #${data.stay_number}` : ""}.`,
      });
      [
        ["residents"], ["residents", "all"], ["residents", "by-id", residentId],
        ["resident-stays", residentId], ["resident-assignments", residentId],
        ["all-assignments"], ["active-assignments"], ["all-beds"],
        ["billing-profiles", residentId], ["reactivation-bed-occupants"],
      ].forEach((key) => qc.invalidateQueries({ queryKey: key }));
      onOpenChange(false);
      onReactivated?.(data);
    } catch (e) {
      const { kind, message } = classifyRpcError(e);
      if (kind === "do_not_readmit" || kind === "not_authorized") setBlock({ kind, message });
      else setCommitError(message);
    } finally {
      setCommitting(false);
    }
  };

  const handleOverride = async () => {
    if (!overrideReason.trim()) return;
    setOverrideActive(true);
    setBlock(null);
    await runPreview({ override: true });
  };

  const goNext = () => {
    if (step === 1) {
      if (placementErrors.length) return;
      setStep(2);
      return;
    }
    if (step === 2) {
      if (payerErrors.length) return;
      setStep(3);
      runPreview();
      return;
    }
    if (step === 3) {
      if (!canCommit) return;
      setStep(4);
    }
  };

  const goBack = () => {
    if (step === 1) return;
    if (step === 3) {
      // Leaving the preview invalidates it — any edit must be re-previewed.
      setPreview(null);
      setPreviewError(null);
      setAck(false);
    }
    setStep((s) => Math.max(1, s - 1));
  };

  const nextDisabled =
    (step === 1 && placementErrors.length > 0) ||
    (step === 2 && payerErrors.length > 0) ||
    (step === 3 && !canCommit);

  if (!resident) return null;

  // ── Blocking panels ───────────────────────────────────────────────────────
  const renderBlock = () => {
    if (block?.kind === "not_authorized") {
      return (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-2">
          <p className="font-semibold flex items-center gap-2 text-destructive">
            <Lock className="w-4 h-4" />
            You don't have permission to reactivate residents.
          </p>
          <p className="text-sm text-muted-foreground">
            Reactivation is limited to administrators and resident services. Ask an administrator to
            complete this reactivation.
          </p>
        </div>
      );
    }
    if (block?.kind !== "do_not_readmit") return null;
    return (
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 space-y-3">
        <p className="font-semibold flex items-center gap-2 text-amber-900">
          <ShieldAlert className="w-4 h-4" />
          This resident is flagged Do Not Readmit.
        </p>
        {resident.do_not_readmit_reason && (
          <p className="text-sm text-amber-900">
            <span className="font-medium">Reason on file:</span> {resident.do_not_readmit_reason}
          </p>
        )}
        {canOverrideDnr ? (
          <>
            <div>
              <Label htmlFor="dnr-override-reason" className="text-xs text-amber-900">
                Reason for override *
              </Label>
              <Textarea
                id="dnr-override-reason"
                rows={3}
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Document who approved this readmission and why."
                className="bg-white"
              />
              <p className="text-[11px] text-amber-800 mt-1">
                Overriding clears the Do Not Readmit flag and appends this reason to the resident's record.
              </p>
            </div>
            <div className="flex justify-end">
              <Button
                size="sm"
                className="bg-amber-600 hover:bg-amber-700 text-white"
                disabled={!overrideReason.trim() || previewLoading}
                onClick={handleOverride}
              >
                {previewLoading ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : null}
                Override and reactivate
              </Button>
            </div>
          </>
        ) : (
          <p className="text-sm text-amber-900">
            Only an administrator can override a Do Not Readmit flag. Contact an administrator to
            continue this reactivation.
          </p>
        )}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !committing && onOpenChange(v)}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Reactivate Resident</DialogTitle>
          <DialogDescription>
            {residentName} — currently {prettyStatus(resident.status)}. This starts a new stay and
            re-opens billing.
          </DialogDescription>
        </DialogHeader>

        {/* Stepper */}
        <div className="flex gap-2">
          {STEPS.map((s) => (
            <div
              key={s.n}
              className={`flex-1 py-1.5 px-2 rounded text-[11px] font-semibold text-center transition ${
                step === s.n
                  ? "bg-primary text-primary-foreground"
                  : step > s.n
                    ? "bg-muted text-muted-foreground"
                    : "bg-muted/50 text-muted-foreground/60"
              }`}
            >
              {s.n}. {s.title}
            </div>
          ))}
        </div>

        {block ? (
          renderBlock()
        ) : (
          <div className="space-y-5 py-1">
            {/* ── STEP 1 — WHERE AND WHEN ─────────────────────────────────── */}
            {step === 1 && (
              <>
                <div>
                  <Label>Home *</Label>
                  <Popover open={facilityPickerOpen} onOpenChange={setFacilityPickerOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        role="combobox"
                        aria-expanded={facilityPickerOpen}
                        className="w-full justify-between font-normal"
                      >
                        <span className="truncate">
                          {selectedHome
                            ? facilityLabel(selectedHome)
                            : homesLoading
                              ? "Loading homes…"
                              : "Choose a home"}
                        </span>
                        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                      <Command
                        filter={(val, search) =>
                          val.toLowerCase().includes(search.toLowerCase()) ? 1 : 0
                        }
                      >
                        <CommandInput placeholder="Search homes…" />
                        <CommandList>
                          <CommandEmpty>No active care home matches.</CommandEmpty>
                          <CommandGroup>
                            {homes.map((h) => (
                              <CommandItem
                                key={h.id}
                                value={`${facilityLabel(h)} ${h.name || ""} ${h.id}`}
                                onSelect={() => {
                                  setFacilityId(h.id);
                                  setBedId("");
                                  setFacilityPickerOpen(false);
                                }}
                              >
                                <Check
                                  className={`mr-2 h-4 w-4 ${h.id === facilityId ? "opacity-100" : "opacity-0"}`}
                                />
                                <span className="truncate">{facilityLabel(h)}</span>
                                {h.id === resident.assigned_facility_id && (
                                  <span className="ml-2 text-[11px] text-muted-foreground">previous home</span>
                                )}
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        </CommandList>
                      </Command>
                    </PopoverContent>
                  </Popover>
                  {selectedHome && (
                    <p className="text-xs text-muted-foreground mt-1">
                      LLC: <span className="font-medium">{selectedHome.llc_id || "—"}</span>
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label htmlFor="reactivate-move-in-date">Move-in date *</Label>
                    <Input
                      id="reactivate-move-in-date"
                      type="date"
                      value={moveInDate}
                      onChange={(e) => setMoveInDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="reactivate-move-in-time">Move-in time</Label>
                    <Input
                      id="reactivate-move-in-time"
                      type="time"
                      value={moveInTime}
                      onChange={(e) => setMoveInTime(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <Label>Bed</Label>
                  <Select value={bedId} onValueChange={setBedId} disabled={!facilityId || bedsLoading}>
                    <SelectTrigger>
                      <SelectValue
                        placeholder={
                          !facilityId
                            ? "Choose a home first"
                            : bedsLoading
                              ? "Loading beds…"
                              : homeBeds.length
                                ? "Choose a bed"
                                : "No beds configured in this home"
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {homeBeds.map((b) => {
                        const occupant = bedOccupants[b.id];
                        return (
                          <SelectItem key={b.id} value={b.id} disabled={!!occupant}>
                            <span className="flex items-center gap-2">
                              <BedDouble className="w-3.5 h-3.5 shrink-0" />
                              <span>{bedLabel(b)}</span>
                              {occupant && (
                                <span className="text-xs text-muted-foreground">
                                  — taken by {occupant.name}
                                </span>
                              )}
                            </span>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                  {!bedId && (
                    <div className="mt-2 p-2.5 rounded-md bg-amber-50 border border-amber-300 text-xs text-amber-900 flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      <span>Resident will not appear on the census or bed board.</span>
                    </div>
                  )}
                </div>

                <div>
                  <Label htmlFor="reactivate-notes">Notes</Label>
                  <Textarea
                    id="reactivate-notes"
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Why they're returning, context for the new stay…"
                  />
                </div>
              </>
            )}

            {/* ── STEP 2 — PAYER SETUP ────────────────────────────────────── */}
            {step === 2 && (
              <>
                <div className="p-2.5 rounded-md bg-muted text-xs text-muted-foreground">
                  Switch on every payer that should bill for the return stay. Any existing profile
                  left switched OFF stays deactivated and will not bill on the new stay.
                </div>

                {profilesLoading ? (
                  <p className="text-sm text-muted-foreground flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" /> Loading billing profiles…
                  </p>
                ) : rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground italic">
                    No billing profiles on file — add a payer below.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {rows.map((row) => {
                      const manual = row.suggestion?.requires_manual_entry === true;
                      const lastInvoice = row.billing_profile_id
                        ? lastInvoiceByProfile[row.billing_profile_id]
                        : null;
                      const rowAlias = aliasById[row.payer_alias_id];
                      const bedLeasePP = isBedLeaseResident && (isPrivatePay(rowAlias) || row.payer_name === "Private Pay (Resident's Portion)");
                      return (
                        <div key={row.key} className="border rounded-md p-3 space-y-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-sm font-medium truncate">
                                {row.payer_name || aliasById[row.payer_alias_id]?.alias || "Unknown payer"}
                                {row.kind === "new" && (
                                  <Badge className="ml-2 bg-blue-100 text-blue-700 hover:bg-blue-100">New</Badge>
                                )}
                                {row.is_primary && row.enabled && (
                                  <Badge className="ml-2 bg-primary/10 text-primary hover:bg-primary/10">Primary</Badge>
                                )}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {row.kind === "existing"
                                  ? [
                                      row.prior_rate_amount != null
                                        ? `${fmtMoney(row.prior_rate_amount)}/${row.rate_type === "daily" ? "day" : "mo"}`
                                        : null,
                                      row.prior_status ? prettyStatus(row.prior_status) : null,
                                      `Last invoice: ${lastInvoice ? safeDate(lastInvoice) : "none"}`,
                                    ]
                                      .filter(Boolean)
                                      .join(" · ")
                                  : "Payer this resident has not had before"}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-xs text-muted-foreground">Use on return</span>
                              <Switch
                                checked={row.enabled}
                                onCheckedChange={(v) => toggleRow(row.key, v)}
                                aria-label={`Use ${row.payer_name} on return`}
                              />
                              {row.kind === "new" && (
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7 text-destructive"
                                  onClick={() => removeRow(row.key)}
                                  aria-label="Remove payer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              )}
                            </div>
                          </div>

                          {row.enabled && (
                            <div className="grid grid-cols-2 gap-3">
                              <div>
                                <Label className="text-xs">Rate *</Label>
                                <Input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  value={row.rate_amount}
                                  placeholder={row.suggestionLoading ? "Looking up…" : "Enter rate"}
                                  onChange={(e) => patchRow(row.key, { rate_amount: e.target.value })}
                                />
                                {row.suggestionLoading && (
                                  <p className="text-[11px] mt-1 text-muted-foreground flex items-center gap-1">
                                    <Loader2 className="w-3 h-3 animate-spin" /> Looking up suggested rate…
                                  </p>
                                )}
                                {row.suggestion?.source && (
                                  <p className={`text-[11px] mt-1 ${manual ? "text-amber-600 font-medium" : "text-muted-foreground"}`}>
                                    {row.suggestion.source}
                                  </p>
                                )}
                              </div>
                              <div>
                                <Label className="text-xs">Rate type</Label>
                                <Select
                                  value={row.rate_type}
                                  onValueChange={(v) => patchRow(row.key, { rate_type: v })}
                                >
                                  <SelectTrigger><SelectValue /></SelectTrigger>
                                  <SelectContent>
                                    {RATE_TYPES.map((t) => (
                                      <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                              <div>
                                <Label className="text-xs">Recurring frequency</Label>
                                <Select
                                  value={row.recurring_frequency}
                                  onValueChange={(v) => patchRow(row.key, { recurring_frequency: v })}
                                  disabled={!row.recurring_enabled}
                                >
                                  <SelectTrigger><SelectValue /></SelectTrigger>
                                  <SelectContent>
                                    {RECURRING_FREQUENCIES.map((f) => (
                                      <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                              <div>
                                <Label className="text-xs">Next invoice date</Label>
                                <Input
                                  type="date"
                                  value={row.next_invoice_date || ""}
                                  onChange={(e) => patchRow(row.key, { next_invoice_date: e.target.value })}
                                />
                              </div>
                              {bedLeasePP && (
                                <div className="col-span-2 rounded border border-purple-200 bg-purple-50 px-2.5 py-2 text-xs text-purple-900 dark:bg-purple-950/40 dark:border-purple-800 dark:text-purple-100">
                                  {BED_LEASE_PRIVATE_PAY_BANNER_TEXT}
                                </div>
                              )}
                              <div className="col-span-2 flex flex-wrap items-center gap-x-6 gap-y-2 pt-1">
                                <label className={`flex items-center gap-2 text-xs ${bedLeasePP ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}>
                                  <Switch
                                    checked={bedLeasePP ? false : row.recurring_enabled}
                                    onCheckedChange={(v) => { if (!bedLeasePP) patchRow(row.key, { recurring_enabled: v }); }}
                                    disabled={bedLeasePP}
                                  />
                                  {bedLeasePP ? "Recurring locked off (bed lease)" : "Recurring billing enabled"}
                                </label>
                                <label className="flex items-center gap-2 text-xs cursor-pointer">
                                  <input
                                    type="radio"
                                    name="reactivate-primary"
                                    className="h-4 w-4"
                                    checked={!!row.is_primary}
                                    onChange={() => setPrimary(row.key)}
                                  />
                                  Primary payer
                                </label>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <Separator />

                <div>
                  <Label className="text-sm">Add a payer this resident never had</Label>
                  <div className="flex items-center gap-2 mt-1">
                    <Select value="" onValueChange={addPayerRow} disabled={availableAliases.length === 0}>
                      <SelectTrigger className="flex-1">
                        <SelectValue
                          placeholder={
                            availableAliases.length ? "Choose a payer to add" : "All payers already listed"
                          }
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {availableAliases.map((a) => (
                          <SelectItem key={a.id} value={a.id}>{a.alias}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Plus className="w-4 h-4 text-muted-foreground shrink-0" />
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Adding a payer creates a brand-new billing profile, which may trigger catch-up
                    invoicing. The preview will spell this out before anything is saved.
                  </p>
                </div>

                {payerErrors.length > 0 && (
                  <div className="text-xs text-muted-foreground space-y-0.5">
                    {payerErrors.map((e, i) => (
                      <p key={i} className="flex items-start gap-1.5">
                        <span className="text-amber-500">•</span>
                        {e}
                      </p>
                    ))}
                  </div>
                )}
              </>
            )}

            {/* ── STEP 3 — PREVIEW (mandatory dry run) ────────────────────── */}
            {step === 3 && (
              <>
                {previewLoading && (
                  <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                    <Loader2 className="w-4 h-4 animate-spin" /> Running preview…
                  </div>
                )}

                {previewError && (
                  <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 space-y-2 text-sm text-destructive">
                    <p className="font-medium flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4" /> Preview failed
                    </p>
                    <p className="text-xs">{previewError}</p>
                    <Button size="sm" variant="outline" onClick={() => runPreview()}>Retry preview</Button>
                  </div>
                )}

                {preview && !previewLoading && (
                  <>
                    <div className="rounded-md bg-muted/60 p-3 text-sm space-y-2">
                      <p className="font-medium">{preview.resident?.name || residentName}</p>
                      <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                        <div>
                          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Status</p>
                          <p className="capitalize">
                            {prettyStatus(preview.resident?.previous_status)}
                            <ArrowRight className="w-3.5 h-3.5 inline mx-1.5 text-muted-foreground" />
                            <span className="font-medium">{prettyStatus(preview.resident?.new_status || "active")}</span>
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Move-in</p>
                          <p>
                            {safeDate(preview.resident?.previous_move_in)}
                            <ArrowRight className="w-3.5 h-3.5 inline mx-1.5 text-muted-foreground" />
                            <span className="font-medium">
                              {safeDate(preview.resident?.new_move_in || moveInDate)}
                              {moveInTime ? ` at ${moveInTime}` : ""}
                            </span>
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Home</p>
                          <p className="font-medium">
                            {selectedHome ? facilityLabel(selectedHome) : preview.resident?.facility || "—"}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">LLC</p>
                          <p className="font-medium">{preview.resident?.llc_id || "—"}</p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Stay number</p>
                          <p className="font-medium">{preview.stay_number ?? "—"}</p>
                        </div>
                        <div>
                          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Bed</p>
                          <p className="font-medium">
                            {preview.bed
                              ? bedLabel({ room_number: preview.bed.room, bed_label: preview.bed.bed })
                              : "Not assigned"}
                          </p>
                        </div>
                      </div>
                      <div className="text-xs text-muted-foreground pt-1">
                        {preview.profiles_reactivated ?? 0} profile(s) reactivated ·{" "}
                        {preview.profiles_created ?? 0} new profile(s) created
                      </div>
                    </div>

                    {warnings.length > 0 && (
                      <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2">
                        <p className="text-sm font-semibold text-amber-900 flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4" /> Warnings
                        </p>
                        <ul className="text-xs text-amber-900 space-y-1 ml-4 list-disc">
                          {warnings.map((w, i) => <li key={i}>{w}</li>)}
                        </ul>
                        {needsAck && (
                          <label className="flex items-start gap-2 pt-1 cursor-pointer">
                            <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} className="mt-0.5" />
                            <span className="text-xs text-amber-900 font-medium">
                              I understand new billing profiles may trigger catch-up invoicing.
                            </span>
                          </label>
                        )}
                      </div>
                    )}

                    {Array.isArray(preview.actions) && preview.actions.length > 0 && (
                      <div>
                        <p className="text-[11px] uppercase tracking-wide text-muted-foreground mb-1">
                          What will happen
                        </p>
                        <ul className="text-xs text-muted-foreground space-y-0.5 ml-4 list-disc">
                          {preview.actions.map((a, i) => <li key={i}>{describeAction(a)}</li>)}
                        </ul>
                      </div>
                    )}

                    <div className="p-2.5 rounded bg-muted text-xs text-muted-foreground">
                      Preview only — the database rolled these changes back. Nothing has been saved.
                    </div>
                  </>
                )}
              </>
            )}

            {/* ── STEP 4 — CONFIRM ────────────────────────────────────────── */}
            {step === 4 && (
              <>
                <div className="rounded-md border p-3 text-sm space-y-1.5">
                  <p className="font-medium">Ready to reactivate {residentName}</p>
                  <p className="text-muted-foreground">
                    {selectedHome ? facilityLabel(selectedHome) : "—"} ·{" "}
                    {selectedBed ? bedLabel(selectedBed) : "no bed"} · moving in {safeDate(moveInDate)}
                    {moveInTime ? ` at ${moveInTime}` : ""}
                  </p>
                  <p className="text-muted-foreground">
                    {enabledRows.length} payer profile(s):{" "}
                    {enabledRows
                      .map((r) => `${r.payer_name} ${fmtMoney(r.rate_amount)}${r.is_primary ? " (primary)" : ""}`)
                      .join(", ") || "none"}
                  </p>
                  {overrideActive && (
                    <p className="text-amber-700 text-xs">
                      Do Not Readmit override will be applied and the flag cleared.
                    </p>
                  )}
                </div>

                <div className="p-2.5 rounded bg-muted text-xs text-muted-foreground">
                  Confirming writes the new stay, flips the resident to active, and re-opens billing.
                </div>

                {commitError && (
                  <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                    {commitError}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={committing}>
            Cancel
          </Button>
          {!block && step > 1 && (
            <Button variant="outline" onClick={goBack} disabled={committing || previewLoading}>
              Back
            </Button>
          )}
          {!block && step < 4 && (
            <Button onClick={goNext} disabled={nextDisabled || previewLoading}>
              {step === 2 ? "Preview" : "Next"}
            </Button>
          )}
          {!block && step === 4 && (
            <Button
              onClick={handleCommit}
              disabled={!canCommit}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {committing ? (
                <><Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> Reactivating…</>
              ) : (
                <><CheckCircle2 className="w-4 h-4 mr-1.5" /> Confirm reactivation</>
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
