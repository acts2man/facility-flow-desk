import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer
} from "recharts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Users, DollarSign, FileText, CheckCircle, AlertTriangle, Calendar } from "lucide-react";
import { startOfWeek, endOfWeek, startOfMonth, endOfMonth, format, startOfDay } from "date-fns";

export default function PayrollDashboard() {
  const [batches, setBatches] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadData = async () => {
      try {
        const now = new Date();
        const weekStart = startOfWeek(now, { weekStartsOn: 1 });
        const weekEnd = endOfWeek(now, { weekStartsOn: 1 });
        const monthStart = startOfMonth(now);
        const monthEnd = endOfMonth(now);

        const [batchData, scheduleData] = await Promise.all([
          base44.entities.PayrollBatch?.filter({
            period_start: { $gte: monthStart.toISOString() },
            status: { $in: ['approved', 'exported', 'disbursed'] }
          }) || [],
          base44.entities.Schedule?.filter({
            shift_date: { $gte: startOfDay(now).toISOString(), $lte: monthEnd.toISOString() },
            missed_shift: true
          }) || []
        ]);

        setBatches(batchData || []);
        setSchedules(scheduleData || []);
      } catch (error) {
        console.error("Error loading payroll data:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, []);

  const contractorsPaid = batches.reduce((sum, b) => sum + (b.contractor_count || 0), 0);
  const totalDisbursements = batches.reduce((sum, b) => sum + (b.total_gross_pay || 0), 0);
  const disbursementBatches = batches.filter(b => !b.exported_to_accounting).length;
  const weekMissed = schedules.filter(s => {
    const date = new Date(s.shift_date);
    const weekStart = startOfWeek(new Date(), { weekStartsOn: 1 });
    const weekEnd = endOfWeek(new Date(), { weekStartsOn: 1 });
    return date >= weekStart && date <= weekEnd;
  }).length;
  const monthMissed = schedules.length;

  const generateChartData = () => {
    const chartMap = {};
    batches.forEach(batch => {
      const week = format(startOfWeek(new Date(batch.period_start), { weekStartsOn: 1 }), 'MMM d');
      if (!chartMap[week]) chartMap[week] = { week, disbursements: 0, contractors: 0 };
      chartMap[week].disbursements += batch.total_gross_pay || 0;
      chartMap[week].contractors += batch.contractor_count || 0;
    });
    return Object.values(chartMap).slice(-8);
  };

  const formatCurrency = (amount) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    }).format(amount);
  };

  return (
    <PayrollAccessGuard requireAction="read">
      <PageHeader
        title="Contractor Pay & Time"
        description="Manage contractor disbursements, timekeeping, and attendance"
      >
        <Button variant="outline">Exceptions</Button>
        <Button className="gap-2">
          Export Disbursements
        </Button>
      </PageHeader>

      {isLoading ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                  <Users className="w-4 h-4" />
                  Contractors Paid (MTD)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{contractorsPaid}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                  <DollarSign className="w-4 h-4" />
                  Total Disbursements (MTD)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{formatCurrency(totalDisbursements)}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                  <FileText className="w-4 h-4" />
                  Disbursement Batches
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{disbursementBatches}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                  <CheckCircle className="w-4 h-4" />
                  Attendance Rate
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">—</p>
              </CardContent>
            </Card>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-red-600 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  Missed Shifts (This Week)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold text-red-600">{weekMissed}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-orange-600 flex items-center gap-2">
                  <Calendar className="w-4 h-4" />
                  Missed Shifts (MTD)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold text-orange-600">{monthMissed}</p>
              </CardContent>
            </Card>
          </div>

          <Tabs defaultValue="overview" className="w-full">
            <TabsList>
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="missed">Missed Shifts</TabsTrigger>
              <TabsTrigger value="pto">PTO Balances</TabsTrigger>
            </TabsList>

            <TabsContent value="overview">
              <Card>
                <CardHeader>
                  <CardTitle>Disbursement Trend (Last 8 Weeks)</CardTitle>
                </CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={300}>
                    <BarChart data={generateChartData()}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="week" />
                      <YAxis />
                      <Tooltip />
                      <Legend />
                      <Bar dataKey="disbursements" fill="#3b82f6" name="Disbursements ($)" />
                      <Bar dataKey="contractors" fill="#10b981" name="Contractors" />
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="missed">
              <Card>
                <CardContent className="pt-6">
                  {schedules.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12">
                      <CheckCircle className="w-12 h-12 text-green-500 mb-3" />
                      <p className="text-lg font-semibold text-foreground">No missed shifts this month</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {schedules.map((shift, idx) => (
                        <div key={idx} className="border rounded-lg p-4">
                          <p className="font-medium">{shift.contractor_id} — {shift.shift_date}</p>
                          <p className="text-sm text-muted-foreground">
                            {shift.scheduled_start} - {shift.scheduled_end}
                          </p>
                          {shift.missed_reason && (
                            <Badge className="mt-2 text-xs bg-destructive text-destructive-foreground">
                              {shift.missed_reason.replace(/_/g, ' ')}
                            </Badge>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="pto">
              <Card>
                <CardContent className="pt-6">
                  <p className="text-sm text-muted-foreground mb-4">
                    View and manage contractor PTO balances. Only PTO-eligible contractors are shown.
                  </p>
                  <Button>View All PTO Balances</Button>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
    </PayrollAccessGuard>
  );
}