import React, { useMemo, useState } from "react";
import { Printer } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { todayLA } from "@/lib/dateLA";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { currentHomeStart, resolveAssignmentHomes } from "@/lib/homeSince";
import { MONTH_NAMES, cleanFacilityName, printWarnings, printableMeds } from "@/lib/marPrintRules";

// "Print" button on a resident's MAR tab: the seven-day MAR sheets for a month, and the centrally stored record (LIC 622).
// Everything is read when the button is pressed (not on page load). Nothing is saved; no company name is printed.
// The PDF code is loaded on demand so the MAR tab does not carry jsPDF until somebody prints.

function defaultMonth() {
  const t = todayLA(); // 'YYYY-MM-DD' in Pacific time
  let y = Number(t.slice(0, 4)); let m = Number(t.slice(5, 7)); const d = Number(t.slice(8, 10));
  if (d >= 15) { m += 1; if (m > 12) { m = 1; y += 1; } } // sheets are printed in the last weeks for the next month
  return { year: y, month: m };
}

async function loadContext(residentId) {
  const [resident, assignments] = await Promise.all([
    base44.entities.Resident.get(residentId),
    base44.entities.Assignment.filter({ resident_id: residentId }),
  ]);
  const bedIds = [...new Set((assignments || []).map((a) => a.bed_id).filter(Boolean))];
  const beds = (await Promise.all(bedIds.map((id) => base44.entities.Bed.get(id).catch(() => null)))).filter(Boolean);
  const roomIds = [...new Set(beds.map((b) => b.room_id).filter(Boolean))];
  const rooms = (await Promise.all(roomIds.map((id) => base44.entities.Room.get(id).catch(() => null)))).filter(Boolean);
  const bedMap = Object.fromEntries(beds.map((b) => [b.id, b]));
  const roomMap = Object.fromEntries(rooms.map((r) => [r.id, r]));
  const withHomes = resolveAssignmentHomes(assignments || [], bedMap, roomMap);
  const admission = currentHomeStart(withHomes);
  const active = withHomes.find((a) => a.id === admission.active_assignment_id);
  const facility = active && active.facility_id ? await base44.entities.Facility.get(active.facility_id).catch(() => null) : null;
  const pharmacy = resident && resident.pharmacy_id ? await base44.entities.Pharmacy.get(resident.pharmacy_id).catch(() => null) : null;
  return { resident, admission, facility, pharmacy };
}

function residentLabel(r) {
  const first = String(r?.first_name || "").trim();
  const last = String(r?.last_name || "").trim();
  return { natural: `${first} ${last}`.trim(), lastFirst: [last, first].filter(Boolean).join(", ") };
}

export default function MarPrintMenu({ residentId, medications }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [{ year, month }, setYm] = useState(defaultMonth);
  const [fromIso, setFromIso] = useState("");
  const [warnings, setWarnings] = useState([]);
  const count = useMemo(() => printableMeds(medications || []).length, [medications]);

  const run = async (kind) => {
    setBusy(true);
    try {
      const ctx = await loadContext(residentId);
      const pdf = await import("@/lib/marPdf");
      const name = residentLabel(ctx.resident);
      const meds = medications || [];
      setWarnings(printWarnings({ meds, admission: kind === "lic622" ? ctx.admission : null }));
      const doc = kind === "lic622"
        ? pdf.buildLic622Pdf({
            facilityName: cleanFacilityName(ctx.facility?.name),
            facilityNumber: ctx.facility?.care_home_license_number || "",
            administrator: ctx.facility?.administrator_name || "",
            residentName: name.lastFirst,
            admissionDate: ctx.admission?.date ? `${ctx.admission.date.slice(5, 7)}/${ctx.admission.date.slice(8, 10)}/${ctx.admission.date.slice(0, 4)}` : "",
            physician: ctx.resident?.current_pcp_name || "",
            meds,
            residentPharmacy: ctx.pharmacy?.name || ctx.resident?.pharmacy_other_name || "",
          })
        : pdf.buildMarPdf({ residentName: name.natural, allergies: ctx.resident?.allergies || "", month, year, meds, fromIso });
      window.open(doc.output("bloburl"), "_blank", "noopener");
    } catch (err) {
      toast({ title: "Could not make the printout", description: err.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={count === 0}>
        <Printer className="w-3.5 h-3.5 mr-1.5" />Print
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Print medication forms</DialogTitle></DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">Prints the {count} active medication{count === 1 ? "" : "s"} on this resident's list. Nothing is saved.</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Month</Label>
                <select className="w-full rounded-md border border-input bg-transparent px-2 h-9 text-sm" value={month} onChange={(e) => setYm({ year, month: Number(e.target.value) })}>
                  {MONTH_NAMES.map((n, i) => <option key={n} value={i + 1}>{n}</option>)}
                </select>
              </div>
              <div>
                <Label>Year</Label>
                <Input type="number" value={year} onChange={(e) => setYm({ month, year: Number(e.target.value) || year })} />
              </div>
            </div>
            <div>
              <Label>Only from this date (after a change)</Label>
              <Input type="date" value={fromIso} onChange={(e) => setFromIso(e.target.value)} />
              <p className="text-xs text-muted-foreground mt-1">Leave empty to print every seven-day sheet of the month. With a date, only the sheets from that day on print.</p>
            </div>
            {warnings.length > 0 && (
              <ul className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs space-y-1">
                {warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            )}
          </div>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" disabled={busy} onClick={() => run("lic622")}>Centrally stored record (LIC 622)</Button>
            <Button disabled={busy} onClick={() => run("mar")}>MAR sheets</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
