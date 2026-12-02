import React, { useState } from "react";
import { format, subDays, startOfWeek, endOfWeek } from "date-fns";
import { BarChart3, Users, Clock, Camera, AlertTriangle, Download, FileText } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LeadershipReportMount } from "@/components/overseer/Slice2Mounts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const REPORTS = [
  { id: "daily_summary",    title: "Daily Summary",      desc: "Tasks completed/missing, photos, incidents, requests", icon: BarChart3 },
  { id: "roster_snapshot",  title: "Roster Snapshot",    desc: "Current residents and bed assignments",                icon: Users },
  { id: "time_cards",       title: "Time Cards",         desc: "Hours per caregiver and attendance summary",           icon: Clock },
  { id: "activities_digest",title: "Activities Digest",  desc: "Activity logs and photo collections",                  icon: Camera },
  { id: "compliance_score", title: "Compliance Score",   desc: "7-day and 30-day compliance metrics",                  icon: AlertTriangle },
];

const QUICK_RANGES = [
  { label: "Today", value: "today" },
  { label: "Yesterday", value: "yesterday" },
  { label: "Last 7 Days", value: "last7" },
  { label: "This Week", value: "thisweek" },
  { label: "Last 30 Days", value: "last30" },
];

function applyQuickRange(val, setFrom, setTo) {
  const today = new Date();
  if (val === "today") { const d = format(today, "yyyy-MM-dd"); setFrom(d); setTo(d); }
  else if (val === "yesterday") { const d = format(subDays(today, 1), "yyyy-MM-dd"); setFrom(d); setTo(d); }
  else if (val === "last7") { setFrom(format(subDays(today, 7), "yyyy-MM-dd")); setTo(format(today, "yyyy-MM-dd")); }
  else if (val === "thisweek") { setFrom(format(startOfWeek(today, { weekStartsOn: 1 }), "yyyy-MM-dd")); setTo(format(endOfWeek(today, { weekStartsOn: 1 }), "yyyy-MM-dd")); }
  else if (val === "last30") { setFrom(format(subDays(today, 30), "yyyy-MM-dd")); setTo(format(today, "yyyy-MM-dd")); }
}

/**
 * Props: { careHome, showLeadershipReport }. showLeadershipReport is decided by the page (page_open.report 'true' AND leadership AND not the
 * overseer); it is false by default, so every existing caller renders exactly what it did before. The section is read-only.
 */
export default function ReportsTab({ careHome, showLeadershipReport = false }) {
  const [fromDate, setFromDate] = useState(format(subDays(new Date(), 7), "yyyy-MM-dd"));
  const [toDate, setToDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [generating, setGenerating] = useState({});
  const [lastGenerated, setLastGenerated] = useState({});

  function generate(reportId, fmt) {
    setGenerating(p => ({ ...p, [reportId + fmt]: true }));
    setTimeout(() => {
      const filename = `${careHome?.name || "CareHome"}_${reportId}_${format(new Date(), "yyyy-MM-dd")}.${fmt}`;
      const blob = new Blob([`${fmt.toUpperCase()} Report: ${reportId}\nFrom: ${fromDate} To: ${toDate}`], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = filename; a.click();
      URL.revokeObjectURL(url);
      setGenerating(p => ({ ...p, [reportId + fmt]: false }));
      setLastGenerated(p => ({ ...p, [reportId]: new Date() }));
    }, 2000);
  }

  return (
    <div className="space-y-6">
      {showLeadershipReport && (
        <section data-testid="overseer-report-section" aria-label="Overseer report">
          <LeadershipReportMount />
        </section>
      )}
      {/* Date controls */}
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <Label className="text-xs mb-1 block">From</Label>
              <Input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className="h-8 text-xs w-36" />
            </div>
            <div>
              <Label className="text-xs mb-1 block">To</Label>
              <Input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className="h-8 text-xs w-36" />
            </div>
            <div>
              <Label className="text-xs mb-1 block">Quick Select</Label>
              <Select onValueChange={v => applyQuickRange(v, setFromDate, setToDate)}>
                <SelectTrigger className="h-8 text-xs w-36"><SelectValue placeholder="Choose..." /></SelectTrigger>
                <SelectContent>{QUICK_RANGES.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Report cards */}
      <div className="grid md:grid-cols-2 gap-4">
        {REPORTS.map(r => {
          const Icon = r.icon;
          const last = lastGenerated[r.id];
          return (
            <Card key={r.id}>
              <CardContent className="p-4 flex items-start gap-4">
                <div className="p-2 bg-blue-100 rounded-lg shrink-0"><Icon className="w-4 h-4 text-blue-600" /></div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold">{r.title}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{r.desc}</p>
                  {last && <p className="text-xs text-muted-foreground mt-1">Last generated: {format(last, "h:mm a")}</p>}
                  <div className="flex gap-2 mt-3">
                    <Button size="sm" variant="outline" className="h-7 text-xs" disabled={generating[r.id + "pdf"]} onClick={() => generate(r.id, "pdf")}>
                      <FileText className="w-3 h-3 mr-1" />{generating[r.id + "pdf"] ? "Generating..." : "PDF Report"}
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs" disabled={generating[r.id + "csv"]} onClick={() => generate(r.id, "csv")}>
                      <Download className="w-3 h-3 mr-1" />{generating[r.id + "csv"] ? "Generating..." : "CSV Export"}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}