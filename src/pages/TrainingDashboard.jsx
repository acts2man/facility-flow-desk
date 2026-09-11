import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import { BarChart, Bar, PieChart, Pie, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Cell } from "recharts";
import { Clock, Users, AlertTriangle, Award } from "lucide-react";
import { startOfMonth, endOfMonth, startOfQuarter, endOfQuarter, startOfYear, endOfYear } from "date-fns";

export default function TrainingDashboard() {
  const [period, setPeriod] = useState("month");
  const [selectedLLC, setSelectedLLC] = useState("all");
  const [selectedDept, setSelectedDept] = useState("all");
  const [data, setData] = useState(null);
  const [llcs, setLLCs] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  const deptOptions = ["All", "Office", "Placement", "Care Home"];
  const chartColors = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];

  useEffect(() => {
    const loadData = async () => {
      try {
        const llcData = await base44.entities.LLC.filter({ status: "active" });
        setLLCs(llcData || []);

        const now = new Date();
        let startDate, endDate;

        switch (period) {
          case "month":
            startDate = startOfMonth(now);
            endDate = endOfMonth(now);
            break;
          case "quarter":
            startDate = startOfQuarter(now);
            endDate = endOfQuarter(now);
            break;
          case "year":
            startDate = startOfYear(now);
            endDate = endOfYear(now);
            break;
          default:
            startDate = startOfMonth(now);
            endDate = endOfMonth(now);
        }

        const [contractorData, trainingData, courseData] = await Promise.all([
          base44.entities.Contractor.filter({ status: "active" }),
          base44.entities.ContractorTrainingRecord.list(),
          base44.entities.TrainingCourse.filter({ active: true })
        ]);

        const filteredContractors = (contractorData || [])
          .filter(c => selectedLLC === "all" || c.llc_id === selectedLLC)
          .filter(c => selectedDept === "all" || c.department === selectedDept.toLowerCase());

        const filteredTraining = (trainingData || []).filter(t => {
          const deptMatch = !selectedDept || selectedDept === "all" || 
            contractorData.find(c => c.id === t.contractor_id)?.department === selectedDept.toLowerCase();
          return deptMatch;
        });

        const totalHours = filteredTraining.reduce((sum, t) => sum + (t.hours_completed || 0), 0);
        const avgHours = filteredContractors.length > 0 ? totalHours / filteredContractors.length : 0;
        const expiringCount = filteredTraining.filter(t => {
          if (!t.expires_on) return false;
          const expiryDate = new Date(t.expires_on);
          const daysUntilExpiry = Math.ceil((expiryDate - now) / (1000 * 60 * 60 * 24));
          return daysUntilExpiry > 0 && daysUntilExpiry <= 30;
        }).length;
        const completedCount = filteredTraining.filter(t => t.status === 'completed').length;

        // Hours by department
        const hoursByDept = {};
        filteredTraining.forEach(t => {
          const dept = contractorData.find(c => c.id === t.contractor_id)?.department || 'Unknown';
          hoursByDept[dept] = (hoursByDept[dept] || 0) + (t.hours_completed || 0);
        });
        const deptChartData = Object.entries(hoursByDept).map(([dept, hours]) => ({
          name: dept.replace(/_/g, ' ').toUpperCase(),
          hours: hours
        }));

        // Category breakdown
        const byCategoryMap = {};
        filteredTraining.forEach(t => {
          const course = (courseData || []).find(c => c.id === t.course_id);
          const cat = course?.category || 'other';
          byCategoryMap[cat] = (byCategoryMap[cat] || 0) + 1;
        });
        const categoryData = Object.entries(byCategoryMap).map(([cat, count]) => ({
          name: cat.replace(/_/g, ' ').toUpperCase(),
          value: count
        }));

        setData({
          stats: {
            totalHours: totalHours.toFixed(1),
            avgHours: avgHours.toFixed(1),
            expiringCount,
            completedCount
          },
          charts: {
            deptChart: deptChartData,
            categoryChart: categoryData
          }
        });
      } catch (error) {
        console.error("Error loading training data:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, [period, selectedLLC, selectedDept]);

  return (
    // Training is a Workforce page (compliance/training hours — 602/603/625
    // renewals), NOT pay-rate data, so it is gated by the standard route-level
    // ACL (canAccess / Layout guard), like Staff Directory and Scheduling. It
    // was previously wrapped in <PayrollAccessGuard> (canViewPayRates), which
    // wrongly restricted it to the pay-rate tier and blocked Team Lead
    // (compliance_manager) and Home Director (home_director) — neither of whom
    // may see pay data, yet both must manage/verify training. Guard removed.
    <>
      <PageHeader
        title="Training Dashboard"
        description="Track training hours, completion, and compliance"
      />

      <div className="flex gap-4 mb-6">
        <Select value={period} onValueChange={setPeriod}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="month">This Month</SelectItem>
            <SelectItem value="quarter">This Quarter</SelectItem>
            <SelectItem value="year">This Year</SelectItem>
          </SelectContent>
        </Select>

        <Select value={selectedLLC} onValueChange={setSelectedLLC}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All LLCs</SelectItem>
            {sortLlcsByLabel(llcs).map(llc => (
              <SelectItem key={llc.id} value={llc.id}>{llcShortName(llc)}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={selectedDept} onValueChange={setSelectedDept}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {deptOptions.map(dept => (
              <SelectItem key={dept} value={dept}>{dept}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {isLoading || !data ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                  <Clock className="w-4 h-4" />
                  Total Hours
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{data.stats.totalHours}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                  <Users className="w-4 h-4" />
                  Avg Hours/Contractor
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{data.stats.avgHours}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-amber-700 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  Expiring (30 days)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold text-amber-700">{data.stats.expiringCount}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                  <Award className="w-4 h-4" />
                  Completed Trainings
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{data.stats.completedCount}</p>
              </CardContent>
            </Card>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
            <Card>
              <CardHeader>
                <CardTitle>Training Hours by Department</CardTitle>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={300}>
                  <BarChart data={data.charts.deptChart}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" />
                    <YAxis />
                    <Tooltip />
                    <Bar dataKey="hours" fill="#3b82f6" />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Training Categories</CardTitle>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={300}>
                  <PieChart>
                    <Pie
                      data={data.charts.categoryChart}
                      cx="50%"
                      cy="50%"
                      labelLine={false}
                      label={({ name }) => name}
                      outerRadius={80}
                      fill="#8884d8"
                      dataKey="value"
                    >
                      {data.charts.categoryChart.map((_, index) => (
                        <Cell key={`cell-${index}`} fill={chartColors[index % chartColors.length]} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </>
  );
}