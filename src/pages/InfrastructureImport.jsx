import React, { useState, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import { Upload, CheckCircle2, XCircle, AlertTriangle, FileText, Loader2 } from "lucide-react";

// Generate bed labels: A, B, C, ... for a given capacity
function getBedLabels(capacity) {
  return Array.from({ length: capacity }, (_, i) => String.fromCharCode(65 + i));
}

// Parse CSV text into array of objects using first row as headers
function parseCSV(text) {
  const lines = text.trim().split("\n").filter(l => l.trim());
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map(h => h.trim().replace(/^"|"$/g, "").toLowerCase().replace(/\s+/g, "_"));
  return lines.slice(1).map(line => {
    // Handle quoted fields with commas inside
    const values = [];
    let cur = "", inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') { inQuotes = !inQuotes; }
      else if (line[i] === "," && !inQuotes) { values.push(cur.trim()); cur = ""; }
      else { cur += line[i]; }
    }
    values.push(cur.trim());
    return Object.fromEntries(headers.map((h, i) => [h, (values[i] || "").replace(/^"|"$/g, "").trim()]));
  });
}

const STEPS = ["idle", "parsing", "importing", "done"];

export default function InfrastructureImport() {
  const fileRef = useRef();
  const [step, setStep] = useState("idle");
  const [rows, setRows] = useState([]);
  const [fileName, setFileName] = useState("");
  const [results, setResults] = useState(null);

  function handleFileChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const parsed = parseCSV(ev.target.result);
      setRows(parsed);
      setStep("preview");
      setResults(null);
    };
    reader.readAsText(file);
  }

  async function runImport() {
    setStep("importing");
    const log = { created_facilities: [], skipped_facilities: [], created_rooms: [], skipped_rooms: [], created_beds: 0, errors: [] };

    // ── Phase 0: Load all existing data upfront ──────────────────────────────
    const [existingFacilities, existingRooms, existingBeds] = await Promise.all([
      base44.entities.Facility.list(),
      base44.entities.Room.list(),
      base44.entities.Bed.list(),
    ]);

    const facilityNameToId = {};
    for (const f of existingFacilities) {
      facilityNameToId[f.name.trim().toLowerCase()] = f.id;
    }

    const roomKey = (facilityId, roomNumber) => `${facilityId}|${roomNumber.trim().toLowerCase()}`;
    const existingRoomMap = {}; // rKey → room
    for (const r of existingRooms) existingRoomMap[roomKey(r.facility_id, r.room_number)] = r;

    const existingBedKeys = new Set(existingBeds.map(b => `${b.room_id}|${(b.bed_label || "").trim().toUpperCase()}`));

    // ── Phase 1: Validate rows & collect new facilities ──────────────────────
    const validRows = [];
    const newFacilityNames = {}; // lower → { name, address }

    for (const row of rows) {
      const facilityName = (row.facility_name || "").trim();
      const roomNumber   = (row.room_number   || "").trim();

      if (!facilityName || !roomNumber) {
        log.errors.push(`Skipped — missing facility_name or room_number: ${JSON.stringify(row)}`);
        continue;
      }

      const capacity = parseInt(row.capacity) || 1;
      if (capacity < 1) {
        log.errors.push(`Skipped — invalid capacity for room ${roomNumber}: ${row.capacity}`);
        continue;
      }

      validRows.push({ ...row, facilityName, roomNumber, capacity });

      const fKey = facilityName.toLowerCase();
      if (!facilityNameToId[fKey] && !newFacilityNames[fKey]) {
        newFacilityNames[fKey] = { name: facilityName, address: row.address || "" };
      }
    }

    // ── Phase 2: Bulk create new facilities ──────────────────────────────────
    const facilityPayloads = Object.values(newFacilityNames).map(f => ({
      name: f.name,
      ...(f.address ? { address: f.address } : {}),
    }));

    if (facilityPayloads.length > 0) {
      const created = await base44.entities.Facility.bulkCreate(facilityPayloads);
      for (const f of created) {
        facilityNameToId[f.name.trim().toLowerCase()] = f.id;
        log.created_facilities.push(f.name);
      }
    }

    // Track existing facility skips
    for (const row of validRows) {
      const fKey = row.facilityName.toLowerCase();
      if (!log.created_facilities.includes(row.facilityName) && !log.skipped_facilities.includes(row.facilityName)) {
        log.skipped_facilities.push(row.facilityName);
      }
    }

    // ── Phase 3: Collect new rooms ───────────────────────────────────────────
    const newRoomPayloads = []; // { payload, facilityName, roomNumber, capacity, row }

    for (const row of validRows) {
      const facilityId = facilityNameToId[row.facilityName.toLowerCase()];
      if (!facilityId) {
        log.errors.push(`Could not resolve facility for: ${row.facilityName}`);
        continue;
      }

      const rKey = roomKey(facilityId, row.roomNumber);
      if (existingRoomMap[rKey]) {
        log.skipped_rooms.push(`${row.facilityName} / ${row.roomNumber} (already exists)`);
      } else {
        newRoomPayloads.push({
          payload: {
            facility_id: facilityId,
            room_number: row.roomNumber,
            capacity: row.capacity,
            ...(row.room_type ? { room_type: row.room_type } : {}),
            status: row.status === "inactive" ? "inactive" : "active",
          },
          facilityName: row.facilityName,
          roomNumber: row.roomNumber,
          capacity: row.capacity,
          facilityId,
        });
      }
    }

    // ── Phase 4: Bulk create rooms ───────────────────────────────────────────
    let createdRooms = [];
    if (newRoomPayloads.length > 0) {
      createdRooms = await base44.entities.Room.bulkCreate(newRoomPayloads.map(r => r.payload));
      for (let i = 0; i < createdRooms.length; i++) {
        const meta = newRoomPayloads[i];
        log.created_rooms.push(`${meta.facilityName} / ${meta.roomNumber}`);
        // Add to map so bed phase can look them up
        existingRoomMap[roomKey(meta.facilityId, meta.roomNumber)] = createdRooms[i];
      }
    }

    // ── Phase 5: Collect new beds ────────────────────────────────────────────
    const newBedPayloads = [];

    for (const row of validRows) {
      const facilityId = facilityNameToId[row.facilityName.toLowerCase()];
      if (!facilityId) continue;
      const room = existingRoomMap[roomKey(facilityId, row.roomNumber)];
      if (!room) continue;

      for (const label of getBedLabels(row.capacity)) {
        const bKey = `${room.id}|${label}`;
        if (!existingBedKeys.has(bKey)) {
          newBedPayloads.push({ room_id: room.id, bed_label: label, status: "vacant" });
          existingBedKeys.add(bKey);
        }
      }
    }

    // ── Phase 6: Bulk create beds ────────────────────────────────────────────
    if (newBedPayloads.length > 0) {
      await base44.entities.Bed.bulkCreate(newBedPayloads);
      log.created_beds = newBedPayloads.length;
    }

    setResults(log);
    setStep("done");
  }

  function reset() {
    setStep("idle");
    setRows([]);
    setFileName("");
    setResults(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  return (
    <div>
      <PageHeader
        title="Infrastructure Import"
        description="Import Facilities, Rooms, and Beds from a CSV file"
      />

      {/* Step 1 — Upload */}
      {(step === "idle" || step === "preview") && (
        <Card className="mb-5">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Step 1 — Select CSV File</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground mb-4">
              Required columns: <code className="bg-muted px-1 rounded text-xs">facility_name</code>, <code className="bg-muted px-1 rounded text-xs">room_number</code>, <code className="bg-muted px-1 rounded text-xs">capacity</code>
              <br />
              Optional: <code className="bg-muted px-1 rounded text-xs">address</code>, <code className="bg-muted px-1 rounded text-xs">room_type</code>, <code className="bg-muted px-1 rounded text-xs">status</code>
            </p>
            <div
              className="border-2 border-dashed border-border rounded-xl p-10 text-center cursor-pointer hover:border-primary/50 hover:bg-muted/30 transition-colors"
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
              {fileName ? (
                <p className="text-sm font-medium text-foreground">{fileName}</p>
              ) : (
                <p className="text-sm text-muted-foreground">Click to upload CSV</p>
              )}
              <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={handleFileChange} />
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 2 — Preview */}
      {step === "preview" && rows.length > 0 && (
        <Card className="mb-5">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Step 2 — Preview ({rows.length} rows)</CardTitle>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={reset}>Reset</Button>
                <Button size="sm" onClick={runImport}>
                  <Upload className="w-3.5 h-3.5 mr-1.5" />Run Import
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    {Object.keys(rows[0]).map(h => (
                      <th key={h} className="text-left px-3 py-2 font-medium text-muted-foreground text-xs uppercase tracking-wide">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 20).map((row, i) => (
                    <tr key={i} className="border-t border-border hover:bg-muted/30">
                      {Object.values(row).map((val, j) => (
                        <td key={j} className="px-3 py-2 text-xs text-foreground">{val}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length > 20 && (
                <p className="text-xs text-muted-foreground px-3 py-2 border-t">
                  Showing 20 of {rows.length} rows — all rows will be imported.
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Importing spinner */}
      {step === "importing" && (
        <Card className="mb-5">
          <CardContent className="py-16 flex flex-col items-center gap-4">
            <Loader2 className="w-8 h-8 text-primary animate-spin" />
            <p className="text-sm font-medium text-foreground">Importing infrastructure…</p>
            <p className="text-xs text-muted-foreground">Please wait, do not close this page.</p>
          </CardContent>
        </Card>
      )}

      {/* Results */}
      {step === "done" && results && (
        <Card className="mb-5">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-green-500" />
                Import Complete
              </CardTitle>
              <Button variant="outline" size="sm" onClick={reset}>Import Another</Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            {/* Summary stats */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <SummaryBox label="Facilities Created" value={results.created_facilities.length} color="text-green-600" />
              <SummaryBox label="Facilities Existing" value={results.skipped_facilities.length} color="text-muted-foreground" />
              <SummaryBox label="Rooms Created" value={results.created_rooms.length} color="text-green-600" />
              <SummaryBox label="Beds Created" value={results.created_beds} color="text-green-600" />
            </div>

            {results.created_facilities.length > 0 && (
              <LogSection icon={<CheckCircle2 className="w-4 h-4 text-green-500" />} title="New Facilities" items={results.created_facilities} />
            )}
            {results.skipped_facilities.length > 0 && (
              <LogSection icon={<AlertTriangle className="w-4 h-4 text-amber-500" />} title="Existing Facilities (skipped)" items={results.skipped_facilities} />
            )}
            {results.created_rooms.length > 0 && (
              <LogSection icon={<CheckCircle2 className="w-4 h-4 text-green-500" />} title="Rooms Created" items={results.created_rooms} />
            )}
            {results.skipped_rooms.length > 0 && (
              <LogSection icon={<AlertTriangle className="w-4 h-4 text-amber-500" />} title="Rooms Skipped (duplicates)" items={results.skipped_rooms} />
            )}
            {results.errors.length > 0 && (
              <LogSection icon={<XCircle className="w-4 h-4 text-red-500" />} title="Errors / Skipped Rows" items={results.errors} error />
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function SummaryBox({ label, value, color }) {
  return (
    <div className="border rounded-lg p-4 text-center">
      <p className={`text-2xl font-bold ${color}`}>{value}</p>
      <p className="text-xs text-muted-foreground mt-1">{label}</p>
    </div>
  );
}

function LogSection({ icon, title, items, error }) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-2">
        {icon}
        <p className="text-sm font-semibold">{title}</p>
        <Badge variant="outline" className="text-xs">{items.length}</Badge>
      </div>
      <div className={`rounded-lg border p-3 max-h-40 overflow-y-auto space-y-1 ${error ? "bg-red-50 border-red-200" : "bg-muted/30"}`}>
        {items.map((item, i) => (
          <p key={i} className={`text-xs font-mono ${error ? "text-red-700" : "text-foreground"}`}>{item}</p>
        ))}
      </div>
    </div>
  );
}