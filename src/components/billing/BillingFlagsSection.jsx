import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Plus, X, Lock, ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { laDateOf } from "@/lib/dateLA";
import {
  getBillingFlagChipClass,
  makeResidentFlagComparator,
} from "@/lib/billingFlags";

// The Income Status group is is_system: its flags are set entirely by
// sync_resident_billing_flags() from resident.income_setup_status, so it is
// never offered in the picker. Derived flags are excluded the same way,
// group-independent, via billing_flag.is_derived.
const DERIVED_CHIP_TITLE = "Set automatically from the billing profile.";

// Free-text flags land in the `custom` group at the catalog default color.
const CUSTOM_GROUP_KEY = "custom";
const CUSTOM_FLAG_COLOR = "slate";

// Said in the dismiss dialog for every derived flag, under whatever the catalog
// `description` says. sync_resident_billing_flags() skips rows with a
// dismissed_at, so this promise is the database's, not the UI's.
const DISMISS_EXPLAINER =
  "This flag is set automatically. Dismissing it hides it for this resident only " +
  "and it will not come back on the nightly sync.";

// Dismissing a flag hides a LABEL. It does not change what the resident is
// billed, so for the two rules where the label and the billing usually move
// together, point at the control that actually moves the billing.
const DISMISS_NUDGES = {
  charity:
    "If this resident is no longer charity, use Change Payer on the Billing tab instead — " +
    "that updates billing. Dismissing only hides the label.",
  income_none:
    "If income is established, set Income Setup to 'Established' on the Billing tab instead. " +
    "That clears this flag on its own.",
};

// dismissed_at is a timestamptz; laDateOf reduces it to the Pacific calendar
// day it happened on (never a UTC ISO slice — see CLAUDE.md §3.10).
function fmtDismissedOn(value) {
  const day = laDateOf(value);
  if (!day) return null;
  try { return format(parseISO(day), "MMM d, yyyy"); } catch { return day; }
}

/**
 * BILLING FLAGS — the resident's billing-flag chips.
 *
 * Mirrors HealthFlagsSection's chip + "Add flag" modal interaction, but reads
 * its color from the `billing_flag.color` COLUMN (see src/lib/billingFlags.js)
 * rather than a name-keyed map, so a flag an admin adds in Settings renders in
 * its chosen color instead of gray.
 *
 * Two derived-vs-manual rules the UI must never break:
 *   - source='derived' chips are computed server-side by
 *     sync_resident_billing_flags(). They keep the lock icon and this component
 *     never computes one itself — but a wrong one can be DISMISSED (see below),
 *     which is a write to the row's dismissed_* columns, never a delete.
 *   - a 'single' select_mode group holds at most one MANUAL flag; picking a new
 *     one replaces the old (delete, then insert). Derived rows are never
 *     deleted by that replacement.
 *
 * DISMISSAL, AND WHY IT IS NOT A DELETE. A derived row deleted here would be
 * recomputed and re-added by the next sync, so the chip would come back and the
 * operator would learn the control is a lie. Instead the row stays and carries
 * dismissed_at / dismissed_by / dismissed_reason; sync_resident_billing_flags()
 * leaves a dismissed row alone. Undo clears the three columns and the chip
 * returns immediately — the row never left.
 *
 * @param {string}  residentId
 * @param {"full"|"compact"} variant  "compact" = read-only echo (chips only)
 * @param {boolean} showHeading       render the "BILLING FLAGS" label
 */
export default function BillingFlagsSection({ residentId, variant = "full", showHeading = true }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualUser } = useAuth();
  const readOnly = variant === "compact";
  const [addOpen, setAddOpen] = useState(false);
  const [newFlagName, setNewFlagName] = useState("");
  // The resident_billing_flag row awaiting a dismissal reason, and the reason.
  const [dismissTarget, setDismissTarget] = useState(null);
  const [dismissReason, setDismissReason] = useState("");
  const [showDismissed, setShowDismissed] = useState(false);

  const { data: residentFlags = [] } = useQuery({
    queryKey: ["resident-billing-flags", residentId],
    queryFn: () => base44.entities.ResidentBillingFlag.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const { data: groups = [] } = useQuery({
    queryKey: ["billing-flag-groups"],
    queryFn: () => base44.entities.BillingFlagGroup.list("sort_order"),
    staleTime: 300000,
  });

  const { data: allFlags = [] } = useQuery({
    queryKey: ["billing-flags"],
    queryFn: () => base44.entities.BillingFlag.list("sort_order"),
    staleTime: 300000,
  });

  const flagById = useMemo(
    () => Object.fromEntries(allFlags.map(f => [f.id, f])),
    [allFlags],
  );
  const groupByKey = useMemo(
    () => Object.fromEntries(groups.map(g => [g.key, g])),
    [groups],
  );

  const sortedFlags = useMemo(
    () => [...residentFlags].sort(makeResidentFlagComparator(flagById, groupByKey)),
    [residentFlags, flagById, groupByKey],
  );

  // A dismissed row is still a row — it just stops being a chip.
  const activeFlags = useMemo(
    () => sortedFlags.filter(rf => !rf.dismissed_at),
    [sortedFlags],
  );
  const dismissedFlags = useMemo(
    () => sortedFlags.filter(rf => !!rf.dismissed_at),
    [sortedFlags],
  );

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["resident-billing-flags", residentId] });
  };

  // Attach one flag. For a 'single' group the resident's existing MANUAL flag
  // in that group is removed first — derived rows are left alone, because the
  // sync function owns them.
  const attachFlag = async (flag) => {
    const group = groupByKey[flag.group_key];
    if (group?.select_mode === "single") {
      const replaced = residentFlags.filter(rf => {
        if (rf.source !== "manual") return false;
        const existing = flagById[rf.billing_flag_id];
        return (existing?.group_key || rf.group_key) === flag.group_key;
      });
      for (const rf of replaced) {
        await base44.entities.ResidentBillingFlag.delete(rf.id);
      }
    }
    // billing_flag_name / group_key are denormalized on purpose — list views
    // read them without joining the catalog, so always write both.
    return base44.entities.ResidentBillingFlag.create({
      resident_id: residentId,
      billing_flag_id: flag.id,
      billing_flag_name: flag.name,
      group_key: flag.group_key,
      source: "manual",
      created_by: actualUser?.email || actualUser?.full_name || null,
    });
  };

  const addFlagMutation = useMutation({
    mutationFn: (flagId) => {
      const flag = allFlags.find(f => f.id === flagId);
      if (!flag) throw new Error("Flag not found");
      return attachFlag(flag);
    },
    onSuccess: () => { invalidate(); setAddOpen(false); },
    onError: (err) => toast({ title: "Could not add flag", description: err.message, variant: "destructive" }),
  });

  const removeFlagMutation = useMutation({
    mutationFn: (id) => base44.entities.ResidentBillingFlag.delete(id),
    onSuccess: invalidate,
    onError: (err) => toast({ title: "Could not remove flag", description: err.message, variant: "destructive" }),
  });

  // Dismiss / undo — an UPDATE of the three dismissed_* columns, never a delete.
  const dismissFlagMutation = useMutation({
    mutationFn: ({ id, reason }) =>
      base44.entities.ResidentBillingFlag.update(id, {
        dismissed_at: new Date().toISOString(),
        dismissed_by: actualUser?.email || actualUser?.full_name || null,
        dismissed_reason: reason,
      }),
    onSuccess: () => {
      invalidate();
      setDismissTarget(null);
      setDismissReason("");
      toast({ title: "Flag dismissed" });
    },
    onError: (err) => toast({ title: "Could not dismiss flag", description: err.message, variant: "destructive" }),
  });

  const undismissFlagMutation = useMutation({
    mutationFn: (id) =>
      base44.entities.ResidentBillingFlag.update(id, {
        dismissed_at: null,
        dismissed_by: null,
        dismissed_reason: null,
      }),
    onSuccess: () => { invalidate(); toast({ title: "Flag restored" }); },
    onError: (err) => toast({ title: "Could not restore flag", description: err.message, variant: "destructive" }),
  });

  // "Other (type a name)": reuse an existing catalog flag when the name already
  // exists (case-insensitive), otherwise create one in the custom group.
  const createAndAddFlagMutation = useMutation({
    mutationFn: async () => {
      const name = newFlagName.trim();
      if (!name) throw new Error("Enter a name");
      const existing = allFlags.find(f => (f.name || "").toLowerCase() === name.toLowerCase());
      const flag = existing || await base44.entities.BillingFlag.create({
        name,
        group_key: CUSTOM_GROUP_KEY,
        color: CUSTOM_FLAG_COLOR,
      });
      if (residentFlags.some(rf => rf.billing_flag_id === flag.id)) {
        throw new Error("This resident already has that flag");
      }
      return attachFlag(flag);
    },
    onSuccess: () => {
      invalidate();
      qc.invalidateQueries({ queryKey: ["billing-flags"] });
      setNewFlagName("");
      setAddOpen(false);
    },
    onError: (err) => toast({ title: "Could not add flag", description: err.message, variant: "destructive" }),
  });

  // Pickable catalog: active, not already on the resident, not derived, and not
  // in a system group (Income Status is driven entirely by the sync function).
  const activeIds = new Set(residentFlags.map(f => f.billing_flag_id));
  const pickableGroups = useMemo(() => {
    return groups
      .filter(g => !g.is_system)
      .map(g => ({
        group: g,
        flags: allFlags
          .filter(f => f.group_key === g.key && f.is_active !== false && !f.is_derived && !activeIds.has(f.id))
          .sort((a, b) => (a.sort_order ?? 9999) - (b.sort_order ?? 9999)),
      }))
      .filter(entry => entry.flags.length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, allFlags, residentFlags]);

  const openDismiss = (rf) => {
    setDismissTarget(rf);
    setDismissReason("");
  };

  const dismissFlag = dismissTarget ? flagById[dismissTarget.billing_flag_id] : null;
  const dismissLabel =
    dismissFlag?.name || dismissTarget?.billing_flag_name || dismissTarget?.billing_flag_id || "";
  const dismissNudge = dismissFlag?.derived_rule_key
    ? DISMISS_NUDGES[dismissFlag.derived_rule_key]
    : null;

  const chips = (
    <div className="flex items-center gap-2 flex-wrap">
      {activeFlags.length === 0 && (
        <span className="text-xs text-muted-foreground italic">No billing flags set.</span>
      )}
      {activeFlags.map(rf => {
        const flag = flagById[rf.billing_flag_id];
        const label = flag?.name || rf.billing_flag_name || rf.billing_flag_id;
        const isDerived = rf.source === "derived";
        return (
          <Badge
            key={rf.id}
            title={isDerived ? DERIVED_CHIP_TITLE : (flag?.description || undefined)}
            className={`gap-1 ${readOnly ? "" : "pr-1"} border-transparent ${getBillingFlagChipClass(flag?.color)}`}
          >
            {isDerived && <Lock className="w-3 h-3 opacity-80" aria-hidden="true" />}
            {label}
            {!readOnly && (
              <button
                type="button"
                aria-label={isDerived ? `Dismiss ${label}` : `Remove ${label}`}
                title={isDerived ? "Dismiss this flag for this resident" : undefined}
                onClick={() => (isDerived ? openDismiss(rf) : removeFlagMutation.mutate(rf.id))}
                className="ml-0.5 rounded-full hover:bg-black/20"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </Badge>
        );
      })}
      {!readOnly && (
        <Button size="sm" variant="ghost" className="h-6 text-xs text-muted-foreground" onClick={() => setAddOpen(true)}>
          <Plus className="w-3 h-3 mr-1" />Add flag
        </Button>
      )}
    </div>
  );

  return (
    <div>
      {showHeading && (
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
          Billing Flags
        </p>
      )}
      {chips}

      {/* Dismissed rows — collapsed by default so they never compete with the
          chips, but reachable, because an unexplained missing flag is worse
          than a visible one. */}
      {dismissedFlags.length > 0 && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowDismissed(s => !s)}
            className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
          >
            {dismissedFlags.length} dismissed flag{dismissedFlags.length === 1 ? "" : "s"}
            {showDismissed ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
          {showDismissed && (
            <ul className="mt-1.5 space-y-1.5">
              {dismissedFlags.map(rf => {
                const flag = flagById[rf.billing_flag_id];
                const label = flag?.name || rf.billing_flag_name || rf.billing_flag_id;
                const on = fmtDismissedOn(rf.dismissed_at);
                return (
                  <li key={rf.id} className="text-xs text-muted-foreground flex items-start gap-2">
                    <div className="min-w-0">
                      <span className="font-medium text-foreground">{label}</span>
                      {rf.dismissed_reason ? <> — {rf.dismissed_reason}</> : null}
                      <div>
                        {rf.dismissed_by || "unknown"}
                        {on ? ` · ${on}` : ""}
                      </div>
                    </div>
                    {!readOnly && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-5 px-1.5 text-xs shrink-0"
                        disabled={undismissFlagMutation.isPending}
                        onClick={() => undismissFlagMutation.mutate(rf.id)}
                      >
                        Undo
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {/* Dismiss dialog — derived chips only. A reason is required: the next
          person to read this resident needs to know why the computed label is
          not showing. */}
      {!readOnly && (
        <Dialog open={!!dismissTarget} onOpenChange={(open) => { if (!open) { setDismissTarget(null); setDismissReason(""); } }}>
          <DialogContent className="max-w-sm">
            <DialogHeader><DialogTitle>Dismiss this flag?</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div>
                <p className="text-sm font-medium">{dismissLabel}</p>
                {dismissFlag?.description && (
                  <p className="text-xs text-muted-foreground mt-1">{dismissFlag.description}</p>
                )}
                <p className="text-xs text-muted-foreground mt-1">{DISMISS_EXPLAINER}</p>
              </div>

              {dismissNudge && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
                  {dismissNudge}
                </p>
              )}

              <div>
                <Label htmlFor="dismiss-reason">Reason</Label>
                <Textarea
                  id="dismiss-reason"
                  className="mt-1"
                  rows={3}
                  placeholder="Why is this flag wrong for this resident?"
                  value={dismissReason}
                  onChange={e => setDismissReason(e.target.value)}
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setDismissTarget(null); setDismissReason(""); }}>
                Cancel
              </Button>
              <Button
                disabled={!dismissReason.trim() || dismissFlagMutation.isPending}
                onClick={() => dismissFlagMutation.mutate({ id: dismissTarget.id, reason: dismissReason.trim() })}
              >
                {dismissFlagMutation.isPending ? "Saving..." : "Dismiss flag"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {!readOnly && (
        <Dialog open={addOpen} onOpenChange={setAddOpen}>
          <DialogContent className="max-w-sm max-h-[80vh] overflow-y-auto">
            <DialogHeader><DialogTitle>Add Billing Flag</DialogTitle></DialogHeader>
            <div className="space-y-4">
              {pickableGroups.length === 0 && (
                <p className="text-xs text-muted-foreground italic">
                  Every available flag is already on this resident.
                </p>
              )}
              {pickableGroups.map(({ group, flags }) => (
                <div key={group.key}>
                  <Label className="mb-2 block">{group.label}</Label>
                  <div className="flex flex-wrap gap-2">
                    {flags.map(f => (
                      <Button
                        key={f.id}
                        size="sm"
                        title={f.description || undefined}
                        className={`h-7 text-xs border-transparent ${getBillingFlagChipClass(f.color)}`}
                        disabled={addFlagMutation.isPending}
                        onClick={() => addFlagMutation.mutate(f.id)}
                      >
                        {f.name}
                      </Button>
                    ))}
                  </div>
                  {group.select_mode === "single" && (
                    <p className="text-xs text-muted-foreground mt-1">
                      One only — picking a new flag replaces the current one.
                    </p>
                  )}
                </div>
              ))}
              <div>
                <Label>Other (type a name)</Label>
                <div className="flex gap-2 mt-1">
                  <Input
                    placeholder="e.g. Run ACH on the 3rd"
                    value={newFlagName}
                    onChange={e => setNewFlagName(e.target.value)}
                  />
                  <Button
                    onClick={() => createAndAddFlagMutation.mutate()}
                    disabled={!newFlagName.trim() || createAndAddFlagMutation.isPending}
                  >
                    Add
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground mt-1">Saved under Custom.</p>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAddOpen(false)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
