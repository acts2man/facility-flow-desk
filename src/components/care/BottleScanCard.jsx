import React, { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Check } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { bottleScanEnabled, readBottle } from "@/lib/bottleScanApi";
import { bottleCheck, buildScanPatch, matchCandidates, proposedSupply, rxConflict, scanFailureText } from "@/lib/bottleScan";
import { describeDifferences } from "@/lib/medMatch";

// "Scan a bottle" on a resident's MAR tab. The AI copies the label; a PERSON picks the medication, ticks each value to keep and
// presses Save. Only the supply boxes (Rx number, refills, pharmacy, quantity, filled, expires, days of supply, bottle start) are
// ever written; the order itself is compared and flagged, never changed. The photo and the label text are not stored.
export default function BottleScanCard({ residentId, medications, canEdit }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const fileRef = useRef(null);
  const { data: enabled = false } = useQuery({ queryKey: ["bottle-scan-enabled"], queryFn: bottleScanEnabled, enabled: !!canEdit, staleTime: 300000 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [read, setRead] = useState(null);
  const [medId, setMedId] = useState("");
  const [ticked, setTicked] = useState({});
  const [bottleStart, setBottleStart] = useState("");

  const active = (medications || []).filter((m) => m.status === "active" && m.is_supply !== true);
  const med = active.find((m) => m.id === medId) || null;
  const offers = read ? proposedSupply(read, med) : [];
  const check = read && med ? bottleCheck(read, med) : null;
  const patch = buildScanPatch(offers, ticked, bottleStart);

  const reset = () => { setRead(null); setMedId(""); setTicked({}); setBottleStart(""); setError(null); };

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    reset();
    setBusy(true);
    const res = await readBottle(residentId, file);
    setBusy(false);
    if (!res.ok) { setError(scanFailureText(res.reason)); return; }
    setRead(res.read);
    const cands = matchCandidates(res.read, active);
    if (cands.length === 1) setMedId(cands[0].id);
  };

  const save = useMutation({
    mutationFn: () => base44.entities.Medication.update(med.id, patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["medications", residentId] });
      toast({ title: "Saved to the MAR line" });
      reset();
    },
    onError: (err) => toast({ title: "Not saved", description: err.message, variant: "destructive" }),
  });

  if (!canEdit || !enabled) return null;
  return (
    <div className="rounded-md border p-3 space-y-2 text-sm">
      <div className="flex items-center gap-2">
        <Camera className="w-4 h-4 text-muted-foreground" />
        <span className="font-medium">Scan a bottle</span>
        <span className="text-xs text-muted-foreground">A photo of the pharmacy label. Nothing is saved until you confirm it.</span>
        <Button size="sm" variant="outline" className="ml-auto" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? "Reading…" : "Take photo"}
        </Button>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onFile} />
      </div>
      {error && <div className="text-xs text-red-700" role="alert">{error}</div>}
      {read && (
        <div className="space-y-2">
          <div className="text-xs text-muted-foreground">
            Read from the label: <b>{read.drugName || "drug not readable"}</b> {read.strength || ""}{read.directions ? ` — ${read.directions}` : ""}
            {(!read.legible || read.confidence !== "high") && <span className="text-amber-700"> (some of it was hard to read: check each value against the bottle)</span>}
          </div>
          <label className="block text-xs">Which medication is this bottle?
            <select className="mt-1 w-full border rounded px-2 py-1 text-sm" value={medId} onChange={(e) => { setMedId(e.target.value); setTicked({}); }}>
              <option value="">Choose…</option>
              {active.map((m) => <option key={m.id} value={m.id}>{m.medication_name} {m.dosage || ""}</option>)}
            </select>
          </label>
          {medId === "" && matchCandidates(read, active).length === 0 && (
            <div className="text-xs text-amber-800">No active medication on this MAR matches the label. Pick one yourself, or add the medication first.</div>
          )}
          {check && !check.same && (check.differences.length > 0 || check.cannotTell.length > 0) && (
            <div className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
              Needs a person: {check.differences.length > 0 ? describeDifferences(check) : `could not compare ${check.cannotTell.join(", ")}`}. This scan will not change the order; fix the MAR or call the pharmacy.
            </div>
          )}
          {med && rxConflict(read, med) && (
            <div className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
              The Rx number on the label differs from the one on the MAR line. Tick it only if the bottle is a new prescription.
            </div>
          )}
          {med && (
            <>
              <div className="space-y-1">
                {offers.map((o) => (
                  <label key={o.key} className="flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={!!ticked[o.key]} onChange={(e) => setTicked({ ...ticked, [o.key]: e.target.checked })} />
                    <span className="w-28 text-muted-foreground">{o.label}</span>
                    <b>{String(o.value)}</b>
                    {o.current !== null && String(o.current) !== String(o.value) && <span className="text-muted-foreground">(MAR has {String(o.current)})</span>}
                  </label>
                ))}
                {offers.length === 0 && <div className="text-xs text-muted-foreground">No supply details could be read from this label.</div>}
              </div>
              <label className="flex items-center gap-2 text-xs">
                <span className="w-28 text-muted-foreground">Bottle started</span>
                <Input type="date" className="h-8 w-40" value={bottleStart} onChange={(e) => setBottleStart(e.target.value)} />
                <span className="text-muted-foreground">Leave blank until the first dose from this bottle.</span>
              </label>
              <div className="flex gap-2">
                <Button size="sm" disabled={Object.keys(patch).length === 0 || save.isPending} onClick={() => save.mutate()}>
                  <Check className="w-3.5 h-3.5 mr-1" />{save.isPending ? "Saving…" : "Save ticked values"}
                </Button>
                <Button size="sm" variant="ghost" onClick={reset}>Discard</Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
