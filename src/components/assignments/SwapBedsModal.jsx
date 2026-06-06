import React, { useState, useMemo, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/components/ui/use-toast";
import {
  Loader2,
  ArrowRight,
  AlertTriangle,
  XCircle,
  CheckCircle2,
} from "lucide-react";

/**
 * SwapBedsModal — staff-friendly UI for correcting same-facility bed/room
 * assignment mix-ups. It is a thin client over the existing backend function
 * `swapResidentBedAssignments`: ALL validation and swap logic stays server-side.
 * This component only collects two resident IDs and renders the function's
 * dry-run (preview) and live (confirm) results.
 *
 * Facility-first + facility-scoped pickers make a cross-facility swap impossible
 * by construction, and staff never see or type IDs.
 */
export default function SwapBedsModal({
  open,
  onOpenChange,
  residents = [],
  assignments = [],
  beds = [],
  rooms = [],
  facilities = [],
  onSwapped,
}) {
  const { toast } = useToast();

  const [facilityId, setFacilityId] = useState("");
  const [residentAId, setResidentAId] = useState("");
  const [residentBId, setResidentBId] = useState("");
  const [preview, setPreview] = useState(null); // dry-run results[0]
  const [previewing, setPreviewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState(null); // confirmed (swapped) results[0]

  // ── Lookup maps ──────────────────────────────────────────────────────────
  const bedMap = useMemo(() => Object.fromEntries(beds.map((b) => [b.id, b])), [beds]);
  const roomMap = useMemo(() => Object.fromEntries(rooms.map((r) => [r.id, r])), [rooms]);

  // One active assignment per resident (status active, not ended). Mirrors the
  // backend's definition of the current placement.
  const activeByResident = useMemo(() => {
    const map = {};
    for (const a of assignments) {
      if (a.status === "active" && !a.end_date) {
        (map[a.resident_id] ||= []).push(a);
      }
    }
    return map;
  }, [assignments]);

  // Derive a resident's current facility from Assignment → Bed → Room.
  const facilityIdForResident = (residentId) => {
    const list = activeByResident[residentId];
    if (!list || list.length !== 1) return null;
    const bed = bedMap[list[0].bed_id];
    const room = bed ? roomMap[bed.room_id] : null;
    return room ? room.facility_id : null;
  };

  const placementLabel = (residentId) => {
    const list = activeByResident[residentId];
    if (!list || list.length === 0) return "(no active assignment)";
    const bed = bedMap[list[0].bed_id];
    const room = bed ? roomMap[bed.room_id] : null;
    return `Room ${room?.room_number || "?"} / Bed ${bed?.bed_label || "?"}`;
  };

  const residentName = (r) =>
    `${r?.first_name || ""} ${r?.last_name || ""}`.trim() || r?.id || "Unknown";

  // Residents that have exactly one active assignment in the chosen facility.
  const facilityResidents = useMemo(() => {
    if (!facilityId) return [];
    return residents
      .filter((r) => facilityIdForResident(r.id) === facilityId)
      .map((r) => ({
        id: r.id,
        label: `${residentName(r)} — ${placementLabel(r.id)}`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [facilityId, residents, activeByResident, bedMap, roomMap]);

  // ── Reset cascade ──────────────────────────────────────────────────────
  // Changing facility clears resident selections + any preview. Changing either
  // resident clears the preview so a fresh dry-run is required before Confirm.
  useEffect(() => {
    setResidentAId("");
    setResidentBId("");
    setPreview(null);
    setDone(null);
  }, [facilityId]);

  useEffect(() => {
    setPreview(null);
    setDone(null);
  }, [residentAId, residentBId]);

  // Reset everything when the modal closes.
  useEffect(() => {
    if (!open) {
      setFacilityId("");
      setResidentAId("");
      setResidentBId("");
      setPreview(null);
      setDone(null);
      setPreviewing(false);
      setConfirming(false);
    }
  }, [open]);

  const errMessage = (e, fallback) =>
    e?.response?.data?.error || e?.message || fallback || "Operation failed";

  // ── Preview (dry run) ────────────────────────────────────────────────────
  const handlePreview = async () => {
    if (!residentAId || !residentBId || residentAId === residentBId) return;
    setPreviewing(true);
    setPreview(null);
    setDone(null);
    try {
      const res = await base44.functions.invoke("swapResidentBedAssignments", {
        pairs: [{ resident_a_id: residentAId, resident_b_id: residentBId }],
        dry_run: true,
      });
      const payload = res?.data || res;
      if (payload?.error) throw new Error(payload.error);
      const result = payload?.results?.[0];
      if (!result) throw new Error("No result returned from preview.");
      setPreview(result);
    } catch (e) {
      toast({
        title: "Preview failed",
        description: errMessage(e),
        variant: "destructive",
      });
    } finally {
      setPreviewing(false);
    }
  };

  // ── Confirm (live swap) ────────────────────────────────────────────────────
  const handleConfirm = async () => {
    if (!canConfirm) return;
    setConfirming(true);
    try {
      const res = await base44.functions.invoke("swapResidentBedAssignments", {
        pairs: [{ resident_a_id: residentAId, resident_b_id: residentBId }],
        dry_run: false,
      });
      const payload = res?.data || res;
      if (payload?.error) throw new Error(payload.error);
      const result = payload?.results?.[0];
      if (!result) throw new Error("No result returned.");
      if (result.status !== "swapped" || result.error) {
        // Data changed between preview and confirm, or a late rejection.
        setPreview(result);
        toast({
          title: "Swap not applied",
          description: result.error || "The swap could not be completed.",
          variant: "destructive",
        });
        return;
      }
      setDone(result);
      toast({
        title: "Beds swapped",
        description: `${result.resident_a?.name} ↔ ${result.resident_b?.name}`,
      });
      onSwapped?.();
    } catch (e) {
      toast({
        title: "Swap failed",
        description: errMessage(e),
        variant: "destructive",
      });
    } finally {
      setConfirming(false);
    }
  };

  const hasReject = !!(preview && (preview.error || preview.status === "skipped"));
  const canConfirm =
    !!preview && !preview.error && preview.status === "would_swap" && !confirming;

  // ── Render helpers ─────────────────────────────────────────────────────────
  const MoveLine = ({ side }) => {
    const r = preview?.[side];
    if (!r) return null;
    return (
      <div className="text-sm">
        <span className="font-medium">{r.name}</span>
        {r.gender ? (
          <span className="text-muted-foreground"> ({r.gender})</span>
        ) : null}
        <div className="flex items-center gap-2 mt-1 flex-wrap">
          <span>
            Room {r.before?.room} / Bed {r.before?.bed_label}
          </span>
          {r.before?.room_type ? (
            <Badge variant="outline" className="text-xs">
              {r.before.room_type}
            </Badge>
          ) : null}
          <ArrowRight className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium">
            Room {r.after?.room} / Bed {r.after?.bed_label}
          </span>
          {r.after?.room_type ? (
            <Badge variant="outline" className="text-xs">
              {r.after.room_type}
            </Badge>
          ) : null}
        </div>
      </div>
    );
  };

  const OccupancyBlock = ({ result }) => {
    const occ = result?.occupancy;
    if (!occ || Object.keys(occ).length === 0) return null;
    return (
      <div className="text-xs text-muted-foreground">
        <span className="font-medium">Occupancy after swap: </span>
        {Object.entries(occ).map(([room, val], i) => (
          <span key={room}>
            {i > 0 ? " · " : ""}
            Room {room}: {val}
          </span>
        ))}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Swap Beds</DialogTitle>
          <DialogDescription>
            Correct a mix-up by swapping two residents' beds within the same
            facility. This is not a transfer and does not affect billing.
          </DialogDescription>
        </DialogHeader>

        {/* ── Success state ─────────────────────────────────────────────── */}
        {done ? (
          <div className="space-y-3">
            <Alert className="border-green-600/40 bg-green-600/10">
              <CheckCircle2 className="h-4 w-4 text-green-600" />
              <AlertTitle>Swap complete</AlertTitle>
              <AlertDescription>The beds have been swapped.</AlertDescription>
            </Alert>
            <div className="space-y-2 rounded-md border p-3">
              <MoveLineStatic result={done} side="resident_a" />
              <Separator />
              <MoveLineStatic result={done} side="resident_b" />
              <Separator />
              <OccupancyBlock result={done} />
            </div>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Close</Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Facility */}
            <div className="space-y-1.5">
              <Label>Facility</Label>
              <Select value={facilityId} onValueChange={setFacilityId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a facility" />
                </SelectTrigger>
                <SelectContent>
                  {facilities
                    .slice()
                    .sort((a, b) => (a.name || "").localeCompare(b.name || ""))
                    .map((f) => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.home_number ? `#${f.home_number} ` : ""}
                        {f.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>

            {/* Resident A */}
            <div className="space-y-1.5">
              <Label>First resident</Label>
              <Select
                value={residentAId}
                onValueChange={setResidentAId}
                disabled={!facilityId}
              >
                <SelectTrigger>
                  <SelectValue
                    placeholder={
                      facilityId ? "Select resident" : "Select a facility first"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {facilityResidents
                    .filter((r) => r.id !== residentBId)
                    .map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.label}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>

            {/* Resident B */}
            <div className="space-y-1.5">
              <Label>Second resident</Label>
              <Select
                value={residentBId}
                onValueChange={setResidentBId}
                disabled={!facilityId}
              >
                <SelectTrigger>
                  <SelectValue
                    placeholder={
                      facilityId ? "Select resident" : "Select a facility first"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {facilityResidents
                    .filter((r) => r.id !== residentAId)
                    .map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.label}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>

            {facilityId && facilityResidents.length < 2 ? (
              <p className="text-xs text-muted-foreground">
                This facility has fewer than two residents with an active
                assignment — nothing to swap.
              </p>
            ) : null}

            {/* ── Preview result ──────────────────────────────────────── */}
            {hasReject ? (
              <Alert variant="destructive">
                <XCircle className="h-4 w-4" />
                <AlertTitle>Swap not allowed</AlertTitle>
                <AlertDescription>
                  {preview.error || "This swap was rejected."}
                </AlertDescription>
              </Alert>
            ) : null}

            {preview && preview.status === "would_swap" ? (
              <div className="space-y-3">
                <div className="space-y-2 rounded-md border p-3">
                  <MoveLine side="resident_a" />
                  <Separator />
                  <MoveLine side="resident_b" />
                  <Separator />
                  <OccupancyBlock result={preview} />
                </div>
                {preview.warnings && preview.warnings.length > 0 ? (
                  <Alert className="border-amber-500/50 bg-amber-500/10">
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                    <AlertTitle>Review before confirming</AlertTitle>
                    <AlertDescription>
                      <ul className="list-disc pl-4 space-y-1">
                        {preview.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    </AlertDescription>
                  </Alert>
                ) : null}
              </div>
            ) : null}

            <DialogFooter className="gap-2 sm:gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                variant="secondary"
                onClick={handlePreview}
                disabled={
                  !residentAId ||
                  !residentBId ||
                  residentAId === residentBId ||
                  previewing
                }
              >
                {previewing ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : null}
                Preview
              </Button>
              <Button onClick={handleConfirm} disabled={!canConfirm}>
                {confirming ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : null}
                Confirm Swap
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// Static before→after line for the post-confirm success view (reads from a
// passed-in result rather than the live `preview` state).
function MoveLineStatic({ result, side }) {
  const r = result?.[side];
  if (!r) return null;
  return (
    <div className="text-sm">
      <span className="font-medium">{r.name}</span>
      <div className="flex items-center gap-2 mt-1 flex-wrap">
        <span>
          Room {r.before?.room} / Bed {r.before?.bed_label}
        </span>
        <ArrowRight className="w-4 h-4 text-muted-foreground" />
        <span className="font-medium">
          Room {r.after?.room} / Bed {r.after?.bed_label}
        </span>
        {r.after?.room_type ? (
          <Badge variant="outline" className="text-xs">
            {r.after.room_type}
          </Badge>
        ) : null}
      </div>
    </div>
  );
}
