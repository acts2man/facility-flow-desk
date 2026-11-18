// Bi-Weekly Time Sheet — a printable two-week caregiver time sheet with the
// name, home and dates filled in. Print-only (window.print / Save as PDF).
//
//  • Worker-facing: the home's clean display name only (formatFacilityDisplayName).
//    No LLC name or code, no "#NN" home number, no parent company name.
//  • Caregivers are listed through staff_role_assignment (active rows at the
//    selected home) → staff. No pay columns are read or shown.
//  • Every field is optional; anything left empty prints as a blank line.
//  • Printing emits the sheet and nothing else (#timesheet-root visibility rule,
//    same technique as LetterheadGenerator). Not saved to the Documents list.

import { filterAll } from "@/lib/paginatedFetch";
import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Clock, Printer, User } from "lucide-react";
import { GeneratorHeader, PreviewDialog, SectionCard, useGeneratorActions } from "./GeneratorShell";
import { todayLA } from "@/lib/dateLA";
import { formatFacilityDisplayName } from "@/lib/facilityNames";
import { staffRoleLabel } from "@/lib/staffRoles";

const NO_STAFF = "__none__";
const TYPED_NAME = "__typed__";
const BLUE = "#1F87B8";
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const COLUMNS = [
  { head: "Date" },
  { head: "Start Time" },
  { head: "1st Lunch Break Time-Out", note: "*During First 5 hours of Work" },
  { head: "1st Lunch Break Time-in" },
  { head: "2nd Break Time-out" },
  { head: "2nd Break Time- in" },
  { head: "3rd Break Time-Out", note: "*offsite/ Reliever" },
  { head: "3rd Break Time in" },
  { head: "Shift End Time" },
  { head: "Total Hrs/ Days" },
];
const SAMPLE = ["Sample", "7am", "11 am", "12pm", "2pm", "3pm", "6pm", "7pm", "6:59am", "14Hrs"];

const parseISO = (iso) => {
  const [y, m, d] = String(iso || "").split("-").map(Number);
  return y && m && d ? { y, m, d } : null;
};

/** Most recent Sunday (today if today is Sunday), as YYYY-MM-DD, from a LA date. */
export function mostRecentSunday(todayIso) {
  const p = parseISO(todayIso);
  if (!p) return "";
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d));
  dt.setUTCDate(dt.getUTCDate() - dt.getUTCDay());
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** "Sun 11/15" for startIso + offset days; "" when no valid start date. */
export function sheetDateLabel(startIso, offset) {
  const p = parseISO(startIso);
  if (!p) return "";
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + offset));
  return `${DAY_NAMES[dt.getUTCDay()]} ${dt.getUTCMonth() + 1}/${dt.getUTCDate()}`;
}

const cell = { border: "1px solid #111", textAlign: "center", padding: "0 2px", fontSize: "9.5px" };
const head = {
  ...cell, fontFamily: "Georgia, 'Times New Roman', serif", fontWeight: 700,
  fontSize: "9px", lineHeight: 1.15, padding: "3px 2px", verticalAlign: "top",
};

function WeekTable({ weekLabel, startIso, weekIndex, withSample }) {
  const rows = Array.from({ length: 7 }, (_, i) => sheetDateLabel(startIso, weekIndex * 7 + i));
  const rowH = { height: "0.27in" };
  return (
    <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed", marginBottom: "0.16in" }}>
      <thead>
        <tr>
          {COLUMNS.map((c, i) => (
            <th key={c.head} style={{ ...head, width: i === 0 ? "11%" : i === 9 ? "10%" : "9.9%" }}>
              {c.head}
              {i === 0 && <div style={{ marginTop: "2px" }}>{weekLabel}</div>}
              {c.note && (
                <div style={{ fontStyle: "italic", textDecoration: "underline", fontWeight: 400, marginTop: "2px" }}>
                  {c.note}
                </div>
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {withSample && (
          <tr style={rowH}>
            {SAMPLE.map((v, i) => (
              <td key={i} style={i === 9 ? { ...cell, fontWeight: 700, fontSize: "11.5px" } : cell}>{v}</td>
            ))}
          </tr>
        )}
        {rows.map((label, r) => (
          <tr key={r} style={rowH}>
            {COLUMNS.map((_, i) => <td key={i} style={cell}>{i === 0 ? label : ""}</td>)}
          </tr>
        ))}
        <tr style={rowH}>
          <td style={{ ...cell, fontWeight: 700, textAlign: "left", paddingLeft: "4px" }}>Total:</td>
          {COLUMNS.slice(1).map((_, i) => <td key={i} style={cell} />)}
        </tr>
      </tbody>
    </table>
  );
}

function Blank({ value, width }) {
  return (
    <span style={{
      display: "inline-block", width, borderBottom: "1px solid #111", minHeight: "1.2em",
      verticalAlign: "bottom", paddingLeft: "4px", fontWeight: 400,
    }}>{value || " "}</span>
  );
}

export default function BiWeeklyTimeSheetGenerator({ onBack }) {
  const [formData, setFormData] = useState({
    facility_id: "",
    staff_pick: NO_STAFF,
    typed_name: "",
    job_title: "",
    start_date: mostRecentSunday(todayLA()),
  });
  const set = (field, val) => setFormData(p => ({ ...p, [field]: val }));

  // ── Homes: active care homes grouped by LLC (LLC label is screen-only) ────
  const { data: facilities = [] } = useQuery({
    queryKey: ["timesheet", "facilities"],
    queryFn: () => base44.entities.Facility.filter({ status: "active", facility_type: "main" }, null, 500),
  });
  const { data: llcs = [] } = useQuery({
    queryKey: ["timesheet", "llcs"],
    queryFn: () => base44.entities.LLC.list(null, 500),
  });

  const homeGroups = useMemo(() => {
    const llcLabel = {};
    for (const l of llcs) {
      if (l?.llc_id) llcLabel[l.llc_id] = (l.dba_name || "").trim() || (l.name || "").trim() || l.llc_id;
    }
    const byLlc = new Map();
    for (const f of facilities) {
      const label = formatFacilityDisplayName(f.display_name || f.name) || "(unnamed home)";
      const key = f.llc_id || "";
      if (!byLlc.has(key)) byLlc.set(key, []);
      byLlc.get(key).push({ id: f.id, label });
    }
    return Array.from(byLlc.entries())
      .map(([llcId, homes]) => ({
        llcId,
        label: llcLabel[llcId] || llcId || "Unassigned",
        homes: homes.sort((a, b) => a.label.localeCompare(b.label)),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [facilities, llcs]);

  const facility = useMemo(
    () => facilities.find(f => f.id === formData.facility_id) || null,
    [facilities, formData.facility_id],
  );
  const homeName = facility ? formatFacilityDisplayName(facility.display_name || facility.name) : "";

  // ── Caregivers at the home: active staff_role_assignment rows → staff ─────
  const { data: homeStaff = [], isLoading: loadingStaff } = useQuery({
    queryKey: ["timesheet", "home-staff", formData.facility_id],
    enabled: !!formData.facility_id,
    queryFn: async () => {
      const rows = await filterAll(
        "StaffRoleAssignment", { facility_id: formData.facility_id, status: "active" }, null,
      );
      const ids = [...new Set(rows.map(r => r.staff_id).filter(Boolean))];
      if (!ids.length) return [];
      const staff = await base44.entities.Staff.filter({ id: { $in: ids } }, null, ids.length);
      return staff
        .filter(s => s.status === "active")
        .map(s => ({
          id: s.id,
          name: (s.full_name || [s.first_name, s.last_name].filter(Boolean).join(" ")).trim() || "(unnamed)",
          title: s.role ? staffRoleLabel(s.role) : "",
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  });

  const picked = homeStaff.find(s => s.id === formData.staff_pick) || null;
  const caregiverName = formData.staff_pick === TYPED_NAME ? formData.typed_name.trim() : (picked?.name || "");

  const handleHomeChange = (id) =>
    setFormData(p => ({ ...p, facility_id: id, staff_pick: NO_STAFF, typed_name: "", job_title: "" }));

  const handleStaffChange = (v) =>
    setFormData(p => {
      const s = homeStaff.find(x => x.id === v);
      return { ...p, staff_pick: v, job_title: s ? s.title : (v === NO_STAFF ? "" : p.job_title) };
    });

  const generateContent = () => [
    "BI WEEKLY TIME SHEET",
    `Full Name (Print Neatly): ${caregiverName}`,
    `Job Title: ${formData.job_title}    Facility Name: ${homeName}`,
    `1st Week starts: ${sheetDateLabel(formData.start_date, 0)}`,
    `2nd Week starts: ${sheetDateLabel(formData.start_date, 7)}`,
  ].join("\n");

  const { copyMessage, isPreviewOpen, setIsPreviewOpen, handleCopy, handleDownload, handlePrint } =
    useGeneratorActions(generateContent, "Bi-Weekly Time Sheet", "timesheet", null, onBack, () => {});

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-sky-600 to-sky-800" icon={Clock} iconBg="bg-sky-500"
        title="Bi-Weekly Time Sheet" onBack={onBack} onCopy={handleCopy} onDownload={handleDownload}
        onPrint={handlePrint} copyMessage={copyMessage} />

      <style>{`
        @page { size: letter portrait; margin: 0.5in; }
        @media print {
          html, body { background: #fff !important; }
          body * { visibility: hidden !important; }
          #timesheet-root, #timesheet-root * { visibility: visible !important; }
          #timesheet-root {
            position: absolute; left: 0; top: 0;
            width: 100%; max-width: none; min-height: 0;
            margin: 0; padding: 0; border: 0; box-shadow: none;
          }
          .ts-no-print { display: none !important; }
        }
      `}</style>

      <div className="max-w-7xl mx-auto p-6">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-1 space-y-6 ts-no-print">
            <SectionCard number="1" icon={User} iconColor="bg-sky-600" title="Time Sheet Setup">
              <div>
                <Label className="text-xs text-gray-600">Home</Label>
                <Select value={formData.facility_id} onValueChange={handleHomeChange}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Choose home..." /></SelectTrigger>
                  <SelectContent>
                    {homeGroups.map(group => (
                      <SelectGroup key={group.llcId || "none"}>
                        <SelectLabel>{group.label}</SelectLabel>
                        {group.homes.map(h => <SelectItem key={h.id} value={h.id}>{h.label}</SelectItem>)}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="text-xs text-gray-600">Caregiver</Label>
                <Select value={formData.staff_pick} onValueChange={handleStaffChange} disabled={!facility}>
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder={facility ? "None" : "Select a home first"} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_STAFF}>None (leave blank)</SelectItem>
                    {homeStaff.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                    <SelectItem value={TYPED_NAME}>Type a name instead…</SelectItem>
                  </SelectContent>
                </Select>
                {facility && loadingStaff && <p className="text-xs text-gray-500 mt-1">Loading staff…</p>}
                {formData.staff_pick === TYPED_NAME && (
                  <Input className="mt-2" placeholder="Type caregiver name" value={formData.typed_name}
                    onChange={e => set("typed_name", e.target.value)} />
                )}
              </div>

              <div>
                <Label className="text-xs text-gray-600">Job Title</Label>
                <Input className="mt-1" value={formData.job_title} onChange={e => set("job_title", e.target.value)} />
              </div>

              <div>
                <Label className="text-xs text-gray-600">Start date</Label>
                <Input type="date" className="mt-1" value={formData.start_date}
                  onChange={e => set("start_date", e.target.value)} />
                <p className="text-xs text-gray-500 mt-1">Defaults to the most recent Sunday. Clear it to leave the dates blank.</p>
              </div>
            </SectionCard>
          </div>

          <div className="lg:col-span-2 space-y-4">
            <div className="flex items-center justify-between ts-no-print">
              <div>
                <h3 className="font-bold text-gray-800">Time Sheet</h3>
                <p className="text-xs text-gray-500">Every field is optional. Empty fields print as blank lines. US Letter, one page.</p>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => setIsPreviewOpen(true)}>Text Preview</Button>
                <Button size="sm" onClick={() => window.print()}>
                  <Printer className="w-4 h-4 mr-2" />Print / Save as PDF
                </Button>
              </div>
            </div>

            <Card className="border-gray-200 bg-gray-100">
              <CardContent className="p-6">
                <div id="timesheet-root" className="bg-white mx-auto shadow-sm"
                  style={{ width: "100%", maxWidth: "7.5in", padding: "0.3in", color: "#111",
                    fontFamily: "Arial, Helvetica, sans-serif" }}>
                  <div style={{ textAlign: "center", color: BLUE, fontWeight: 700, fontSize: "24px",
                    letterSpacing: "0.5px", marginBottom: "0.18in" }}>
                    BI WEEKLY TIME SHEET
                  </div>

                  <div style={{ fontSize: "12px", fontWeight: 700, marginBottom: "0.1in" }}>
                    Full Name (Print Neatly) : <Blank value={caregiverName} width="4.4in" />
                  </div>
                  <div style={{ fontSize: "12px", fontWeight: 700, marginBottom: "0.16in", display: "flex", gap: "0.2in", alignItems: "flex-end" }}>
                    <span>Job Title: <Blank value={formData.job_title} width="2in" /></span>
                    <span>Facility Name: <Blank value={homeName} width="2.6in" /></span>
                  </div>

                  <WeekTable weekLabel="1st Week" startIso={formData.start_date} weekIndex={0} withSample />
                  <WeekTable weekLabel="2nd Week" startIso={formData.start_date} weekIndex={1} />

                  <div style={{ fontSize: "12px", fontWeight: 700, marginBottom: "0.08in" }}>
                    TOTAL HOURS FOR BOTH WEEKS: <Blank value="" width="1.6in" />
                  </div>
                  <div style={{ fontSize: "12px", fontWeight: 700, marginBottom: "0.2in" }}>
                    Total Live-In Days: <Blank value="" width="1.6in" />
                  </div>
                  <div style={{ fontSize: "12px", fontWeight: 700, marginBottom: "0.2in" }}>
                    Signature: <Blank value="" width="3in" /> &nbsp; Date: <Blank value="" width="1.8in" />
                  </div>

                  <div style={{ textAlign: "center", fontWeight: 700, fontStyle: "italic",
                    textDecoration: "underline", fontSize: "10.5px", lineHeight: 1.4 }}>
                    <div>*Disclosure: If unable to sleep 5 hours of uninterrupted sleep, the following must be submitted:</div>
                    <div>-A written report of the reason why, Incident report, proof and log of who this was reported to.</div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <PreviewDialog open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)}
        title="Time Sheet (text)" content={generateContent()} />
    </div>
  );
}
