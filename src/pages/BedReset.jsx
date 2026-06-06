import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";

const CSV_URL = "https://media.base44.com/files/public/69c4c32065e536b51efb03db/417dcda9d_cleaned_facilities_rooms.csv";

function parseCSV(text) {
  const lines = text.trim().split("\n");
  const headers = lines[0].split(",");
  return lines.slice(1).map(line => {
    const values = [];
    let cur = "", inQuote = false;
    for (const ch of line) {
      if (ch === '"') { inQuote = !inQuote; }
      else if (ch === ',' && !inQuote) { values.push(cur); cur = ""; }
      else { cur += ch; }
    }
    values.push(cur);
    const obj = {};
    headers.forEach((h, i) => { obj[h.trim()] = values[i]?.trim() ?? ""; });
    obj.capacity = parseInt(obj.capacity, 10) || 0;
    return obj;
  });
}

const BED_LABELS = ["A", "B", "C", "D", "E", "F"];

async function fetchAll(entity, pageSize = 100) {
  const results = [];
  let skip = 0;
  while (true) {
    const page = await entity.list(undefined, pageSize, skip);
    results.push(...page);
    if (page.length < pageSize) break;
    skip += pageSize;
    await new Promise(r => setTimeout(r, 200));
  }
  return results;
}

export default function BedReset() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [analysis, setAnalysis] = useState(null);
  const [csvMeta, setCsvMeta] = useState(null);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [log, setLog] = useState([]);

  const addLog = (msg) => setLog(prev => [...prev, msg]);

  async function analyze() {
    setLoading(true);
    setAnalysis(null);
    setCsvMeta(null);
    setLog([]);
    try {
      // Fetch CSV live
      addLog("Fetching CSV from source...");
      const csvText = await fetch(CSV_URL).then(r => r.text());
      const csvData = parseCSV(csvText);
      const csvTotalBeds = csvData.reduce((s, r) => s + r.capacity, 0);
      setCsvMeta({ totalBeds: csvTotalBeds, rowCount: csvData.length });
      addLog(`CSV loaded: ${csvData.length} rows, ${csvTotalBeds} total beds`);

      addLog("Fetching current facilities, rooms, and beds...");
      const [facilities, rooms, beds] = await Promise.all([
        fetchAll(base44.entities.Facility),
        fetchAll(base44.entities.Room),
        fetchAll(base44.entities.Bed),
      ]);
      addLog(`Current state: ${facilities.length} facilities, ${rooms.length} rooms, ${beds.length} beds`);

      // Build facility map by name
      const facilityMap = {};
      for (const f of facilities) {
        const key = f.name.trim().toLowerCase();
        facilityMap[key] = f;
      }

      // Build room map by room_key (facility_id__room_number)
      const roomMap = {};
      for (const r of rooms) {
        const key = `${r.facility_id}__${String(r.room_number).trim()}`;
        roomMap[key] = r;
      }

      // Group beds by room
      const bedsByRoom = {};
      for (const b of beds) {
        if (!bedsByRoom[b.room_id]) bedsByRoom[b.room_id] = [];
        bedsByRoom[b.room_id].push(b);
      }

      const facilitiesToCreate = [];
      const roomsToCreate = [];
      const roomUpdates = [];
      const bedsToDelete = [];
      const bedsToCreate = [];
      const unmatched = [];
      const processedRoomKeys = new Set();

      for (const row of csvData) {
        const facName = row.facility_name.trim();
        const facNameLower = facName.toLowerCase();
        let fac = facilityMap[facNameLower];

        // Create facility if not found
        if (!fac) {
          fac = { id: `temp_${facName}`, name: facName };
          facilityMap[facNameLower] = fac;
          if (!facilitiesToCreate.find(f => f.name === facName)) {
            facilitiesToCreate.push({ name: facName });
            addLog(`  → Will create facility: ${facName}`);
          }
        }

        const roomNum = String(row.room_number).trim();
        const roomKey = `${fac.id}__${roomNum}`;
        
        if (processedRoomKeys.has(roomKey)) {
          continue; // Skip duplicate room_keys
        }
        processedRoomKeys.add(roomKey);

        let room = roomMap[roomKey];

        // Create room if not found
        if (!room) {
          const newRoom = {
            facility_id: fac.id,
            room_number: roomNum,
            room_type: row.room_type,
            capacity: row.capacity,
            status: row.status || "active",
          };
          roomsToCreate.push(newRoom);
          room = newRoom;
          addLog(`  → Will create room: ${facName} room ${roomNum}`);
        } else {
          // Room exists: check if update needed
          const needsUpdate =
            room.capacity !== row.capacity ||
            room.room_type !== row.room_type ||
            room.status !== row.status;

          if (needsUpdate) {
            roomUpdates.push({
              room,
              csvCap: row.capacity,
              csvType: row.room_type,
              csvStatus: row.status,
            });
          }
        }

        // Plan bed operations for this room
        const existingBeds = bedsByRoom[room.id] || [];
        bedsToDelete.push(...existingBeds.map(b => b.id));

        for (let i = 0; i < row.capacity; i++) {
          bedsToCreate.push({
            room_id: room.id,
            bed_label: BED_LABELS[i],
            status: "vacant",
          });
        }
      }

      setAnalysis({
        facilitiesToCreate,
        roomsToCreate,
        roomUpdates,
        bedsToDelete,
        bedsToCreate,
        unmatched,
        totalBeds: beds.length,
        csvTotalBeds,
      });

      addLog(`Plan:`);
      addLog(`  • Create ${facilitiesToCreate.length} facilities`);
      addLog(`  • Create ${roomsToCreate.length} rooms`);
      addLog(`  • Update ${roomUpdates.length} rooms`);
      addLog(`  • Delete ${bedsToDelete.length} beds`);
      addLog(`  • Create ${bedsToCreate.length} beds`);
      addLog("Analysis complete — review and confirm below.");
    } catch (err) {
      addLog(`ERROR: ${err.message}`);
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setLoading(false);
  }

  async function executeReset() {
    if (!analysis) return;
    setRunning(true);
    try {
      const DELAY = 400;
      const BATCH = 5;

      // Step 1: Create facilities
      if (analysis.facilitiesToCreate.length > 0) {
        addLog(`Creating ${analysis.facilitiesToCreate.length} facilities...`);
        const createdFacilities = await Promise.all(
          analysis.facilitiesToCreate.map(f => base44.entities.Facility.create(f))
        );
        addLog(`✓ Created ${createdFacilities.length} facilities`);
      }

      // Step 2: Create rooms
      if (analysis.roomsToCreate.length > 0) {
        addLog(`Creating ${analysis.roomsToCreate.length} rooms...`);
        const CREATE_BATCH = 10;
        for (let i = 0; i < analysis.roomsToCreate.length; i += CREATE_BATCH) {
          const batch = analysis.roomsToCreate.slice(i, i + CREATE_BATCH);
          await base44.entities.Room.bulkCreate(batch);
          if (i > 0) addLog(`  ...created ${i} rooms so far`);
          await new Promise(r => setTimeout(r, DELAY));
        }
        addLog(`✓ Created ${analysis.roomsToCreate.length} rooms`);
      }

      // Step 3: Update existing rooms
      if (analysis.roomUpdates.length > 0) {
        addLog(`Updating ${analysis.roomUpdates.length} rooms...`);
        for (const { room, csvCap, csvType, csvStatus } of analysis.roomUpdates) {
          await base44.entities.Room.update(room.id, {
            capacity: csvCap,
            room_type: csvType,
            status: csvStatus,
          });
        }
        addLog(`✓ Updated ${analysis.roomUpdates.length} rooms`);
      }

      // Step 4: Delete ALL beds (loop until DB is empty)
      let deleteRound = 1;
      while (true) {
        addLog(`Fetching all beds (round ${deleteRound})...`);
        const allCurrentBeds = await fetchAll(base44.entities.Bed);
        if (allCurrentBeds.length === 0) {
          addLog(`✓ Database confirmed empty — no beds remain`);
          break;
        }
        addLog(`Deleting ${allCurrentBeds.length} beds (round ${deleteRound})...`);
        const allBedIds = allCurrentBeds.map(b => b.id);
        for (let i = 0; i < allBedIds.length; i += BATCH) {
          const batch = allBedIds.slice(i, i + BATCH);
          await Promise.all(batch.map(id => base44.entities.Bed.delete(id).catch(() => {})));
          if (i % 30 === 0 && i > 0) addLog(`  ...deleted ${i} beds so far`);
          await new Promise(r => setTimeout(r, DELAY));
        }
        deleteRound++;
        await new Promise(r => setTimeout(r, 600));
      }

      // Step 5: Create beds
      addLog(`Creating ${analysis.bedsToCreate.length} beds from CSV...`);
      const CREATE_BATCH = 10;
      for (let i = 0; i < analysis.bedsToCreate.length; i += CREATE_BATCH) {
        const batch = analysis.bedsToCreate.slice(i, i + CREATE_BATCH);
        await base44.entities.Bed.bulkCreate(batch);
        if (i % 50 === 0 && i > 0) addLog(`  ...created ${i} beds so far`);
        await new Promise(r => setTimeout(r, DELAY));
      }
      addLog(`✓ Created ${analysis.bedsToCreate.length} beds`);
      addLog(`🎉 Reset complete! All infrastructure synchronized.`);
      setDone(true);
      toast({ title: "Import complete!", description: `${analysis.bedsToCreate.length} beds created to match CSV.` });
    } catch (err) {
      addLog(`ERROR: ${err.message}`);
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setRunning(false);
  }

  const csvTotalBeds = analysis?.csvTotalBeds ?? csvMeta?.totalBeds ?? "—";

  return (
    <div className="max-w-3xl mx-auto py-6 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Facility & Bed Import — CSV Source of Truth</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Creates facilities (by name), creates/updates rooms (by facility + room_number), and syncs beds to exact capacity.
          {csvMeta && <> CSV: <strong>{csvMeta.totalBeds} total beds</strong> across {csvMeta.rowCount} rows.</>}
        </p>
      </div>

      <Button onClick={analyze} disabled={loading || running}>
        {loading ? "Analyzing..." : "Run Analysis"}
      </Button>

      {log.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Log</CardTitle></CardHeader>
          <CardContent>
            <div className="font-mono text-xs space-y-0.5 max-h-56 overflow-y-auto">
              {log.map((l, i) => (
                <div key={i} className={
                  l.startsWith("ERROR") ? "text-red-600" :
                  l.startsWith("✓") || l.startsWith("🎉") ? "text-green-700" :
                  l.startsWith("⚠️") ? "text-amber-600" :
                  "text-muted-foreground"
                }>{l}</div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {analysis && !done && (
        <Card>
          <CardHeader className="pb-3"><CardTitle>Import Plan</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <div className="bg-blue-50 rounded-lg p-3 text-center">
                <div className="text-xl font-bold text-blue-700">{analysis.facilitiesToCreate.length}</div>
                <div className="text-xs text-blue-600">Facilities to Create</div>
              </div>
              <div className="bg-blue-50 rounded-lg p-3 text-center">
                <div className="text-xl font-bold text-blue-700">{analysis.roomsToCreate.length}</div>
                <div className="text-xs text-blue-600">Rooms to Create</div>
              </div>
              <div className="bg-amber-50 rounded-lg p-3 text-center">
                <div className="text-xl font-bold text-amber-700">{analysis.roomUpdates.length}</div>
                <div className="text-xs text-amber-600">Rooms to Update</div>
              </div>
              <div className="bg-red-50 rounded-lg p-3 text-center">
                <div className="text-xl font-bold text-red-700">{analysis.bedsToDelete.length}</div>
                <div className="text-xs text-red-600">Beds to Delete</div>
              </div>
              <div className="bg-green-50 rounded-lg p-3 text-center">
                <div className="text-xl font-bold text-green-700">{analysis.bedsToCreate.length}</div>
                <div className="text-xs text-green-600">Beds to Create</div>
              </div>
              <div className="bg-blue-50 rounded-lg p-3 text-center">
                <div className="text-xl font-bold text-blue-700">{csvTotalBeds}</div>
                <div className="text-xs text-blue-600">CSV Target</div>
              </div>
            </div>

            <div className={`text-sm p-3 rounded ${analysis.bedsToCreate.length === analysis.csvTotalBeds ? "bg-green-50 text-green-800" : "bg-amber-50 text-amber-800"}`}>
              {analysis.bedsToCreate.length === analysis.csvTotalBeds
                ? `✓ After import: ${analysis.bedsToCreate.length} beds will match CSV target exactly.`
                : `⚠️ After import: ${analysis.bedsToCreate.length} beds (CSV target is ${analysis.csvTotalBeds}).`}
            </div>

            <Button onClick={executeReset} disabled={running} className="w-full bg-green-600 hover:bg-green-700">
              {running ? "Importing..." : "✓ Execute Import"}
            </Button>
          </CardContent>
        </Card>
      )}

      {done && (
        <Card className="border-green-300 bg-green-50">
          <CardContent className="pt-4 space-y-3">
            <p className="text-green-800 font-medium">✅ Import complete! Facilities, rooms, and beds now match CSV exactly.</p>
            <Button variant="outline" onClick={() => { setDone(false); setAnalysis(null); setCsvMeta(null); setLog([]); analyze(); }}>
              Re-run Analysis to Verify
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}