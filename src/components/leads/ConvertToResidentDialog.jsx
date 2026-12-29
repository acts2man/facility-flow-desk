import { dietFromAssessment } from "@/lib/residentDiet";
import React, { useState, useMemo, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { CheckCircle2, BedDouble } from "lucide-react";
import { format } from "date-fns";
import DoNotReadmitGuardDialog from "@/components/residents/DoNotReadmitGuardDialog";
import { isDoNotReadmit } from "@/lib/doNotReadmit";
import { useAuth } from "@/lib/AuthContext";
import { canConvertLeadToResident } from "@/lib/permissions";
import DuplicatePersonStop, { DuplicateReactivateHost } from "@/components/duplicates/DuplicatePersonStop";
import { returningResidentMatches, canConvertReturningResident, describeReturningMatch } from "@/lib/returningResident";
import { convertReturningResident } from "@/lib/returningResidentApi";
import { useDuplicatePersonCheck } from "@/hooks/useDuplicatePersonCheck";
import { isDuplicateError } from "@/lib/duplicateCheck";
import { pickableFacilities } from "@/lib/facilityPicker";

export default function ConvertToResidentDialog({ open, onOpenChange, lead }) {
  const [facilityId, setFacilityId] = useState("");
  const [roomId, setRoomId] = useState("");
  const [bedId, setBedId] = useState("");
  const [moveInDate, setMoveInDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [done, setDone] = useState(false);
  const [dnrGuardOpen, setDnrGuardOpen] = useState(false);
  // TKT-01067: when set, this conversion REACTIVATES that existing resident instead of creating one.
  const [returningResidentId, setReturningResidentId] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();
  const { functionalRole, additionalRoles = [], user: authUser, tabAccess = [] } = useAuth();
  // Same access as the /activation/:residentId route (where convert redirects).
  // Defense-in-depth: never let a user who can't reach the wizard trigger the
  // entity writes below — that would create a phantom resident and then bounce
  // them to "Access Denied".
  const canConvert = canConvertLeadToResident(functionalRole, authUser?.role, additionalRoles, tabAccess);
  // Duplicate person check — only when this conversion creates a resident.
  // The lead itself is excluded (and passed as source_lead_id so the
  // database guard ignores it too).
  const createsResident = open && !!lead && !lead.converted_resident_id;
  const dup = useDuplicatePersonCheck({
    firstName: lead?.first_name, lastName: lead?.last_name, dob: lead?.date_of_birth,
    excludeKind: "lead", excludeId: lead?.id || null,
    enabled: createsResident,
    onCloseForm: () => handleClose(),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: open,
  });

  const { data: rooms = [] } = useQuery({
    queryKey: ["all-rooms"],
    queryFn: () => base44.entities.Room.list(),
    enabled: open,
  });

  const { data: beds = [] } = useQuery({
    queryKey: ["all-beds"],
    queryFn: () => base44.entities.Bed.list(),
    enabled: open,
  });

  const { data: activeAssignments = [] } = useQuery({
    queryKey: ["active-assignments"],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" }),
    enabled: open,
  });

  // If this lead is already linked to an existing resident, that resident may
  // carry a do-not-readmit flag — converting is a re-admission. Fetch it so we
  // can warn before creating a new active assignment. Read is defensive.
  const { data: linkedResident = null } = useQuery({
    queryKey: ["resident", "dnr-check", lead?.converted_resident_id],
    queryFn: () => base44.entities.Resident.filter({ id: lead.converted_resident_id }).then(r => r[0] || null),
    enabled: open && !!lead?.converted_resident_id,
  });

  const occupiedBedIds = useMemo(() => new Set(activeAssignments.map(a => a.bed_id)), [activeAssignments]);

  const filteredRooms = useMemo(
    () => rooms.filter(r => r.facility_id === facilityId),
    [rooms, facilityId]
  );

  const filteredBeds = useMemo(
    () => beds.filter(b => b.room_id === roomId && !occupiedBedIds.has(b.id)),
    [beds, roomId, occupiedBedIds]
  );

  const selectedBed = useMemo(() => beds.find(b => b.id === bedId), [beds, bedId]);
  const selectedRoom = useMemo(() => rooms.find(r => r.id === roomId), [rooms, roomId]);
  const selectedFacility = useMemo(() => facilities.find(f => f.id === facilityId), [facilities, facilityId]);

  // TKT-01067 — a former resident is not a duplicate to be overridden, they are a record to be reactivated. The strong
  // matches the duplicate check already returns carry kind/status, so no extra lookup is needed. Both gates are required
  // (convert AND reactivate), which cannot widen anybody's access; a seat that may convert but not reactivate is told to
  // hand over. The database re-checks every one of these rules and is the authority.
  const returningMatches = useMemo(
    () => returningResidentMatches(dup.matches?.strong || []),
    [dup.matches],
  );
  const mayConvertReturning = canConvertReturningResident(functionalRole, authUser?.role, authUser, additionalRoles, tabAccess);
  const returningOffered = createsResident && returningMatches.length > 0 && mayConvertReturning;
  const chosenReturning = returningMatches.find((m) => m.id === returningResidentId) || null;

  // Start from what the lead card already says (target home, tentative room / bed, expected move-in), so the
  // move-in form is not typed twice. Only fills empty choices; a bed someone else now holds is left unpicked.
  useEffect(() => {
    if (!open || !lead) return;
    if (!facilityId && lead.target_facility_id) setFacilityId(lead.target_facility_id);
    if (!roomId && lead.target_room_id && rooms.some((r) => r.id === lead.target_room_id)) setRoomId(lead.target_room_id);
    if (!bedId && lead.target_bed_id && beds.some((b) => b.id === lead.target_bed_id) && !occupiedBedIds.has(lead.target_bed_id)) {
      setBedId(lead.target_bed_id);
    }
  }, [open, lead?.id, rooms.length, beds.length, occupiedBedIds]);
  useEffect(() => {
    if (open && lead?.expected_move_in_date) setMoveInDate(lead.expected_move_in_date);
  }, [open, lead?.id, lead?.expected_move_in_date]);

  const handleFacilityChange = (v) => { setFacilityId(v); setRoomId(""); setBedId(""); };
  const handleRoomChange = (v) => { setRoomId(v); setBedId(""); };

  const convertMutation = useMutation({
    mutationFn: async () => {
      // Access guard BEFORE any write. Aligns with the /activation route the
      // success handler redirects to. Aborts with no side effects if the user
      // lacks convert access (e.g. placement_agent).
      if (!canConvert) {
        throw new Error("Conversion is handled by Resident Services after approval.");
      }
      if (!bedId) throw new Error("Please select a bed.");

      // TKT-01067 — THE RETURNING-RESIDENT ROUTE. One guarded call links this lead to the existing record and
      // reactivates it; it inserts no resident, so guard_duplicate_person is never reached and no second override is
      // asked for. It also does the assignment, the bed and the billing profiles (via reactivate_resident), so none of
      // the steps below run - doing them twice would double-assign the bed.
      if (returningResidentId) {
        const res = await convertReturningResident({
          leadId: lead.id, residentId: returningResidentId, moveInDate,
          facilityId, bedId, profiles: [], notes: "Converted from lead as a returning resident",
        });
        return { id: returningResidentId, _returning: res };
      }

      // Check if resident already exists (linked via lead.converted_resident_id)
      let resident = null;
      if (lead.converted_resident_id) {
        const existing = await base44.entities.Resident.filter({ id: lead.converted_resident_id }).then(r => r[0]);
        if (existing) resident = existing;
      }

      // If no existing resident, create new one
      if (!resident) {
        const { blocked } = await dup.checkNow();
        if (blocked) throw new Error("This person may already be in the CRM. Open the existing record, or confirm a different person and give a reason.");
        resident = await base44.entities.Resident.create({
          ...dup.overrideFields(),
          source_lead_id: lead.id,
          first_name: lead.first_name,
          last_name: lead.last_name,
          date_of_birth: lead.date_of_birth || null,
          gender: lead.gender || null,
          medi_cal_cin: lead.medi_cal_cin || null,
          status: "active",
          move_in_date: moveInDate,
          resident_match_key: `${lead.first_name.toLowerCase().trim()}|${lead.last_name.toLowerCase().trim()}|${lead.date_of_birth || ""}`,
        });

        // Link lead to resident
        await base44.entities.Lead.update(lead.id, { converted_resident_id: resident.id });

        // ── Re-point any InPersonAssessment created during the lead phase ──
        // InPersonAssessmentForm writes resident_id=lead.id while still on the
        // lead (the field is symmetric until conversion). After conversion the
        // assessment must be remapped to the new Resident.id, otherwise the
        // activation_score's care_baseline component (15 pts) reads
        // assessmentByResident[Resident.id] and finds nothing. Historical
        // backfill of pre-existing orphaned records is a separate Base44 op.
        try {
          const orphanedAssessments = await base44.entities.InPersonAssessment.filter({ resident_id: lead.id });
          for (const a of orphanedAssessments) {
            await base44.entities.InPersonAssessment.update(a.id, { resident_id: resident.id });
          }
          // Carry the diet answers onto the new resident so nobody types them twice (a new resident has none yet).
          const diet = dietFromAssessment([...orphanedAssessments].sort((x, y) => String(y.created_at || "").localeCompare(String(x.created_at || "")))[0]);
          if (diet) {
            await base44.entities.Resident.update(resident.id, { ...diet, diet_updated_at: new Date().toISOString() });
          }
        } catch (remapErr) {
          console.warn("[ConvertToResidentDialog] InPersonAssessment remap failed (non-blocking):", remapErr);
        }
      }

      // Create assignment (start_date = move-in date)
      await base44.entities.Assignment.create({
        resident_id: resident.id,
        bed_id: bedId,
        start_date: moveInDate,
        status: "active",
      });

      // Update bed status
      await base44.entities.Bed.update(bedId, { status: "occupied" });

      // Sync facility + LLC ID onto resident
      await base44.functions.invoke('syncResidentFromAssignment', {
        resident_id: resident.id,
        bed_id: bedId,
      });

      // Mark lead as placed
      await base44.entities.Lead.update(lead.id, { status: "placed" });

      return resident;
    },
    onSuccess: (resident) => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      if (lead?.id) qc.invalidateQueries({ queryKey: ["lead", lead.id] });
      qc.invalidateQueries({ queryKey: ["active-assignments"] });
      qc.invalidateQueries({ queryKey: ["all-beds"] });
      qc.invalidateQueries({ queryKey: ["residents"] });
      setDone(true);
      // Auto-navigate to activation wizard after 1s
      setTimeout(() => {
        navigate(`/activation/${resident.id}`);
        handleClose();
      }, 1000);
    },
    onError: (err) => {
      if (isDuplicateError(err)) dup.checkNow();
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const handleClose = () => {
    setFacilityId(""); setRoomId(""); setBedId(""); setDone(false); setReturningResidentId("");
    setDnrGuardOpen(false);
    setMoveInDate(format(new Date(), "yyyy-MM-dd"));
    onOpenChange(false);
  };

  // Warn before re-admitting a flagged existing resident; otherwise convert.
  const attemptConvert = () => {
    if (isDoNotReadmit(linkedResident)) {
      setDnrGuardOpen(true);
      return;
    }
    convertMutation.mutate();
  };

  if (!lead) return <DuplicateReactivateHost check={dup} />;

  return (
    <>
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Convert to Resident</DialogTitle>
        </DialogHeader>

        {done ? (
          <div className="flex flex-col items-center py-6 gap-3 text-center">
            <CheckCircle2 className="w-12 h-12 text-emerald-500" />
            <p className="font-semibold text-foreground">
              {lead.first_name} {lead.last_name} has been placed!
            </p>
            <p className="text-sm text-muted-foreground">
              Assigned to {selectedFacility?.name} → Room {selectedRoom?.room_number} → Bed {selectedBed?.bed_label}
            </p>
            <p className="text-xs text-muted-foreground mt-2">Redirecting to activation wizard...</p>
          </div>
        ) : (
          <>
            <div className="space-y-4">
              {/* Lead summary */}
              <div className="p-3 rounded-lg bg-muted text-sm space-y-1">
                <p className="font-medium">{lead.first_name} {lead.last_name}</p>
                {lead.care_level && (
                  <Badge variant="outline" className="text-xs capitalize">{lead.care_level} care</Badge>
                )}
              </div>

              {/* Move-In Date */}
              <div>
                <Label>Move-In Date *</Label>
                <input
                  type="date"
                  value={moveInDate}
                  onChange={e => setMoveInDate(e.target.value)}
                  className="mt-1 flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                />
                <p className="text-xs text-muted-foreground mt-0.5">Defaults to today. Backdate if resident moved in earlier.</p>
              </div>

              {/* Step 1: Facility */}
              <div>
                <Label>1. Select Facility *</Label>
                <Select value={facilityId} onValueChange={handleFacilityChange}>
                  <SelectTrigger><SelectValue placeholder="Choose facility" /></SelectTrigger>
                  <SelectContent>
                    {[...pickableFacilities(facilities, [facilityId])].sort((a, b) => {
                      const numA = parseInt((a.name || "").match(/^\#?(\d+)/)?.[1] || "9999");
                      const numB = parseInt((b.name || "").match(/^\#?(\d+)/)?.[1] || "9999");
                      if (numA !== numB) return numA - numB;
                      return (a.name || "").localeCompare(b.name || "");
                    }).map(f => (
                      <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Step 2: Room */}
              <div>
                <Label>2. Select Room *</Label>
                <Select value={roomId} onValueChange={handleRoomChange} disabled={!facilityId}>
                  <SelectTrigger><SelectValue placeholder={facilityId ? "Choose room" : "Select facility first"} /></SelectTrigger>
                  <SelectContent>
                    {filteredRooms.map(r => (
                      <SelectItem key={r.id} value={r.id}>Room {r.room_number}{r.floor ? ` (Floor ${r.floor})` : ""}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Step 3: Bed — only vacant beds shown */}
              <div>
                <Label className="flex items-center gap-1.5">
                  3. Select Available Bed *
                  <span className="text-xs text-muted-foreground font-normal">(vacant only)</span>
                </Label>
                <Select value={bedId} onValueChange={setBedId} disabled={!roomId}>
                  <SelectTrigger><SelectValue placeholder={roomId ? (filteredBeds.length ? "Choose bed" : "No vacant beds") : "Select room first"} /></SelectTrigger>
                  <SelectContent>
                    {filteredBeds.map(b => (
                      <SelectItem key={b.id} value={b.id}>
                        <div className="flex items-center gap-2">
                          <BedDouble className="w-3.5 h-3.5" />
                          Bed {b.bed_label}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {roomId && filteredBeds.length === 0 && (
                  <p className="text-xs text-destructive mt-1">No vacant beds in this room. Please select a different room.</p>
                )}
              </div>
            </div>

            {returningOffered && (
              <div className="rounded-md border border-sky-300 bg-sky-50 p-3 text-sm dark:border-sky-800 dark:bg-sky-950">
                <p className="font-medium text-sky-900 dark:text-sky-100">This looks like a returning resident</p>
                <p className="mt-1 text-sky-900/80 dark:text-sky-100/80">
                  Reactivating the existing record keeps their history, stays and billing profiles, and needs no
                  duplicate override. A second record would break placement and billing.
                </p>
                <div className="mt-2 space-y-1">
                  {returningMatches.map((m) => (
                    <label key={m.id} className="flex items-start gap-2">
                      <input
                        type="radio"
                        name="returning-resident"
                        className="mt-1"
                        checked={returningResidentId === m.id}
                        onChange={() => setReturningResidentId(m.id)}
                      />
                      <span>Reactivate {describeReturningMatch(m)}</span>
                    </label>
                  ))}
                  <label className="flex items-start gap-2">
                    <input
                      type="radio"
                      name="returning-resident"
                      className="mt-1"
                      checked={!returningResidentId}
                      onChange={() => setReturningResidentId("")}
                    />
                    <span>This is a different person — create a new resident</span>
                  </label>
                </div>
              </div>
            )}

            {createsResident && !returningResidentId && <DuplicatePersonStop check={dup} />}

            <DialogFooter>
              <Button variant="outline" onClick={handleClose}>Cancel</Button>
              <Button
                onClick={attemptConvert}
                disabled={!bedId || !moveInDate || convertMutation.isPending || (createsResident && !returningResidentId && dup.saveBlocked)}
              >
                {convertMutation.isPending ? "Converting..." : returningResidentId ? "Reactivate & Assign" : "Convert & Assign"}
              </Button>
            </DialogFooter>
          </>
        )}

        <DoNotReadmitGuardDialog
          open={dnrGuardOpen}
          onOpenChange={setDnrGuardOpen}
          resident={linkedResident}
          proceeding={convertMutation.isPending}
          actionLabel="Convert & assign anyway"
          onCancel={() => setDnrGuardOpen(false)}
          onProceed={() => { setDnrGuardOpen(false); convertMutation.mutate(); }}
        />
      </DialogContent>
    </Dialog>
    <DuplicateReactivateHost check={dup} />
    </>
  );
}