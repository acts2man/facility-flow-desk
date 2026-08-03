import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Clock, TrendingUp, Calendar, DollarSign } from "lucide-react";
import { format, parseISO, startOfWeek, startOfMonth, endOfMonth, endOfWeek } from "date-fns";

export default function ContractorPortal() {
  const [user, setUser] = useState(null);
  const [contractor, setContractor] = useState(null);
  const [weekTimecards, setWeekTimecards] = useState([]);
  const [monthTimecards, setMonthTimecards] = useState([]);
  const [upcomingShifts, setUpcomingShifts] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadData = async () => {
      try {
        const currentUser = await base44.auth.me();
        setUser(currentUser);

        const contractors = await base44.entities.Contractor.filter({ user_id: currentUser.id, status: "active" });
        if (contractors && contractors.length > 0) {
          const c = contractors[0];
          setContractor(c);

          const today = new Date();
          const weekStart = startOfWeek(today, { weekStartsOn: 1 });
          const weekEnd = endOfWeek(today, { weekStartsOn: 1 });
          const monthStart = startOfMonth(today);
          const monthEnd = endOfMonth(today);

          const [weekData, monthData, shiftsData] = await Promise.all([
            base44.entities.Timecard.filter({
              contractor_id: c.id,
              shift_date: { $gte: weekStart.toISOString(), $lte: weekEnd.toISOString() },
              status: { $in: ['approved', 'submitted'] }
            }),
            base44.entities.Timecard.filter({
              contractor_id: c.id,
              shift_date: { $gte: monthStart.toISOString(), $lte: monthEnd.toISOString() },
              status: { $in: ['approved', 'submitted'] }
            }),
            base44.entities.Schedule.filter({
              contractor_id: c.id,
              shift_date: { $gte: today.toISOString() },
              status: 'scheduled'
            }, 'shift_date', 5),
          ]);

          setWeekTimecards(weekData || []);
          setMonthTimecards(monthData || []);
          setUpcomingShifts(shiftsData || []);
        }
      } catch (error) {
        console.error("Error loading contractor portal:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, []);

  const weekHours = weekTimecards.reduce((sum, t) => sum + (t.total_hours || 0), 0);
  const monthHours = monthTimecards.reduce((sum, t) => sum + (t.total_hours || 0), 0);
  const pendingApproval = weekTimecards.filter(t => t.status === 'submitted').length;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!contractor) {
    return (
      <div className="flex flex-col items-center justify-center h-64">
        <p className="text-lg font-semibold text-foreground">No contractor profile found</p>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title={`Welcome, ${contractor.name}`}
        description={`${contractor.role} • ${contractor.department}`}
      />

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Clock className="w-4 h-4" />
              Hours This Week
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{weekHours.toFixed(1)}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <TrendingUp className="w-4 h-4" />
              Hours This Month
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{monthHours.toFixed(1)}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Calendar className="w-4 h-4" />
              Upcoming Shifts
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{upcomingShifts.length}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <DollarSign className="w-4 h-4" />
              Pending Approval
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-amber-600">{pendingApproval}</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Upcoming Schedule</CardTitle>
          </CardHeader>
          <CardContent>
            {upcomingShifts.length === 0 ? (
              <p className="text-muted-foreground">No upcoming shifts scheduled</p>
            ) : (
              <div className="space-y-3">
                {upcomingShifts.map(shift => (
                  <div key={shift.id} className="pb-3 border-b last:border-b-0">
                    <p className="font-medium">{format(parseISO(shift.shift_date + 'T00:00:00'), 'EEEE, MMM d')}</p>
                    <p className="text-sm text-muted-foreground">
                      {format(parseISO(shift.scheduled_start), 'h:mm a')} - {format(parseISO(shift.scheduled_end), 'h:mm a')}
                    </p>
                    <Badge className="mt-2 text-xs bg-blue-100 text-blue-800">
                      {(shift.scheduled_hours || 0).toFixed(1)} hrs
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}