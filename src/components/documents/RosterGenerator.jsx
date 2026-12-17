// LIC 9020A - Register of Facility Residents. Pick a home and the register fills from the CRM's current residents
// (Assignment -> Bed -> Room, never the denormalized resident copy). Every cell stays editable, and you can add or
// remove a row, then print. Reprint after any move-in or move-out.
import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { ClipboardList, Printer, Plus, X } from "lucide-react";
import { GeneratorHeader, SectionCard } from "./GeneratorShell";
import { filterAll } from "@/lib/paginatedFetch";
import { todayLA } from "@/lib/dateLA";
import { isInactiveResident } from "@/lib/residentStatus";
import { formatFacilityDisplayName } from "@/lib/facilityNames";
import { AMBULATORY_OPTIONS, AMBULATORY_LABEL, buildRosterRows, chunkRows } from "@/lib/rosterForm";

const FONT = "Arial, Helvetica, sans-serif";

export default function RosterGenerator({ onBack }) {
  const [facilityId, setFacilityId] = useState("");
  const [updated, setUpdated] = useState(todayLA());
  const [rows, setRows] = useState([]);
  const { data: facilities = [] } = useQuery({
    queryKey: ["roster", "facilities"],
    queryFn: () => base44.entities.Facility.list("name", 500),
  });
  const homes = useMemo(
    () => facilities.filter((f) => f.facility_type === "main" && f.status !== "inactive").sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true })),
    [facilities],
  );
  const facility = homes.find((f) => f.id === facilityId) || null;

  const { data: built, isLoading } = useQuery({
    queryKey: ["roster", "residents", facilityId],
    enabled: !!facilityId,
    queryFn: async () => {
      const rooms = await base44.entities.Room.filter({ facility_id: facilityId }, null, 500);
      const roomById = new Map(rooms.map((r) => [r.id, r.room_number]));
      if (!roomById.size) return [];
      const beds = await filterAll("Bed", { room_id: { $in: [...roomById.keys()] } }, null);
      const roomByBed = new Map(beds.map((b) => [b.id, roomById.get(b.room_id)]));
      if (!roomByBed.size) return [];
      const assignments = await filterAll("Assignment", { bed_id: { $in: [...roomByBed.keys()] }, status: "active" }, null);
      const placements = new Map(assignments.map((a) => [a.resident_id, roomByBed.get(a.bed_id)]));
      const ids = [...placements.keys()].filter(Boolean);
      if (!ids.length) return [];
      const residents = await base44.entities.Resident.filter({ id: { $in: ids } }, null, ids.length);
      return buildRosterRows(residents.filter((r) => !isInactiveResident(r.status)), placements);
    },
  });
  useEffect(() => { if (built) setRows(built); }, [built]);

  const setCell = (i, key, v) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
  const pages = chunkRows(rows);
  const licensee = facility?.licensee_name || "";
  const homeName = facility ? formatFacilityDisplayName(facility.display_name || facility.name) : "";
  const th = { border: "1px solid #000", padding: "4px 6px", fontSize: 11, textAlign: "left", background: "#f3f3f3" };
  const td = { border: "1px solid #000", padding: "4px 6px", fontSize: 11, height: 26 };

  return (
    <div className="min-h-screen bg-gray-50">
      <GeneratorHeader gradient="from-slate-700 to-slate-900" icon={ClipboardList} iconBg="bg-slate-500" title="LIC 9020A - Register of Facility Residents"
        onBack={onBack} onCopy={() => {}} onDownload={() => {}} onPrint={() => window.print()} onSave={() => {}} copyMessage="" />
      <style>{`
        @page { size: letter landscape; margin: 0.5in; }
        @media print {
          html, body { background: #fff !important; }
          body * { visibility: hidden !important; }
          #roster-root, #roster-root * { visibility: visible !important; }
          #roster-root { position: absolute; left: 0; top: 0; width: 100%; }
          .roster-no-print { display: none !important; }
          .roster-page { page-break-after: always; }
          .roster-page:last-child { page-break-after: auto; }
        }
      `}</style>
      <div className="max-w-7xl mx-auto p-6 space-y-6">
        <div className="roster-no-print space-y-6">
          <SectionCard number="1" icon={ClipboardList} iconColor="bg-slate-600" title="Home">
            <Label>Care home</Label>
            <select className="border rounded px-2 py-2 text-sm w-full bg-white" value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
              <option value="">Pick a home</option>
              {homes.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </select>
            <Label className="mt-3 block">Date of update</Label>
            <Input type="date" value={updated} onChange={(e) => setUpdated(e.target.value)} className="w-48" />
            <p className="text-xs text-gray-500 mt-2">Residents, rooms, physician and representative fill in from the CRM. Language and ambulatory status fill from each resident's Language & Mobility card (PCP & Transportation tab); change any cell, then Print. Reprint whenever someone moves in or out.</p>
          </SectionCard>
        </div>
        {facility && (
          <div id="roster-root">
            {isLoading && <p className="text-sm text-gray-500">Loading residents...</p>}
            {pages.map((page, p) => (
              <div key={p} className="roster-page bg-white p-4" style={{ fontFamily: FONT }}>
                <div style={{ textAlign: "center", fontWeight: 700, fontSize: 14 }}>REGISTER OF FACILITY RESIDENTS (LIC 9020A)</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 24, fontSize: 12, margin: "10px 0" }}>
                  <span>Facility name: <b>{homeName}</b></span>
                  <span>Facility number: <b>{facility.care_home_license_number || ""}</b></span>
                  <span>Licensee: <b>{licensee}</b></span>
                  <span>Date of update: <b>{updated}</b></span>
                  <span>Page {p + 1} of {pages.length}</span>
                </div>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr>
                      <th style={th}>Resident name</th><th style={th}>Language read</th><th style={th}>Room</th>
                      <th style={th}>Physician</th><th style={th}>Representative</th><th style={th}>Ambulatory status</th>
                      <th className="roster-no-print" style={{ ...th, width: 28 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {page.map((r) => {
                      const i = rows.indexOf(r);
                      const cell = (key) => (
                        <td style={td}>
                          <input className="roster-input" style={{ width: "100%", border: "none", font: "inherit", background: "transparent" }} value={r[key]} onChange={(e) => setCell(i, key, e.target.value)} />
                        </td>
                      );
                      return (
                        <tr key={r.id || i}>
                          {cell("name")}{cell("language")}{cell("room")}{cell("physician")}{cell("representative")}
                          <td style={td}>
                            <select style={{ width: "100%", border: "none", font: "inherit", background: "transparent" }} value={r.ambulatory} onChange={(e) => setCell(i, "ambulatory", e.target.value)}>
                              {AMBULATORY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{AMBULATORY_LABEL[o.value]}</option>)}
                            </select>
                          </td>
                          <td className="roster-no-print" style={td}><button type="button" aria-label="Remove row" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}><X className="w-3 h-3" /></button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ))}
            <div className="roster-no-print mt-3 flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setRows((rs) => [...rs, { id: `new-${rs.length}-${Date.now()}`, name: "", room: "", language: "", physician: "", representative: "", ambulatory: "" }])}><Plus className="w-4 h-4 mr-1" />Add a row</Button>
              <Button size="sm" onClick={() => window.print()}><Printer className="w-4 h-4 mr-1" />Print</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
