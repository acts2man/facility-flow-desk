import React, { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, startOfWeek, endOfWeek, addWeeks, subWeeks, parseISO, differenceInHours } from "date-fns";
import { ChevronLeft, ChevronRight, Clock, LogIn, LogOut } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import CareHomeFilesSection from "@/components/carehome/CareHomeFilesSection";

function getOrCreateDeviceId() {
  let id = localStorage.getItem("careconnect_device_id");
  if (!id) {
    id = `device_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    localStorage.setItem("careconnect_device_id", id);
  }
  return id;
}

export default function TimeCardsTab({ careHome }) {
  const qc = useQueryClient();
  const deviceId = getOrCreateDeviceId();
  const [weekOffset, setWeekOffset] = useState(0);
  const [cooling, setCooling] = useState(false);

  const { data: currentUser } = useQuery({ queryKey: ["me"], queryFn: () => base44.auth.me() });
  const { data: entries = [] } = useQuery({
    queryKey: ["timeclock", careHome?.id],
    queryFn: () => base44.entities.TimeClockEntry.filter({ care_home_id: careHome.id }),
    enabled: !!careHome?.id,
  });
  const { data: devices = [] } = useQuery({
    queryKey: ["devices", careHome?.id],
    queryFn: () => base44.entities.WhitelistedDevice ? base44.entities.WhitelistedDevice.filter({ care_home_id: careHome.id, status: "active" }) : Promise.resolve([]),
    enabled: !!careHome?.id,
  });

  const weekStart = useMemo(() => startOfWeek(addWeeks(new Date(), weekOffset), { weekStartsOn: 1 }), [weekOffset]);
  const weekEnd = useMemo(() => endOfWeek(addWeeks(new Date(), weekOffset), { weekStartsOn: 1 }), [weekOffset]);
  const weekLabel = `${format(weekStart, "MMM d")} – ${format(weekEnd, "MMM d, yyyy")}`;

  const isDeviceWhitelisted = devices.length === 0 || devices.some(d => d.device_id === deviceId);

  const weekEntries = useMemo(() => {
    const ws = weekStart.toISOString();
    const we = weekEnd.toISOString();
    return entries.filter(e => e.timestamp >= ws && e.timestamp <= we);
  }, [entries, weekStart, weekEnd]);

  // Build shift pairs
  const shifts = useMemo(() => {
    const byStaff = {};
    for (const e of [...weekEntries].sort((a, b) => a.timestamp.localeCompare(b.timestamp))) {
      if (!byStaff[e.staff_email]) byStaff[e.staff_email] = [];
      byStaff[e.staff_email].push(e);
    }
    const rows = [];
    for (const [email, staffEntries] of Object.entries(byStaff)) {
      let i = 0;
      while (i < staffEntries.length) {
        const entry = staffEntries[i];
        if (entry.clock_type === "clock_in") {
          const nextOut = staffEntries.slice(i + 1).find(e => e.clock_type === "clock_out");
          const hours = nextOut ? differenceInHours(parseISO(nextOut.timestamp), parseISO(entry.timestamp)) : null;
          rows.push({ email, date: entry.shift_date, clockIn: entry.timestamp, clockOut: nextOut?.timestamp || null, hours, status: nextOut ? "Completed" : "Open" });
          i = nextOut ? staffEntries.indexOf(nextOut) + 1 : i + 1;
        } else {
          rows.push({ email, date: entry.shift_date, clockIn: null, clockOut: entry.timestamp, hours: null, status: "Unmatched Out" });
          i++;
        }
      }
    }
    return rows;
  }, [weekEntries]);

  const clockMutation = useMutation({
    mutationFn: (type) => base44.entities.TimeClockEntry.create({
      care_home_id: careHome.id,
      staff_email: currentUser?.email,
      clock_type: type,
      timestamp: new Date().toISOString(),
      device_id: deviceId,
      shift_date: format(new Date(), "yyyy-MM-dd"),
    }),
    onSuccess: () => { qc.invalidateQueries(["timeclock"]); setCooling(true); setTimeout(() => setCooling(false), 5000); },
  });

  const STATUS_COLORS = { Completed: "bg-green-100 text-green-700", Open: "bg-amber-100 text-amber-700", "Unmatched Out": "bg-red-100 text-red-700" };

  return (
    <div className="space-y-4">
      <CareHomeFilesSection careHome={careHome} sectionSlug="time-cards" />
      {/* Clock In/Out */}
      <Card>
        <CardContent className="p-4 flex items-center gap-4 max-md:flex-wrap max-md:gap-3">
          <Clock className="w-5 h-5 text-muted-foreground" />
          <div className="flex-1 max-md:min-w-0 max-md:basis-[calc(100%-2rem)]">
            <p className="text-sm font-medium max-md:break-all">{currentUser?.email || "Loading..."}</p>
            <p className="text-xs text-muted-foreground">{isDeviceWhitelisted ? "Device authorized" : "Device not whitelisted"}</p>
          </div>
          <Button size="sm" variant="outline" disabled={!isDeviceWhitelisted || cooling || clockMutation.isPending} onClick={() => clockMutation.mutate("clock_in")}>
            <LogIn className="w-3.5 h-3.5 mr-1" /> Clock In
          </Button>
          <Button size="sm" variant="outline" disabled={!isDeviceWhitelisted || cooling || clockMutation.isPending} onClick={() => clockMutation.mutate("clock_out")}>
            <LogOut className="w-3.5 h-3.5 mr-1" /> Clock Out
          </Button>
        </CardContent>
      </Card>

      {/* Week nav */}
      <div className="flex items-center justify-between">
        <Button size="sm" variant="outline" onClick={() => setWeekOffset(p => p - 1)}><ChevronLeft className="w-4 h-4" /></Button>
        <span className="text-sm font-medium">{weekLabel}</span>
        <Button size="sm" variant="outline" onClick={() => setWeekOffset(p => p + 1)} disabled={weekOffset >= 0}><ChevronRight className="w-4 h-4" /></Button>
      </div>

      {/* Timesheet */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Timesheet</CardTitle></CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Staff Member</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Clock In</TableHead>
                <TableHead>Clock Out</TableHead>
                <TableHead>Hours</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shifts.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-6">No entries this week.</TableCell></TableRow>
              ) : shifts.map((s, i) => (
                <TableRow key={i}>
                  <TableCell className="text-xs font-medium">{s.email}</TableCell>
                  <TableCell className="text-xs">{s.date || "—"}</TableCell>
                  <TableCell className="text-xs font-mono">{s.clockIn ? format(parseISO(s.clockIn), "HH:mm:ss") : "—"}</TableCell>
                  <TableCell className="text-xs font-mono">{s.clockOut ? format(parseISO(s.clockOut), "HH:mm:ss") : "—"}</TableCell>
                  <TableCell className="text-xs">{s.hours != null ? s.hours.toFixed(2) : "—"}</TableCell>
                  <TableCell><Badge className={`text-xs ${STATUS_COLORS[s.status] || ""}`}>{s.status}</Badge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}