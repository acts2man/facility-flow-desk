import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";

const BED_LABELS = ["A", "B", "C", "D", "E", "F", "G", "H"];

async function fetchAll(entity, pageSize = 50) {
  const results = [];
  let skip = 0;
  while (true) {
    const page = await entity.list(undefined, pageSize, skip);
    results.push(...page);
    if (page.length < pageSize) break;
    skip += pageSize;
  }
  return results;
}

export default function BedCleanup() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [analysis, setAnalysis] = useState(null);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [log, setLog] = useState([]);

  const addLog = (msg) => setLog(prev => [...prev, msg]);

  async function analyze() {
    setLoading(true);
    setAnalysis(null);
    setLog([]);
    try {
      addLog("Fetching all beds, rooms, and assignments...");
      const [beds, rooms, assignments] = await Promise.all([
        fetchAll(base44.entities.Bed),
        fetchAll(base44.entities.Room),
        fetchAll(base44.entities.Assignment),
      ]);
      addLog(`Loaded ${beds.length} beds, ${rooms.length} rooms, ${assignments.length} assignments`);

      // Build active assignment bed set
      const activeBedIds = new Set(
        assignments.filter(a => a.status === "active").map(a => a.bed_id)
      );

      // Group beds by room_id + bed_label
      const groups = {};
      for (const bed of beds) {
        const key = `${bed.room_id}__${bed.bed_label}`;
        if (!groups[key]) groups[key] = [];
        groups[key].push(bed);
      }

      // Find duplicates
      const toDelete = [];
      let dupCount = 0;
      for (const [key, group] of Object.entries(groups)) {
        if (group.length > 1) {
          dupCount++;
          // Sort by created_date ascending — keep earliest
          group.sort((a, b) => new Date(a.created_date) - new Date(b.created_date));
          const extras = group.slice(1);
          for (const bed of extras) {
            if (!activeBedIds.has(bed.id)) {
              toDelete.push({ reason: "duplicate", bed });
            } else {
              addLog(`⚠️ Skipping duplicate bed ${bed.id} (${bed.bed_label}) — has active assignment`);
            }
          }
        }
      }

      // Build room map
      const roomMap = Object.fromEntries(rooms.map(r => [r.id, r]));

      // After dedup simulation: compute beds-per-room
      const deletedIds = new Set(toDelete.map(d => d.bed.id));
      const survivingBeds = beds.filter(b => !deletedIds.has(b.id));

      // Group surviving beds by room
      const bedsByRoom = {};
      for (const bed of survivingBeds) {
        if (!bedsByRoom[bed.room_id]) bedsByRoom[bed.room_id] = [];
        bedsByRoom[bed.room_id].push(bed);
      }

      // Capacity validation
      const toCreate = [];
      const toDeleteExtra = [];

      for (const room of rooms) {
        const cap = Math.round(room.capacity || 1);
        const existing = bedsByRoom[room.id] || [];
        const existingLabels = new Set(existing.map(b => b.bed_label));

        if (existing.length > cap) {
          // Remove extras — pick beds with no active assignment, not in keep set
          const sortedByDate = [...existing].sort((a, b) => new Date(a.created_date) - new Date(b.created_date));
          const keep = sortedByDate.slice(0, cap);
          const keepIds = new Set(keep.map(b => b.id));
          for (const bed of existing) {
            if (!keepIds.has(bed.id) && !activeBedIds.has(bed.id)) {
              toDeleteExtra.push({ reason: "over_capacity", bed, room });
            }
          }
        } else if (existing.length < cap) {
          // Create missing beds
          for (let i = 0; i < cap; i++) {
            const label = BED_LABELS[i];
            if (!existingLabels.has(label)) {
              toCreate.push({ room_id: room.id, bed_label: label, status: "vacant", _roomNum: room.room_number });
            }
          }
        }
      }

      // Summary
      const totalCapacity = rooms.reduce((sum, r) => sum + Math.round(r.capacity || 1), 0);

      setAnalysis({
        totalBeds: beds.length,
        totalRooms: rooms.length,
        totalCapacity,
        dupGroups: dupCount,
        toDelete,
        toDeleteExtra,
        toCreate,
        activeBedIds,
        survivingCount: survivingBeds.length - toDeleteExtra.length + toCreate.length,
      });
      addLog("Analysis complete.");
    } catch (err) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
      addLog(`ERROR: ${err.message}`);
    }
    setLoading(false);
  }

  async function executeCleanup() {
    if (!analysis) return;
    setRunning(true);
    setDone(false);
    try {
      // Step 1: Delete duplicates
      addLog(`Deleting ${analysis.toDelete.length} duplicate beds...`);
      for (const { bed } of analysis.toDelete) {
        await base44.entities.Bed.delete(bed.id);
      }
      addLog(`✓ Deleted ${analysis.toDelete.length} duplicates`);

      // Step 2: Delete over-capacity extras
      addLog(`Deleting ${analysis.toDeleteExtra.length} over-capacity beds...`);
      for (const { bed } of analysis.toDeleteExtra) {
        await base44.entities.Bed.delete(bed.id);
      }
      addLog(`✓ Deleted ${analysis.toDeleteExtra.length} over-capacity beds`);

      // Step 3: Create missing beds in batches
      addLog(`Creating ${analysis.toCreate.length} missing beds...`);
      const batchSize = 20;
      for (let i = 0; i < analysis.toCreate.length; i += batchSize) {
        const batch = analysis.toCreate.slice(i, i + batchSize).map(({ _roomNum, ...b }) => b);
        await base44.entities.Bed.bulkCreate(batch);
        addLog(`  Created batch ${Math.floor(i / batchSize) + 1} (${batch.length} beds)`);
      }
      addLog(`✓ Created ${analysis.toCreate.length} missing beds`);

      addLog("🎉 Cleanup complete!");
      setDone(true);
      toast({ title: "Cleanup complete!", description: `Deleted ${analysis.toDelete.length + analysis.toDeleteExtra.length} beds, created ${analysis.toCreate.length} beds.` });
    } catch (err) {
      toast({ title: "Error during cleanup", description: err.message, variant: "destructive" });
      addLog(`ERROR: ${err.message}`);
    }
    setRunning(false);
  }

  return (
    <div className="max-w-3xl mx-auto py-6 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Bed Cleanup Utility</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Removes duplicate beds from import, then ensures every room has exactly the right number of beds per capacity.
        </p>
      </div>

      <Button onClick={analyze} disabled={loading || running}>
        {loading ? "Analyzing..." : "Run Analysis"}
      </Button>

      {/* Log output */}
      {log.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Log</CardTitle></CardHeader>
          <CardContent>
            <div className="font-mono text-xs space-y-0.5 max-h-48 overflow-y-auto">
              {log.map((l, i) => <div key={i} className={l.startsWith("ERROR") ? "text-red-600" : l.startsWith("✓") || l.startsWith("🎉") ? "text-green-700" : l.startsWith("⚠️") ? "text-amber-600" : "text-muted-foreground"}>{l}</div>)}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Analysis results */}
      {analysis && !done && (
        <Card>
          <CardHeader className="pb-3"><CardTitle>Analysis Results</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-3 gap-4">
              <div className="bg-muted rounded-lg p-3 text-center">
                <div className="text-2xl font-bold">{analysis.totalBeds}</div>
                <div className="text-xs text-muted-foreground">Current Beds</div>
              </div>
              <div className="bg-muted rounded-lg p-3 text-center">
                <div className="text-2xl font-bold">{analysis.totalCapacity}</div>
                <div className="text-xs text-muted-foreground">Total Capacity</div>
              </div>
              <div className="bg-green-50 rounded-lg p-3 text-center">
                <div className="text-2xl font-bold text-green-700">{analysis.survivingCount}</div>
                <div className="text-xs text-green-600">Beds After Cleanup</div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span>Duplicate beds to delete</span>
                <Badge variant={analysis.toDelete.length > 0 ? "destructive" : "secondary"}>{analysis.toDelete.length}</Badge>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span>Over-capacity beds to delete</span>
                <Badge variant={analysis.toDeleteExtra.length > 0 ? "destructive" : "secondary"}>{analysis.toDeleteExtra.length}</Badge>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span>Missing beds to create</span>
                <Badge variant={analysis.toCreate.length > 0 ? "default" : "secondary"}>{analysis.toCreate.length}</Badge>
              </div>
              <div className="flex items-center justify-between text-sm font-medium border-t pt-2">
                <span>Active assignments protected</span>
                <Badge variant="outline">{analysis.activeBedIds.size}</Badge>
              </div>
            </div>

            {analysis.toDelete.length === 0 && analysis.toDeleteExtra.length === 0 && analysis.toCreate.length === 0 ? (
              <p className="text-sm text-green-700 bg-green-50 rounded p-3">✓ No issues found — beds are already clean!</p>
            ) : (
              <Button onClick={executeCleanup} disabled={running} className="w-full">
                {running ? "Running cleanup..." : `Execute Cleanup (delete ${analysis.toDelete.length + analysis.toDeleteExtra.length}, create ${analysis.toCreate.length})`}
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {done && (
        <Card className="border-green-300 bg-green-50">
          <CardContent className="pt-4">
            <p className="text-green-800 font-medium">✅ Cleanup complete! Run analysis again to verify the final counts.</p>
            <Button variant="outline" className="mt-3" onClick={() => { setDone(false); setAnalysis(null); setLog([]); analyze(); }}>
              Re-run Analysis to Verify
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}