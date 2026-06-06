import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AlertTriangle, Clock, CheckCircle, XCircle, Download } from "lucide-react";
import { format, parseISO } from "date-fns";

export default function AttendanceExceptions() {
  const [data, setData] = useState({
    earlyClockIns: [],
    lateClockOuts: [],
    overtimeRequests: [],
    missingClockOuts: []
  });
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadData = async () => {
      try {
        const [auditLogs, timecards, overtimes, schedules] = await Promise.all([
          base44.entities.AccountingAuditLog?.filter({ action: 'clock_in_blocked_early' }, '-created_date', 100) || [],
          base44.entities.Timecard?.filter({ status: 'open' }) || [],
          base44.entities.OvertimeRequest?.list('-created_date', 100) || [],
          base44.entities.Schedule?.filter({ status: 'scheduled' }, '-shift_date', 100) || []
        ]);

        setData({
          earlyClockIns: auditLogs || [],
          lateClockOuts: timecards.filter(t => {
            if (!t.scheduled_end) return false;
            const minsPassed = Math.floor((new Date() - new Date(t.scheduled_end)) / 60000);
            return minsPassed > 15;
          }) || [],
          overtimeRequests: overtimes || [],
          missingClockOuts: (timecards || []).filter(t => !t.clock_out)
        });
      } catch (error) {
        console.error("Error loading exceptions:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, []);

  return (
    <PayrollAccessGuard requireAction="read">
      <PageHeader
        title="Attendance Exceptions"
        description="Review and manage attendance issues"
      >
        <Button variant="outline" className="gap-2">
          <Download className="w-4 h-4" />
          Export CSV
        </Button>
        <Button className="gap-2">
          <Download className="w-4 h-4" />
          Export PDF
        </Button>
      </PageHeader>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-amber-700 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4" />
              Early Clock-In
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-amber-700">{data.earlyClockIns.length}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-red-700 flex items-center gap-2">
              <Clock className="w-4 h-4" />
              Late Clock-Outs
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-red-700">{data.lateClockOuts.length}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-blue-700 flex items-center gap-2">
              <CheckCircle className="w-4 h-4" />
              Overtime Requests
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-blue-700">{data.overtimeRequests.length}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-purple-700 flex items-center gap-2">
              <XCircle className="w-4 h-4" />
              Missing Clock-Ins/Outs
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-purple-700">{data.missingClockOuts.length}</p>
          </CardContent>
        </Card>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
        </div>
      ) : (
        <Tabs defaultValue="early" className="w-full">
          <TabsList>
            <TabsTrigger value="early">Early Clock-In Attempts ({data.earlyClockIns.length})</TabsTrigger>
            <TabsTrigger value="late">Late Clock-Outs ({data.lateClockOuts.length})</TabsTrigger>
            <TabsTrigger value="overtime">Overtime Requests ({data.overtimeRequests.length})</TabsTrigger>
            <TabsTrigger value="missing">Missing Clock-Ins/Outs ({data.missingClockOuts.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="early">
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Scheduled Start</TableHead>
                    <TableHead>Attempted At</TableHead>
                    <TableHead>Minutes Early</TableHead>
                    <TableHead>Action Taken</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.earlyClockIns.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan="6" className="text-center py-8">No early clock-in attempts</TableCell>
                    </TableRow>
                  ) : (
                    data.earlyClockIns.map((log, idx) => (
                      <TableRow key={idx}>
                        <TableCell>{log.diff?.employee_name || "Unknown"}</TableCell>
                        <TableCell>{new Date(log.created_date).toLocaleDateString()}</TableCell>
                        <TableCell>{log.diff?.scheduled_start ? format(parseISO(log.diff.scheduled_start), 'h:mm a') : "—"}</TableCell>
                        <TableCell>{log.diff?.attempted_at ? format(parseISO(log.diff.attempted_at), 'h:mm a') : "—"}</TableCell>
                        <TableCell>
                          <Badge className="bg-amber-100 text-amber-800">{log.diff?.minutes_early || 0}</Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant="destructive">Blocked</Badge>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </Card>
          </TabsContent>

          <TabsContent value="late">
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Scheduled End</TableHead>
                    <TableHead>Minutes Late</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.lateClockOuts.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan="5" className="text-center py-8">No late clock-outs</TableCell>
                    </TableRow>
                  ) : (
                    data.lateClockOuts.map((tc, idx) => {
                      const minsPassed = Math.floor((new Date() - new Date(tc.scheduled_end)) / 60000);
                      return (
                        <TableRow key={idx}>
                          <TableCell>{tc.employee_id || "Unknown"}</TableCell>
                          <TableCell>{tc.shift_date}</TableCell>
                          <TableCell>{format(parseISO(tc.scheduled_end), 'h:mm a')}</TableCell>
                          <TableCell>
                            <Badge className="bg-red-100 text-red-800">{minsPassed}</Badge>
                          </TableCell>
                          <TableCell>
                            <Badge className="bg-gray-100 text-gray-800">Still Open</Badge>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </Card>
          </TabsContent>

          <TabsContent value="overtime">
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Overtime Minutes</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Approved By</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.overtimeRequests.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan="6" className="text-center py-8">No overtime requests</TableCell>
                    </TableRow>
                  ) : (
                    data.overtimeRequests.map((ot, idx) => (
                      <TableRow key={idx}>
                        <TableCell>{ot.employee_id || "Unknown"}</TableCell>
                        <TableCell>{ot.shift_date}</TableCell>
                        <TableCell>{ot.overtime_minutes || 0}</TableCell>
                        <TableCell className="max-w-xs truncate">{ot.reason || "—"}</TableCell>
                        <TableCell>
                          <Badge className={
                            ot.approval_status === 'approved' ? 'bg-green-100 text-green-800' :
                            ot.approval_status === 'denied' ? 'bg-red-100 text-red-800' :
                            'bg-gray-100 text-gray-800'
                          }>
                            {ot.approval_status}
                          </Badge>
                        </TableCell>
                        <TableCell>{ot.approved_by || "—"}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </Card>
          </TabsContent>

          <TabsContent value="missing">
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Scheduled Start</TableHead>
                    <TableHead>Scheduled End</TableHead>
                    <TableHead>Exception Type</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.missingClockOuts.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan="5" className="text-center py-8">No missing clock entries</TableCell>
                    </TableRow>
                  ) : (
                    data.missingClockOuts.map((tc, idx) => (
                      <TableRow key={idx}>
                        <TableCell>{tc.employee_id || "Unknown"}</TableCell>
                        <TableCell>{tc.shift_date}</TableCell>
                        <TableCell>{tc.scheduled_start ? format(parseISO(tc.scheduled_start), 'h:mm a') : "—"}</TableCell>
                        <TableCell>{tc.scheduled_end ? format(parseISO(tc.scheduled_end), 'h:mm a') : "—"}</TableCell>
                        <TableCell>
                          <Badge className="bg-purple-100 text-purple-800">No Timecard</Badge>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </PayrollAccessGuard>
  );
}