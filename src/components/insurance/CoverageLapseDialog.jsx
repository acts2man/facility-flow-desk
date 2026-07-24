import React, { useState, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { aliasForProfile, isMasterCare } from "@/lib/payerCanonical";
import { isMCWrapPacketResident } from "@/lib/wrapPacket";

const LAPSE_REASONS = [
  { value: "medi_cal_terminated", label: "Medi-Cal terminated" },
  { value: "eligibility_lapsed",  label: "Eligibility lapsed" },
  { value: "other",               label: "Other" },
];

// eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
const todayStr = () => new Date().toISOString().slice(0, 10);

// True when a profile is backed by a MasterCare payer (canonical first, with a
// name/payer_type fallback for profiles whose alias isn't resolvable).
function isMasterCareProfile(profile, aliases) {
  const alias = aliasForProfile(profile, aliases);
  if (isMasterCare(alias)) return true;
  const hay = `${alias?.alias || profile.payer_name || ""} ${profile.payer_type || ""}`.toLowerCase();
  return hay.includes("mastercare");
}

/**
 * Coverage-lapse dialog — clones the HoldEventDialog open/close pattern.
 *  - mode="lapse":       open a CoverageLapseEvent + PAUSE the resident's active
 *                        MasterCare billing (recurring_enabled/billing_active=false).
 *  - mode="reestablish": close the open event, flag a re-wrap for MC residents,
 *                        and LEAVE billing paused.
 */
export default function CoverageLapseDialog({ open, onOpenChange, mode, resident, billingProfiles = [], activeLapseEvent }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();

  const [reason, setReason] = useState("medi_cal_terminated");
  const [notes, setNotes] = useState("");
  const [lapseStart, setLapseStart] = useState(todayStr());
  const [lapseEnd, setLapseEnd] = useState(todayStr());
  const [saving, setSaving] = useState(false);

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });

  useEffect(() => {
    if (!open) return;
    if (mode === "lapse") { setReason("medi_cal_terminated"); setNotes(""); setLapseStart(todayStr()); }
    else { setNotes(""); setLapseEnd(todayStr()); }
  }, [open, mode]);

  // The resident's ACTIVE MasterCare profiles — the only ones we pause.
  const mcActiveProfiles = useMemo(
    () => billingProfiles.filter(p => p.status === "active" && isMasterCareProfile(p, payerAliases)),
    [billingProfiles, payerAliases],
  );
  const primaryMC = useMemo(
    () => mcActiveProfiles.find(p => p.is_primary) || mcActiveProfiles[0] || null,
    [mcActiveProfiles],
  );
  // Primary MasterCare alias — for the event payer fields + wrap-resident check.
  const primaryAlias = useMemo(() => {
    const fromProfile = primaryMC ? aliasForProfile(primaryMC, payerAliases) : null;
    if (fromProfile) return fromProfile;
    if (activeLapseEvent?.payer_alias_canonical) {
      return payerAliases.find(a => a.canonical === activeLapseEvent.payer_alias_canonical) || null;
    }
    return null;
  }, [primaryMC, payerAliases, activeLapseEvent]);

  const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "this resident";

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["coverage-lapse", resident?.id] });
    qc.invalidateQueries({ queryKey: ["billing-profiles", resident?.id] });
    qc.invalidateQueries({ queryKey: ["billing-profiles"] });
    qc.invalidateQueries({ queryKey: ["residents"] });
  };

  const handleLapse = async () => {
    if (!resident?.id) return;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      await base44.entities.CoverageLapseEvent.create({
        resident_id: resident.id,
        billing_profile_id: primaryMC?.id || null,
        payer_alias_id: primaryAlias?.id || primaryMC?.payer_alias_id || null,
        payer_alias_canonical: primaryAlias?.canonical || null,
        payer_name: primaryAlias?.alias || primaryMC?.payer_name || null,
        status: "open",
        lapse_start_date: lapseStart,
        reason,
        notes: notes || null,
        reason_history: [{ reason, notes: notes || null, changed_at: now }],
        paused_billing: mcActiveProfiles.length > 0,
        created_by: user?.email || "unknown",
      });

      // PAUSE billing on the active MasterCare profiles ONLY (ChangePayerDialog
      // data-only pattern). Never touch private-pay or other payers.
      await Promise.all(
        mcActiveProfiles.map(p =>
          base44.entities.BillingProfile.update(p.id, { recurring_enabled: false, billing_active: false }),
        ),
      );

      invalidate();
      toast({ title: "Coverage marked lapsed", description: mcActiveProfiles.length ? "MasterCare billing paused." : "No active MasterCare profile to pause." });
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleReestablish = async () => {
    if (!activeLapseEvent?.id) return;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const history = [...(activeLapseEvent.reason_history || [])];
      history.push({ reason: "reestablished", notes: notes || null, changed_at: now });
      await base44.entities.CoverageLapseEvent.update(activeLapseEvent.id, {
        status: "closed",
        lapse_end_date: lapseEnd,
        reason_history: history,
        notes: notes || activeLapseEvent.notes || null,
      });

      // Flag a re-wrap for MasterCare residents: reset wrap_packet_submitted so the
      // existing wrap flow (checklist/alerts) re-drives "needs re-wrap". Do NOT
      // resume billing — it stays paused until the wrap is redone.
      if (isMCWrapPacketResident(primaryAlias)) {
        await base44.entities.Resident.update(resident.id, {
          wrap_packet_submitted: false,
          wrap_packet_resolved_at: null,
        });
      }

      invalidate();
      toast({ title: "Coverage re-established", description: "Billing stays paused until the wrap is redone." });
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const isLapse = mode === "lapse";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{isLapse ? "Mark Coverage Lapsed" : "Mark Coverage Re-established"}</DialogTitle>
        </DialogHeader>

        {isLapse ? (
          <div className="space-y-4">
            <div>
              <Label>Reason *</Label>
              <Select value={reason} onValueChange={setReason}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {LAPSE_REASONS.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Lapse Start Date *</Label>
              <Input type="date" value={lapseStart} onChange={e => setLapseStart(e.target.value)} className="mt-1" />
            </div>
            <div>
              <Label>Notes</Label>
              <Textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes..." className="mt-1 min-h-[70px]" />
            </div>
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              This pauses MasterCare billing for <strong>{residentName}</strong> until coverage is re-established.
              {mcActiveProfiles.length === 0 && (
                <p className="mt-1 text-xs text-amber-700">No active MasterCare profile found — the lapse will be recorded, but no billing will change.</p>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <Label>Re-established Date *</Label>
              <Input type="date" value={lapseEnd} onChange={e => setLapseEnd(e.target.value)} className="mt-1" />
            </div>
            <div>
              <Label>Notes</Label>
              <Textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes..." className="mt-1 min-h-[70px]" />
            </div>
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              Billing stays paused; this resident needs their wrap redone before MC billing resumes.
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          {isLapse ? (
            <Button onClick={handleLapse} disabled={saving || !lapseStart}>
              {saving ? "Saving..." : "Mark Lapsed & Pause Billing"}
            </Button>
          ) : (
            <Button onClick={handleReestablish} disabled={saving || !lapseEnd}>
              {saving ? "Saving..." : "Mark Re-established"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
