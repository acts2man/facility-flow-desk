import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Mail, Phone, User } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

const ROLE_LABELS = { care_home_staff: "Caregiver", care_home_admin: "Home Admin", care_home_director: "Director", manager: "Manager", placement_agent: "Float/Roaming" };
const ROLE_COLORS = { care_home_admin: "bg-purple-100 text-purple-700", care_home_staff: "bg-blue-100 text-blue-700", care_home_director: "bg-green-100 text-green-700", manager: "bg-amber-100 text-amber-700", placement_agent: "bg-cyan-100 text-cyan-700" };

const DAYS = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const SHIFTS = ["Morning","Afternoon","Evening","Night"];

export default function ScheduleTab({ careHome }) {
  const { data: allStaff = [] } = useQuery({ queryKey: ["all-staff"], queryFn: () => base44.entities.Staff.list() });
  const staff = useMemo(() => allStaff.filter(s => s.care_home_assignments?.includes(careHome?.id)), [allStaff, careHome?.id]);
  const isFloat = s => (s.care_home_assignments?.length > 1) || s.role === "placement_agent";

  const stats = [
    { label: "Active Staff", value: staff.filter(s => s.status === "active").length, color: "text-blue-600" },
    { label: "Admin Staff", value: staff.filter(s => ["care_home_admin","care_home_director"].includes(s.role)).length, color: "text-purple-600" },
    { label: "Caregivers", value: staff.filter(s => s.role === "care_home_staff").length, color: "text-green-600" },
    { label: "Float/Roaming", value: staff.filter(isFloat).length, color: "text-amber-600" },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {stats.map(s => (
          <Card key={s.label}><CardContent className="p-4">
            <p className="text-xs text-muted-foreground">{s.label}</p>
            <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
          </CardContent></Card>
        ))}
      </div>

      <div className="grid lg:grid-cols-3 gap-6 max-md:[&>*]:min-w-0">
        {/* Staff list */}
        <div className="lg:col-span-2">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Staff Members</CardTitle></CardHeader>
            <CardContent className="p-0">
              <div className="divide-y divide-border">
                {staff.map(s => (
                  <div key={s.id} className="flex items-center gap-4 px-4 py-3">
                    <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center text-sm font-bold shrink-0">
                      {s.full_name?.[0] || "?"}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-medium">{s.full_name}</p>
                        <Badge className={`text-xs ${ROLE_COLORS[s.role] || ""}`}>{ROLE_LABELS[s.role] || s.role}</Badge>
                        {isFloat(s) && <Badge className="text-xs bg-amber-50 text-amber-700">Float</Badge>}
                      </div>
                      <div className="flex gap-3 mt-0.5 text-xs text-muted-foreground max-md:flex-wrap max-md:gap-x-3 max-md:gap-y-0.5 max-md:[overflow-wrap:anywhere]">
                        {s.user_email && <span className="flex items-center gap-1"><Mail className="w-3 h-3" />{s.user_email}</span>}
                        {s.phone && <span className="flex items-center gap-1"><Phone className="w-3 h-3" />{s.phone}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground shrink-0">
                      <span className={`w-1.5 h-1.5 rounded-full ${s.status === "active" ? "bg-green-500" : "bg-gray-400"}`} />
                      <span className="capitalize">{s.status}</span>
                    </div>
                  </div>
                ))}
                {staff.length === 0 && <p className="text-sm text-muted-foreground text-center py-6">No staff assigned.</p>}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Heatmap */}
        <div>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Coverage Heatmap</CardTitle></CardHeader>
            <CardContent>
              <div className="overflow-x-auto" data-phone-table="grid">
                <table className="w-full text-xs">
                  <thead>
                    <tr>
                      <th className="text-left font-medium text-muted-foreground pb-2 pr-2">Shift</th>
                      {DAYS.map(d => <th key={d} className="text-center font-medium text-muted-foreground pb-2 px-1">{d}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {SHIFTS.map(shift => (
                      <tr key={shift}>
                        <td className="pr-2 py-1.5 text-muted-foreground font-medium whitespace-nowrap">{shift}</td>
                        {DAYS.map(d => (
                          <td key={d} className="text-center py-1.5 px-1">
                            <span className="inline-block w-7 h-7 max-md:w-6 max-md:h-6 rounded bg-muted text-muted-foreground flex items-center justify-center text-xs">—</span>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-xs text-muted-foreground mt-3 italic">Coverage heatmap requires Shift and Attendance entities to track actual vs. planned staffing.</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}