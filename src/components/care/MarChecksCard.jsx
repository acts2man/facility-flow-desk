import React from "react";
import { AlertTriangle } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { durationNeedsConfirm } from "@/lib/marPrintRules";
import { supplyAlerts } from "@/lib/marSupply";
import { prescriptionNumberFlags } from "@/lib/medMatch";

// Things on this resident's MAR that need a person (nothing is changed from here, nothing is emailed):
// bottle start dates and supply countdown, refills left, prescription-number problems, and lines marked "call the prescriber".
export default function MarChecksCard({ medications }) {
  const meds = (medications || []).filter((m) => m.is_supply !== true);
  const nameOf = (id) => (meds.find((m) => m.id === id)?.medication_name) || "Medication";
  const items = [
    ...meds.filter((m) => m.needs_clarification === true).map((m) => `${m.medication_name}: needs a call to the prescriber or pharmacy${m.clarification_note ? ` (${m.clarification_note})` : ""}.`),
    ...meds.filter((m) => durationNeedsConfirm(m)).map((m) => `${m.medication_name}: ${durationNeedsConfirm(m)}.`),
    ...supplyAlerts(meds, todayLA()).map((a) => a.text),
    ...prescriptionNumberFlags(meds.filter((m) => m.prescription_number || m.date_filled)).map((f) => (f.kind === "missing_number" ? `${nameOf(f.medication_id)}: ${f.note}` : `${f.note} (Rx ${f.prescription_number}).`)),
  ];
  if (items.length === 0) return null;
  return (
    <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm space-y-1" role="status">
      <div className="flex items-center gap-1.5 font-medium text-amber-900"><AlertTriangle className="w-4 h-4" />Needs a person ({items.length})</div>
      <ul className="list-disc pl-5 text-amber-900 text-xs space-y-0.5">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
    </div>
  );
}
