import React from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { LogIn, LogOut } from "lucide-react";
import { nowISO } from "@/lib/timezone";
import { useToast } from "@/components/ui/use-toast";
import { logActivity } from "@/lib/activityLog";

export default function ClockInOutButton({ staffId, facilityId, shiftId }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  // Find any open time log (clocked in, no clock_out_time)
  const { data: timeLogs = [], isLoading } = useQuery({
    queryKey: ["timelogs", staffId],
    queryFn: () => base44.entities.TimeLog.filter({ staff_id: staffId }),
    enabled: !!staffId,
  });

  // Resolve staff + facility names so the activity-log description reads as
  // a sentence ("Maria Garcia clocked in at Sacramento Senior Care") instead
  // of raw UUIDs ("Staff abc-123 clocked in at def-456").
  const { data: staffRows = [] } = useQuery({
    queryKey: ["staff-by-id", staffId],
    queryFn: () => base44.entities.Staff.filter({ id: staffId }),
    enabled: !!staffId,
    staleTime: 5 * 60 * 1000,
  });
  const { data: facilityRows = [] } = useQuery({
    queryKey: ["facility-by-id", facilityId],
    queryFn: () => base44.entities.Facility.filter({ id: facilityId }),
    enabled: !!facilityId,
    staleTime: 5 * 60 * 1000,
  });
  const staffMember = staffRows[0];
  const facility = facilityRows[0];
  const staffName = staffMember
    ? `${staffMember.first_name || ""} ${staffMember.last_name || ""}`.trim() || `Staff (${String(staffId).slice(0, 8)})`
    : `Staff (${String(staffId || "").slice(0, 8)})`;
  const facilityName = facility?.name || `Facility (${String(facilityId || "").slice(0, 8)})`;

  const activeLog = timeLogs.find(l => !l.clock_out_time);

  const clockIn = useMutation({
    mutationFn: () => base44.entities.TimeLog.create({
      staff_id: staffId,
      facility_id: facilityId,
      clock_in_time: nowISO(),
      ...(shiftId ? { shift_id: shiftId } : {}),
    }),
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: ["timelogs", staffId] });
      qc.invalidateQueries({ queryKey: ["all-timelogs"] });
      logActivity({ action_type: "staff_clock_in", entity_type: "TimeLog", entity_id: saved?.id || staffId, description: `${staffName} clocked in at ${facilityName}` });
      toast({ title: "Clocked in", description: "Time log started." });
    },
  });

  const clockOut = useMutation({
    mutationFn: () => base44.entities.TimeLog.update(activeLog.id, { clock_out_time: nowISO() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["timelogs", staffId] });
      qc.invalidateQueries({ queryKey: ["all-timelogs"] });
      logActivity({ action_type: "staff_clock_out", entity_type: "TimeLog", entity_id: activeLog?.id || staffId, description: `${staffName} clocked out` });
      toast({ title: "Clocked out", description: "Time log completed." });
    },
  });

  if (isLoading) return null;

  if (activeLog) {
    return (
      <Button size="sm" variant="outline" className="border-red-300 text-red-600 hover:bg-red-50" onClick={() => clockOut.mutate()} disabled={clockOut.isPending}>
        <LogOut className="w-3.5 h-3.5 mr-1.5" />
        {clockOut.isPending ? "Clocking out…" : "Clock Out"}
      </Button>
    );
  }

  return (
    <Button size="sm" variant="outline" className="border-emerald-300 text-emerald-700 hover:bg-emerald-50" onClick={() => clockIn.mutate()} disabled={clockIn.isPending}>
      <LogIn className="w-3.5 h-3.5 mr-1.5" />
      {clockIn.isPending ? "Clocking in…" : "Clock In"}
    </Button>
  );
}