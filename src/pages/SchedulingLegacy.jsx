import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Plus, CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent } from "@/components/ui/card";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import ShiftFormDialog from "@/components/workforce/ShiftFormDialog";
import ClockInOutButton from "@/components/workforce/ClockInOutButton";
import { formatDateOnly, formatHHMM } from "@/lib/timezone";
import { pickableFacilities } from "@/lib/facilityPicker";

const SHIFT_COLORS = {
  scheduled: "bg-blue-100 text-blue-700",
  completed: "bg-emerald-100 text-emerald-700",
  missed:    "bg-red-100 text-red-600",
};

export default function Scheduling() {
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateFilter, setDateFilter] = useState("");

  const { data: shifts = [], isLoading } = useQuery({ queryKey: ["shifts"], queryFn: () => base44.entities.Shift.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: allStaff = [] } = useQuery({ queryKey: ["staff"], queryFn: () => base44.entities.Staff.list() });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f.name])), [facilities]);
  const staffMap    = useMemo(() => Object.fromEntries(allStaff.map(s => [s.id, s])), [allStaff]);

  const filtered = useMemo(() => {
    let list = [...shifts].sort((a, b) => b.shift_date.localeCompare(a.shift_date));
    if (facilityFilter !== "all") list = list.filter(s => s.facility_id === facilityFilter);
    if (statusFilter !== "all")   list = list.filter(s => s.status === statusFilter);
    if (dateFilter)               list = list.filter(s => s.shift_date === dateFilter);
    return list;
  }, [shifts, facilityFilter, statusFilter, dateFilter]);

  const handleEdit = (s) => { setEditing(s); setFormOpen(true); };
  const handleAdd  = () => { setEditing(null); setFormOpen(true); };

  // Stats
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }); // YYYY-MM-DD in PT
  const todayShifts = shifts.filter(s => s.shift_date === today);

  return (
    <div>
      <PageHeader title="Scheduling" description="View and manage staff shifts across all facilities">
        <Button onClick={handleAdd}><Plus className="w-4 h-4 mr-1.5" />Create Shift</Button>
      </PageHeader>

      {/* Quick stats */}
      <div className="grid grid-cols-3 gap-3 mb-5">
        {[
          { label: "Today's Shifts", value: todayShifts.length },
          { label: "Scheduled", value: shifts.filter(s => s.status === "scheduled").length },
          { label: "Completed", value: shifts.filter(s => s.status === "completed").length },
        ].map(stat => (
          <Card key={stat.label}>
            <CardContent className="p-4 text-center">
              <div className="text-2xl font-bold text-foreground">{stat.value}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{stat.label}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <Select value={facilityFilter} onValueChange={setFacilityFilter}>
          <SelectTrigger className="w-48"><SelectValue placeholder="All Facilities" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {pickableFacilities(facilities).map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36"><SelectValue placeholder="All Statuses" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="scheduled">Scheduled</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
            <SelectItem value="missed">Missed</SelectItem>
          </SelectContent>
        </Select>
        <Input type="date" value={dateFilter} onChange={e => setDateFilter(e.target.value)} className="w-44" />
        {dateFilter && <Button variant="ghost" size="sm" onClick={() => setDateFilter("")}>Clear date</Button>}
        <span className="text-sm text-muted-foreground ml-auto">{filtered.length} shift{filtered.length !== 1 ? "s" : ""}</span>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <EmptyState icon={CalendarDays} title="No shifts found" description="Create a shift to get started." />
      ) : (
        <div className="rounded-lg border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Staff</TableHead>
                <TableHead>Facility</TableHead>
                <TableHead>Time</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Clock</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(shift => {
                const staff = staffMap[shift.staff_id];
                return (
                  <TableRow key={shift.id}>
                    <TableCell className="text-sm font-medium">{formatDateOnly(shift.shift_date)}</TableCell>
                    <TableCell className="text-sm">
                      {staff ? (
                        <Link to={`/staff/${staff.id}`} className="hover:underline text-foreground">
                          {staff.first_name} {staff.last_name}
                        </Link>
                      ) : "—"}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{facilityMap[shift.facility_id] || "—"}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatHHMM(shift.start_time)} – {formatHHMM(shift.end_time)}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`text-xs capitalize ${SHIFT_COLORS[shift.status] || ""}`}>{shift.status}</Badge>
                    </TableCell>
                    <TableCell>
                      {staff && shift.status === "scheduled" && (
                        <ClockInOutButton staffId={staff.id} facilityId={shift.facility_id} shiftId={shift.id} />
                      )}
                    </TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" onClick={() => handleEdit(shift)}>Edit</Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <ShiftFormDialog open={formOpen} onOpenChange={setFormOpen} shift={editing} />
    </div>
  );
}