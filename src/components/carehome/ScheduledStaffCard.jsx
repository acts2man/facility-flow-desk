import React, { useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CalendarRange, Printer } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { todayLA } from "@/lib/dateLA";
import { isOverseerRole } from "@/lib/overseerAccess";
import { scheduledWindow, summarizeScheduledStaff, buildRosterHtml, roleLabel, fmtDate } from "@/lib/homeScheduledStaff";
import { fetchHomeScheduledStaff } from "@/lib/homeScheduledStaffApi";
import { fetchHomeStaffLeaderRows, applyHomeStaffLeaderRule } from "@/lib/homeStaffLeaderRule";

// "Scheduled here in the last 4 weeks" on the Staff Association tab (owner request 2026-12-29): the people on the scheduling board
// at this home, a link to the board, and a printable LIC 500 style roster of the same list. Read only.
export default function ScheduledStaffCard({ careHome }) {
  const { functionalRole, user } = useAuth();
  const overseer = isOverseerRole(functionalRole);
  const facilityId = careHome?.facility_id || null;
  const today = todayLA();
  const range = scheduledWindow(today);
  const { data, isLoading, error } = useQuery({
    queryKey: ["home-scheduled-staff", facilityId, range.start, range.end, overseer],
    queryFn: () => fetchHomeScheduledStaff({ facilityId, ...range, overseer }),
    enabled: !!facilityId,
    staleTime: 5 * 60 * 1000,
  });
  // Home Directors and Team Leads are left off unless at this home they are the licensee, a caregiver or the administrator on
  // record (owner rule 2026-12-29, homeStaffLeaderRule.js). The same list feeds the LIC 500 print.
  const { data: leaderAnswer, isLoading: leadersLoading } = useQuery({
    queryKey: ["home-staff-leader-rows", facilityId],
    queryFn: () => fetchHomeStaffLeaderRows(facilityId),
    enabled: !!facilityId,
    staleTime: 5 * 60 * 1000,
  });
  const people = useMemo(
    () => (data
      ? applyHomeStaffLeaderRule(
          summarizeScheduledStaff(data.rows, data.staffById, data.firstShiftById),
          leaderAnswer ? leaderAnswer.leaders : null,
          { idOf: (p) => p.staff_id, titleOf: (p) => p.role },
        )
      : []),
    [data, leaderAnswer],
  );
  const boardHref = facilityId ? `/scheduling?home=${encodeURIComponent(facilityId)}` : "/scheduling";

  const print = () => {
    const html = buildRosterHtml({
      homeName: (careHome?.name || "").replace(/^#\d+\s*/, "").trim(),
      licenseNumber: careHome?.care_home_license_number || "",
      preparedBy: user?.full_name || user?.display_name || "",
      todayISO: today,
      window: range,
      people,
    });
    const win = window.open("", "_blank");
    if (!win) return;
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  };

  return (
    <Card>
      <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">Scheduled here in the last 4 weeks</CardTitle>
        <div className="flex gap-2">
          <Button asChild size="sm" variant="outline">
            <Link to={boardHref}><CalendarRange className="w-4 h-4 mr-1.5" />Schedule board</Link>
          </Button>
          <Button size="sm" variant="outline" onClick={print} disabled={isLoading || leadersLoading || !!error}>
            <Printer className="w-4 h-4 mr-1.5" />Print LIC 500 roster
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <p className="text-xs text-muted-foreground mb-2">
          From the schedule board, {fmtDate(range.start)} to {fmtDate(range.end)}. Cancelled shifts are left out.
        </p>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : error ? (
          <p className="text-sm text-red-600">Could not load the schedule for this home.</p>
        ) : people.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nobody was scheduled at this home in the last 4 weeks.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground border-b">
                  <th className="py-1 pr-3">Name</th><th className="py-1 pr-3">Role</th><th className="py-1 pr-3">Shifts</th>
                  <th className="py-1 pr-3">Days</th><th className="py-1 pr-3">Hours</th><th className="py-1">Last shift</th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.staff_id} className="border-b last:border-0">
                    <td className="py-1.5 pr-3">
                      {overseer ? p.name : <Link className="text-primary hover:underline" to={`/staff/${p.staff_id}`}>{p.name}</Link>}
                    </td>
                    <td className="py-1.5 pr-3">{p.home_list_label || roleLabel(p.role)}</td>
                    <td className="py-1.5 pr-3">{p.shifts}</td>
                    <td className="py-1.5 pr-3">{p.days}</td>
                    <td className="py-1.5 pr-3">{p.hours}</td>
                    <td className="py-1.5">{fmtDate(p.lastDate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
