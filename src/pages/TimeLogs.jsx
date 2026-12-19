import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Clock, AlertCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { formatDateTimePT, formatDateOnly } from "@/lib/timezone";
import { buildAkaDisambiguator } from "@/lib/staffAka";
import { pickableFacilities } from "@/lib/facilityPicker";

function calcHours(log) {
  if (!log.clock_out_time) return null;
  const diff = (new Date(log.clock_out_time) - new Date(log.clock_in_time)) / 3600000;
  return diff;
}

export default function TimeLogs() {
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [staffFilter, setStaffFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const { data: timeLogs = [], isLoading } = useQuery({
    queryKey: ["all-timelogs"],
    queryFn: () => base44.entities.TimeLog.list("-clock_in_time"),
  });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: allStaff = [] } = useQuery({ queryKey: ["staff"], queryFn: () => base44.entities.Staff.list() });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f.name])), [facilities]);
  const staffMap    = useMemo(() => Object.fromEntries(allStaff.map(s => [s.id, s])), [allStaff]);
  // Distinguish same-surname staff in the filter dropdown so the wrong person's
  // logs aren't pulled up.
  const akaFor = useMemo(() => buildAkaDisambiguator(allStaff), [allStaff]);

  const filtered = useMemo(() => {
    return timeLogs.filter(log => {
      if (facilityFilter !== "all" && log.facility_id !== facilityFilter) return false;
      if (staffFilter !== "all" && log.staff_id !== staffFilter) return false;
      if (statusFilter === "active" && log.clock_out_time) return false;
      if (statusFilter === "completed" && !log.clock_out_time) return false;
      if (dateFrom) {
        const logDate = log.clock_in_time?.slice(0, 10);
        if (logDate < dateFrom) return false;
      }
      if (dateTo) {
        const logDate = log.clock_in_time?.slice(0, 10);
        if (logDate > dateTo) return false;
      }
      return true;
    });
  }, [timeLogs, facilityFilter, staffFilter, statusFilter, dateFrom, dateTo]);

  const activeCount = timeLogs.filter(l => !l.clock_out_time).length;

  const todayPT = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const todayCount = timeLogs.filter(l => l.clock_in_time?.slice(0, 10) === todayPT).length;

  return (
    <div>
      <PageHeader title="Time Logs" description="Management view of all staff clock-in/out activity" />

      {/* Summary stats */}
      <div className="grid grid-cols-3 gap-3 mb-5">
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold text-emerald-600">{activeCount}</div>
            <div className="text-xs text-muted-foreground mt-0.5">Currently Clocked In</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold text-foreground">{todayCount}</div>
            <div className="text-xs text-muted-foreground mt-0.5">Activity Today</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold text-foreground">{timeLogs.length}</div>
            <div className="text-xs text-muted-foreground mt-0.5">Total Logs</div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <Select value={facilityFilter} onValueChange={setFacilityFilter}>
          <SelectTrigger className="w-44"><SelectValue placeholder="All Facilities" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {pickableFacilities(facilities).map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={staffFilter} onValueChange={setStaffFilter}>
          <SelectTrigger className="w-44"><SelectValue placeholder="All Staff" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Staff</SelectItem>
            {allStaff.map(s => {
              const aka = akaFor(s);
              return (
                <SelectItem key={s.id} value={s.id}>
                  {s.first_name} {s.last_name}{aka ? ` (${aka})` : ""}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36"><SelectValue placeholder="All Statuses" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
          </SelectContent>
        </Select>
        <Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="w-40" placeholder="From" />
        <Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="w-40" placeholder="To" />
        {(dateFrom || dateTo || facilityFilter !== "all" || staffFilter !== "all" || statusFilter !== "all") && (
          <button
            className="text-xs text-muted-foreground hover:text-foreground underline"
            onClick={() => { setDateFrom(""); setDateTo(""); setFacilityFilter("all"); setStaffFilter("all"); setStatusFilter("all"); }}
          >
            Clear filters
          </button>
        )}
        <span className="text-sm text-muted-foreground ml-auto">{filtered.length} log{filtered.length !== 1 ? "s" : ""}</span>
      </div>

      {/* Table */}
      {isLoading ? (
        <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <EmptyState icon={Clock} title="No time logs found" description="Logs appear here when staff clock in." />
      ) : (
        <div className="rounded-lg border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Staff</TableHead>
                <TableHead className="hidden md:table-cell">Facility</TableHead>
                <TableHead>Clock In</TableHead>
                <TableHead>Clock Out</TableHead>
                <TableHead className="hidden sm:table-cell">Hours</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(log => {
                const staff = staffMap[log.staff_id];
                const hours = calcHours(log);
                const isActive = !log.clock_out_time;
                const isLong = hours !== null && hours > 12;

                return (
                  <TableRow key={log.id} className={isActive ? "bg-emerald-50/50" : ""}>
                    <TableCell className="text-sm font-medium">
                      {log.clock_in_time ? formatDateOnly(log.clock_in_time.slice(0, 10)) : "—"}
                    </TableCell>
                    <TableCell className="text-sm">
                      {staff ? `${staff.first_name} ${staff.last_name}` : "—"}
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-sm text-muted-foreground">
                      {facilityMap[log.facility_id] || "—"}
                    </TableCell>
                    <TableCell className="text-sm">{formatDateTimePT(log.clock_in_time)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {log.clock_out_time ? formatDateTimePT(log.clock_out_time) : "—"}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-sm">
                      {hours !== null ? (
                        <span className={isLong ? "text-amber-600 font-medium flex items-center gap-1" : ""}>
                          {isLong && <AlertCircle className="w-3.5 h-3.5" />}
                          {hours.toFixed(1)}h
                        </span>
                      ) : "—"}
                    </TableCell>
                    <TableCell>
                      {isActive ? (
                        <Badge className="bg-emerald-100 text-emerald-700 border-0 text-xs">Active</Badge>
                      ) : (
                        <Badge variant="outline" className="text-xs text-muted-foreground">Completed</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}