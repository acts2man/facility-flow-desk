import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Ban, ShieldAlert, CalendarClock } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { formatDateOnly, formatDateTimePT } from "@/lib/timezone";
import { getFutureAssignmentsForStaffIds } from "@/lib/doNotRehireData";

// Staff Data Health — surfaces staff-record data-quality issues that need a
// human's attention. Today it leads with the DO NOT REHIRE cleanup queue:
// flagging a staff member never deletes their existing schedule_assignment
// rows (that is deliberate — a human removes them by hand), so this page lists
// every flagged person who still holds FUTURE shifts and how many, so those
// shifts can be pulled off the board manually.
export default function StaffDataHealth() {
  const { data: flaggedStaff = [], isLoading: loadingStaff } = useQuery({
    queryKey: ["staff", "do-not-rehire"],
    queryFn: () => base44.entities.Staff.filter({ do_not_rehire: true }, "last_name", 1000),
  });

  const flaggedIds = useMemo(() => flaggedStaff.map((s) => s.id), [flaggedStaff]);

  const { data: futureRows = [], isLoading: loadingRows } = useQuery({
    queryKey: ["dnr-future-rows", flaggedIds],
    queryFn: () => getFutureAssignmentsForStaffIds(flaggedIds),
    enabled: flaggedIds.length > 0,
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });
  const facilityName = useMemo(() => {
    const m = {};
    facilities.forEach((f) => { m[f.id] = (f.name || "").replace(/^#\d+\s*/, "").trim(); });
    return m;
  }, [facilities]);

  // staff_id -> sorted list of future rows
  const rowsByStaff = useMemo(() => {
    const m = {};
    futureRows.forEach((r) => { (m[r.staff_id] ||= []).push(r); });
    return m;
  }, [futureRows]);

  const totalFutureShifts = futureRows.length;
  const staffWithShifts = flaggedStaff.filter((s) => (rowsByStaff[s.id] || []).length > 0).length;

  return (
    <div>
      <PageHeader title="Staff Data Health" description="Staff records that need a human's attention" />

      {/* Summary tiles */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-6">
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <Ban className="w-6 h-6 text-red-600 shrink-0" />
            <div>
              <p className="text-xs text-muted-foreground">Flagged DO NOT REHIRE</p>
              <p className="text-2xl font-bold text-red-700">{flaggedStaff.length}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <ShieldAlert className="w-6 h-6 text-red-600 shrink-0" />
            <div>
              <p className="text-xs text-muted-foreground">Flagged with future shifts</p>
              <p className="text-2xl font-bold text-red-700">{staffWithShifts}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <CalendarClock className="w-6 h-6 text-red-600 shrink-0" />
            <div>
              <p className="text-xs text-muted-foreground">Future shifts to remove manually</p>
              <p className="text-2xl font-bold text-red-700">{totalFutureShifts}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
        <p className="font-semibold">DO NOT REHIRE cleanup queue</p>
        <p className="mt-0.5">
          Flagging a staff member never deletes their existing shifts — those rows stay on the schedule (marked red)
          and must be removed by hand. Each person below still holds future shifts that need to be pulled.
        </p>
      </div>

      {loadingStaff ? (
        <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : flaggedStaff.length === 0 ? (
        <EmptyState icon={ShieldAlert} title="No flagged staff" description="No staff members are flagged DO NOT REHIRE." />
      ) : (
        <div className="rounded-lg border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Staff</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Flagged</TableHead>
                <TableHead className="text-center">Future shifts</TableHead>
                <TableHead>Remaining shifts (remove manually)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {flaggedStaff.map((s) => {
                const rows = rowsByStaff[s.id] || [];
                return (
                  <TableRow key={s.id} className="align-top">
                    <TableCell className="font-medium">
                      <Link to={`/staff/${s.id}`} className="hover:underline text-foreground">
                        {s.first_name} {s.last_name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-[240px]">
                      {s.do_not_rehire_reason || "—"}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {s.do_not_rehire_at ? formatDateTimePT(s.do_not_rehire_at) : "—"}
                    </TableCell>
                    <TableCell className="text-center">
                      {loadingRows && flaggedIds.length > 0 ? (
                        <span className="text-xs text-muted-foreground">…</span>
                      ) : rows.length > 0 ? (
                        <Badge variant="outline" className="bg-red-600 text-white font-bold">{rows.length}</Badge>
                      ) : (
                        <Badge variant="outline" className="bg-emerald-100 text-emerald-700">0</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {rows.length === 0 ? (
                        <span className="text-muted-foreground">None — nothing to clean up.</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {rows.slice(0, 12).map((r) => (
                            <span key={r.id} className="inline-flex items-center rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-red-700">
                              {formatDateOnly(r.service_date)} · {facilityName[r.facility_id] || "Home"}
                            </span>
                          ))}
                          {rows.length > 12 && (
                            <span className="inline-flex items-center text-muted-foreground">+{rows.length - 12} more</span>
                          )}
                        </div>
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
