import React, { useState, useMemo, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { CheckCircle2, BedDouble, ArrowRight, AlertTriangle } from "lucide-react";
import { format, parseISO } from "date-fns";

/**
 * TransferDialog — CLEAN ARCHITECTURE (April 2026 rewrite)
 *
 * Does ONLY three things on transfer:
 *   1. Close the old Assignment (end_date = transfer_date - 1, status = completed)
 *   2. Open a new Assignment (start_date = transfer_date, status = active)
 *   3. Generate final invoices for arrears profiles at the old facility
 *
 * Does NOT touch BillingProfiles. Profiles are resident-level and persist
 * across transfers. Facility attribution lives on Assignment (for segments)
 * and on Invoice (stamped at creation).
 *
 * Transfer date semantics: transfer_date = FIRST day at the new facility.
 *   - Old facility last day = transfer_date - 1
 *   - New facility first day = transfer_date
 *   - No overlap, no gap.
 */
export default function TransferDialog({ open, onOpenChange, resident, activeAssignment, activeBed, activeRoom, activeFacility }) {
  const [facilityId, setFacilityId] = useState("");
  const [roomId, setRoomId] = useState("");
  const [bedId, setBedId] = useState("");
  const [transferDate, setTransferDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [done, setDone] = useState(false);
  const [holdWarningConfirmed, setHoldWarningConfirmed] = useState(false);
  const [result, setResult] = useState(null);
  const isSubmittingRef = useRef(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list(), enabled: open });
  const { data: rooms = [] } = useQuery({ queryKey: ["all-rooms"], queryFn: () => base44.entities.Room.list(), enabled: open });
  const { data: beds = [] } = useQuery({ queryKey: ["all-beds"], queryFn: () => base44.entities.Bed.list(), enabled: open });
  const { data: activeAssignments = [] } = useQuery({ queryKey: ["active-assignments"], queryFn: () => base44.entities.Assignment.filter({ status: "active" }), enabled: open });
  const { data: activeHolds = [] } = useQuery({ queryKey: ["resident-active-holds", resident?.id], queryFn: () => base44.entities.ResidentHoldEvent.filter({ resident_id: resident.id, status: "active" }), enabled: open && !!resident?.id });

  const facilitiesWithLLC = useMemo(() => facilities.filter(f => f.llc_id), [facilities]);
  const hasActiveHold = activeHolds.length > 0;
  const occupiedBedIds = useMemo(() => new Set(activeAssignments.map(a => a.bed_id)), [activeAssignments]);
  const filteredRooms = useMemo(() => rooms.filter(r => r.facility_id === facilityId), [rooms, facilityId]);
  const filteredBeds = useMemo(
    () => beds.filter(b => b.room_id === roomId && !occupiedBedIds.has(b.id) && b.id !== activeBed?.id),
    [beds, roomId, occupiedBedIds, activeBed]
  );

  const selectedBed = useMemo(() => beds.find(b => b.id === bedId), [beds, bedId]);
  const selectedRoom = useMemo(() => rooms.find(r => r.id === roomId), [rooms, roomId]);
  const selectedFacility = useMemo(() => facilities.find(f => f.id === facilityId), [facilities, facilityId]);

  const handleFacilityChange = (v) => { setFacilityId(v); setRoomId(""); setBedId(""); };
  const handleRoomChange = (v) => { setRoomId(v); setBedId(""); };

  // Derive yesterday (old facility's last day) from transfer_date
  const yesterdayFromTransferDate = useMemo(() => {
    if (!transferDate) return null;
    const dt = parseISO(transferDate);
    dt.setDate(dt.getDate() - 1);
    return format(dt, "yyyy-MM-dd");
  }, [transferDate]);

  const handleTransferClick = () => {
    if (isSubmittingRef.current) return;
    if (transferMutation.isPending) return;
    if (hasActiveHold && !holdWarningConfirmed) {
      setHoldWarningConfirmed(true);
      return;
    }
    isSubmittingRef.current = true;
    transferMutation.mutate();
  };

  const transferMutation = useMutation({
    mutationFn: async () => {
      const startTs = new Date().toISOString();
      console.log(`[Transfer] ============ STARTED ${startTs} resident=${resident.id} ============`);

      // ── VALIDATIONS ──────────────────────────────────────────────────────
      if (!bedId) throw new Error("Please select a destination bed.");
      if (!activeAssignment) throw new Error("No active assignment found.");
      if (!transferDate) throw new Error("Please enter a transfer date.");
      if (!activeFacility?.id) throw new Error("Missing current facility context.");

      const oldFacilityId = activeFacility.id;
      const transferDateStr = transferDate;
      const yesterdayStr = yesterdayFromTransferDate;

      console.log(`[Transfer] transfer_date=${transferDateStr} (new fac first day) | yesterday=${yesterdayStr} (old fac last day)`);

      // ── STEP 1: Close old assignment + free old bed ──────────────────────
      console.log(`[Transfer] Step 1: Closing old assignment ${activeAssignment.id} with end_date=${yesterdayStr}`);
      await base44.entities.Assignment.update(activeAssignment.id, {
        end_date: yesterdayStr,
        status: "completed",
      });
      if (activeBed) {
        await base44.entities.Bed.update(activeBed.id, { status: "vacant" });
      }

      // ── STEP 2: Open new assignment + mark new bed occupied ──────────────
      console.log(`[Transfer] Step 2: Creating new assignment start_date=${transferDateStr} bed=${bedId}`);
      const newAssignment = await base44.entities.Assignment.create({
        resident_id: resident.id,
        bed_id: bedId,
        start_date: transferDateStr,
        status: "active",
      });
      await base44.entities.Bed.update(bedId, { status: "occupied" });

      // ── STEP 3: Generate final invoices for arrears profiles at OLD facility ─
      //
      // This is NON-BLOCKING. If invoice generation fails, the transfer itself
      // still completes. The user can retry invoicing manually from the resident
      // profile. We do NOT let invoice problems prevent the location change.
      let invoiceResult = null;
      try {
        console.log(`[Transfer] Step 3: Generating final invoices for old facility ${oldFacilityId}`);
        const invoiceRes = await base44.functions.invoke('generateTransferFinalInvoice', {
          resident_id: resident.id,
          old_facility_id: oldFacilityId,
          transfer_date: transferDateStr,
        });
        invoiceResult = invoiceRes?.data || invoiceRes;
        console.log(`[Transfer] Step 3 result:`, JSON.stringify(invoiceResult));
      } catch (err) {
        console.warn(`[Transfer] Step 3 failed (non-blocking):`, err?.message || err);
        invoiceResult = { error: err?.message || String(err) };
      }

      // ── STEP 4: Sync resident.assigned_facility_id + llc_id ──────────────
      // This MUST run AFTER invoice generation because the invoice needs
      // the OLD llc_id context (which lives on the resident record until we sync).
      console.log(`[Transfer] Step 4: Syncing resident facility + llc_id from new assignment`);
      await base44.functions.invoke('syncResidentFromAssignment', {
        resident_id: resident.id,
        bed_id: bedId,
      });

      const endTs = new Date().toISOString();
      console.log(`[Transfer] ============ COMPLETED ${endTs} resident=${resident.id} ============`);

      return {
        newAssignmentId: newAssignment?.id,
        oldFacilityId,
        transferDate: transferDateStr,
        invoiceResult,
      };
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["resident-assignments", resident.id] });
      qc.invalidateQueries({ queryKey: ["active-assignments"] });
      qc.invalidateQueries({ queryKey: ["all-beds"] });
      qc.invalidateQueries({ queryKey: ["billing-profiles", resident.id] });
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      // Write to MoveHistory so the Transfers report page populates
      try {
        base44.entities.MoveHistory.create({
          resident_id: resident.id,
          from_facility_id: data?.oldFacilityId || activeFacility?.id || null,
          to_facility_id: facilityId,
          move_in_date: data?.transferDate || format(new Date(), "yyyy-MM-dd"),
          transfer_type: "in_house_transfer",
        }).catch(() => {}); // non-blocking, best-effort
      } catch (_) { /* never block onSuccess */ }
      isSubmittingRef.current = false;
      setResult(data);
      setDone(true);
    },
    onError: (err) => {
      isSubmittingRef.current = false;
      toast({ title: "Transfer failed", description: err.message, variant: "destructive" });
    },
  });

  const handleClose = () => {
    setFacilityId(""); setRoomId(""); setBedId("");
    setTransferDate(format(new Date(), "yyyy-MM-dd"));
    setDone(false); setHoldWarningConfirmed(false); setResult(null);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Transfer Resident</DialogTitle></DialogHeader>

        {done ? (
          <div className="flex flex-col items-center py-6 gap-3 text-center">
            <CheckCircle2 className="w-12 h-12 text-emerald-500" />
            <p className="font-semibold">Transfer complete!</p>
            <p className="text-sm text-muted-foreground">
              {resident.first_name} {resident.last_name} moved to{" "}
              {selectedFacility?.name} → Room {selectedRoom?.room_number} → Bed {selectedBed?.bed_label}
            </p>
            <p className="text-xs text-muted-foreground">
              Effective {result?.transferDate}
            </p>
            {result?.invoiceResult && (
              <div className="mt-2 text-xs text-left bg-muted p-3 rounded-md w-full">
                <p className="font-medium mb-1">Final invoice summary:</p>
                {result.invoiceResult.error ? (
                  <p className="text-amber-700">
                    ⚠ Invoice generation encountered an issue: {result.invoiceResult.error}
                    <br />You can retry from the resident's billing page.
                  </p>
                ) : (
                  <p className="text-muted-foreground">
                    {result.invoiceResult.invoices_generated || 0} invoice(s) generated,{" "}
                    {result.invoiceResult.invoices_skipped || 0} skipped
                  </p>
                )}
              </div>
            )}
            <Button onClick={handleClose}>Close</Button>
          </div>
        ) : (
          <>
            <div className="space-y-4">
              <div className="p-3 rounded-lg bg-muted text-sm">
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide mb-1">Current Placement</p>
                <p className="font-medium">
                  {activeFacility?.name || "—"} → Room {activeRoom?.room_number || "—"} → Bed {activeBed?.bed_label || "—"}
                </p>
              </div>

              <div className="flex items-center gap-2 text-muted-foreground text-sm">
                <ArrowRight className="w-4 h-4" />
                <span>Select new placement</span>
              </div>

              <div>
                <Label>Transfer Date *</Label>
                <Input
                  type="date"
                  value={transferDate}
                  onChange={(e) => setTransferDate(e.target.value)}
                />
                <p className="text-xs text-muted-foreground mt-1">
                  First day at the new facility. Old facility's last day will be {yesterdayFromTransferDate || "—"}.
                </p>
              </div>

              <div>
                <Label>New Facility *</Label>
                <Select value={facilityId} onValueChange={handleFacilityChange}>
                  <SelectTrigger><SelectValue placeholder="Choose facility" /></SelectTrigger>
                  <SelectContent>
                    {facilitiesWithLLC.length > 0 ? (
                      facilitiesWithLLC.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)
                    ) : (
                      <div className="p-2 text-xs text-muted-foreground">No facilities with LLC assigned</div>
                    )}
                  </SelectContent>
                </Select>
                {facilities.length > facilitiesWithLLC.length && (
                  <p className="text-xs text-amber-600 mt-1">⚠ {facilities.length - facilitiesWithLLC.length} facility(ies) missing LLC assignment</p>
                )}
              </div>

              <div>
                <Label>New Room *</Label>
                <Select value={roomId} onValueChange={handleRoomChange} disabled={!facilityId}>
                  <SelectTrigger><SelectValue placeholder={facilityId ? "Choose room" : "Select facility first"} /></SelectTrigger>
                  <SelectContent>
                    {filteredRooms.map(r => <SelectItem key={r.id} value={r.id}>Room {r.room_number}{r.floor ? ` (Floor ${r.floor})` : ""}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="flex items-center gap-1.5">
                  New Bed * <span className="text-xs text-muted-foreground font-normal">(vacant only)</span>
                </Label>
                <Select value={bedId} onValueChange={setBedId} disabled={!roomId}>
                  <SelectTrigger>
                    <SelectValue placeholder={roomId ? (filteredBeds.length ? "Choose bed" : "No vacant beds") : "Select room first"} />
                  </SelectTrigger>
                  <SelectContent>
                    {filteredBeds.map(b => (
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

              <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900">
                <p className="font-medium mb-1">What this transfer will do:</p>
                <ul className="space-y-0.5 ml-4 list-disc">
                  <li>Close current assignment with end date {yesterdayFromTransferDate || "—"}</li>
                  <li>Open new assignment at {selectedFacility?.name || "new facility"} starting {transferDate || "—"}</li>
                  <li>Generate final invoices for arrears payers at old facility (prepaid payers skip this)</li>
                  <li>Billing profiles are NOT modified — they stay active and follow the resident</li>
                </ul>
              </div>
            </div>

            {holdWarningConfirmed && hasActiveHold && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 space-y-2">
                <p className="text-sm font-semibold text-amber-900 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  Resident is currently on hold
                </p>
                <p className="text-xs text-amber-800">
                  This transfer will move them to a new facility while still on hold. Billing will remain paused until return.
                </p>
                <div className="flex gap-2 justify-end">
                  <Button size="sm" variant="outline" onClick={() => setHoldWarningConfirmed(false)}>Back</Button>
                  <Button size="sm" variant="default" onClick={() => { if (!transferMutation.isPending) transferMutation.mutate(); }} disabled={transferMutation.isPending}>
                    {transferMutation.isPending ? "Transferring..." : "Continue Transfer"}
                  </Button>
                </div>
              </div>
            )}

            {!holdWarningConfirmed && (
              <DialogFooter>
                <Button variant="outline" onClick={handleClose}>Cancel</Button>
                <Button onClick={handleTransferClick} disabled={!bedId || !transferDate || transferMutation.isPending}>
                  {transferMutation.isPending ? "Transferring..." : "Confirm Transfer"}
                </Button>
              </DialogFooter>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}