import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Clock, AlertTriangle, CheckCircle, XCircle } from "lucide-react";
import { format, parseISO } from "date-fns";
import DoubleShiftBadge from "@/components/workforce/DoubleShiftBadge";

export default function TimecardApproval() {
  const [timecards, setTimecards] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadTimecards = async () => {
      try {
        const data = await base44.entities.Timecard.filter({ status: 'submitted' }, '-shift_date');
        setTimecards(data || []);
      } catch (error) {
        console.error("Error loading timecards:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadTimecards();
  }, []);

  const pendingTimecards = timecards.filter(t => t.status === 'submitted');
  const needsOvertimeApproval = timecards.filter(t => t.overtime_hours && t.overtime_hours > 0);

  const handleApprove = async (timecard) => {
    try {
      await base44.entities.Timecard.update(timecard.id, {
        status: 'approved',
        approved_by: (await base44.auth.me()).email,
        approved_at: new Date().toISOString()
      });
      setTimecards(timecards.map(t => t.id === timecard.id ? { ...t, status: 'approved' } : t));
    } catch (error) {
      console.error("Error approving timecard:", error);
    }
  };

  const handleDeny = async (timecard) => {
    const reason = prompt("Enter denial reason:");
    if (!reason) return;
    try {
      await base44.entities.Timecard.update(timecard.id, {
        status: 'denied',
        denied_reason: reason
      });
      setTimecards(timecards.map(t => t.id === timecard.id ? { ...t, status: 'denied' } : t));
    } catch (error) {
      console.error("Error denying timecard:", error);
    }
  };

  return (
    <PayrollAccessGuard requireAction="write">
      <PageHeader
        title="Timecard Approval"
        description="Review and approve contractor timecards"
      >
        <Badge variant="outline" className="gap-2">
          <Clock className="w-3 h-3" />
          {pendingTimecards.length} Pending
        </Badge>
        {needsOvertimeApproval.length > 0 && (
          <Badge variant="outline" className="gap-2 bg-amber-100 text-amber-800 border-amber-200">
            <AlertTriangle className="w-3 h-3" />
            {needsOvertimeApproval.length} Overtime
          </Badge>
        )}
      </PageHeader>

      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
        </div>
      ) : pendingTimecards.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-64">
          <CheckCircle className="w-12 h-12 text-green-500 mb-3" />
          <p className="text-lg font-semibold text-foreground">All Caught Up!</p>
          <p className="text-sm text-muted-foreground">No timecards pending approval at this time.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {pendingTimecards.map(timecard => (
            <Card key={timecard.id} className="hover:shadow-lg transition-shadow">
              <CardContent className="pt-6">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 space-y-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center text-sm font-bold text-blue-700">
                        {timecard.contractor_id?.substring(0, 2).toUpperCase()}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <p className="font-medium text-foreground">{timecard.contractor_id}</p>
                          <DoubleShiftBadge tc={timecard} />
                        </div>
                        {timecard.overtime_hours > 0 && (
                          <Badge className="bg-amber-100 text-amber-800 border-amber-200 text-xs">
                            Overtime Approval Needed
                          </Badge>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-4 gap-4 text-sm">
                      <div>
                        <p className="text-muted-foreground">Shift Date</p>
                        <p className="font-medium">{format(parseISO(timecard.shift_date + 'T00:00:00'), 'MMM d, yyyy')}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Clock In</p>
                        <p className="font-medium">{format(parseISO(timecard.clock_in), 'h:mm a')}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Clock Out</p>
                        <p className="font-medium">{format(parseISO(timecard.clock_out), 'h:mm a')}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Total Hours</p>
                        <p className="text-lg font-bold">{(timecard.total_hours || 0).toFixed(1)} hrs</p>
                      </div>
                    </div>

                    <div className="bg-gray-50 rounded-lg p-4 grid grid-cols-3 gap-4 text-sm">
                      <div>
                        <p className="text-muted-foreground">Regular Hours</p>
                        <p className="font-semibold">{(timecard.regular_hours || 0).toFixed(1)}</p>
                      </div>
                      {timecard.overtime_hours > 0 && (
                        <div>
                          <p className="text-amber-600 font-medium">Overtime Hours</p>
                          <p className="font-semibold text-amber-700">{(timecard.overtime_hours || 0).toFixed(1)}</p>
                        </div>
                      )}
                      {timecard.doubletime_hours > 0 && (
                        <div>
                          <p className="text-red-600 font-medium">Double Time</p>
                          <p className="font-semibold text-red-700">{(timecard.doubletime_hours || 0).toFixed(1)}</p>
                        </div>
                      )}
                    </div>

                    {timecard.end_of_shift_notes && (
                      <div className="bg-blue-50 p-3 rounded-lg border border-blue-200">
                        <p className="text-sm font-medium text-blue-900">Notes</p>
                        <p className="text-sm text-blue-800">{timecard.end_of_shift_notes}</p>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col gap-2">
                    <Button size="sm" onClick={() => handleApprove(timecard)} className="bg-green-600 hover:bg-green-700">
                      <CheckCircle className="w-4 h-4 mr-1" />
                      Approve
                    </Button>
                    <Button size="sm" variant="destructive" onClick={() => handleDeny(timecard)}>
                      <XCircle className="w-4 h-4 mr-1" />
                      Deny
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </PayrollAccessGuard>
  );
}