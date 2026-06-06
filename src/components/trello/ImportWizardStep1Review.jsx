/**
 * Step 1 — Review & Classify
 * Shows all parsed cards grouped by destination type.
 * User can change the destination type for any card.
 */
import React, { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChevronDown, ChevronUp, FileText, Image, CheckSquare, Users, AlertTriangle } from "lucide-react";

const DEST_LABELS = {
  // Person records
  resident_profile:    { label: "Client Information",             color: "bg-blue-100 text-blue-800" },
  caregiver_profile:   { label: "Staff Information",              color: "bg-purple-100 text-purple-800" },
  staff_association:   { label: "Staff Association Confirmation", color: "bg-violet-100 text-violet-800" },
  // Facility operational — now split
  facility_task:       { label: "To Do",                          color: "bg-yellow-100 text-yellow-800" },
  facility_maintenance:{ label: "Maintenance",                    color: "bg-amber-100 text-amber-800" },
  facility_done:       { label: "Things That Are Done",           color: "bg-green-100 text-green-800" },
  facility_compliance: { label: "Weekly Walkthrough",             color: "bg-orange-100 text-orange-800" },
  facility_incident:   { label: "Incident",                       color: "bg-red-100 text-red-800" },
  facility_record:     { label: "Facility Information",           color: "bg-gray-100 text-gray-700" },
  // Supporting materials
  timesheet_record:    { label: "Timesheets",                     color: "bg-cyan-100 text-cyan-800" },
  meal_plan:           { label: "Meals & Diet Menus",             color: "bg-lime-100 text-lime-800" },
  blank_form:          { label: "Blank Forms",                    color: "bg-slate-100 text-slate-700" },
  training_record:     { label: "Training",                        color: "bg-indigo-100 text-indigo-800" },
  appointment:         { label: "Appointment",                      color: "bg-sky-100 text-sky-800" },
  facility_licensing:  { label: "Facility Licensing",               color: "bg-rose-100 text-rose-800" },
  document_only:       { label: "Document Only",                  color: "bg-teal-100 text-teal-800" },
  expiration_record:   { label: "Expiration / Alert",             color: "bg-pink-100 text-pink-800" },
};

const DEST_OPTIONS = Object.entries(DEST_LABELS).map(([value, { label }]) => ({ value, label }));

function CardReviewRow({ card, onChangeType }) {
  const [open, setOpen] = useState(false);
  const dest = DEST_LABELS[card.destinationType] || DEST_LABELS.facility_record;

  return (
    <div className="border border-border rounded-lg overflow-hidden mb-2">
      <div
        className="flex items-center gap-3 px-4 py-3 bg-card hover:bg-accent/50 cursor-pointer transition-colors"
        onClick={() => setOpen(v => !v)}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-foreground">{card.name}</span>
            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${dest.color}`}>{dest.label}</span>
            <span className="text-xs text-muted-foreground">{card.listName}</span>
          </div>
          <div className="flex gap-2 mt-1">
            {card.attachments.length > 0 && <span className="text-xs text-muted-foreground">{card.attachments.length} files</span>}
            {card.checklists.length > 0 && <span className="text-xs text-muted-foreground">{card.checklists.reduce((s,c) => s + c.items.length, 0)} checklist items</span>}
            {card.labels.length > 0 && card.labels.map(l => <Badge key={l} variant="outline" className="text-xs h-4">{l}</Badge>)}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0" onClick={e => e.stopPropagation()}>
          <Select value={card.destinationType} onValueChange={val => onChangeType(card.id, val)}>
            <SelectTrigger className="h-7 text-xs w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DEST_OPTIONS.map(o => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {open ? <ChevronUp className="w-4 h-4 text-muted-foreground shrink-0" /> : <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" />}
      </div>

      {open && (
        <div className="px-4 py-3 border-t bg-muted/20 space-y-2 text-xs">
          {card.description && (
            <div>
              <p className="font-semibold text-muted-foreground uppercase tracking-wide mb-1">Description</p>
              <p className="text-foreground whitespace-pre-wrap max-h-32 overflow-y-auto">{card.description}</p>
            </div>
          )}
          {card.attachments.length > 0 && (
            <div>
              <p className="font-semibold text-muted-foreground uppercase tracking-wide mb-1">Attachments</p>
              <div className="space-y-0.5">
                {card.attachments.map(a => (
                  <div key={a.id} className="flex items-center gap-1.5">
                    {a.isImage ? <Image className="w-3 h-3 text-blue-500" /> : <FileText className="w-3 h-3 text-orange-500" />}
                    <span className="text-muted-foreground">{a.name}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {card.checklists.length > 0 && (
            <div>
              <p className="font-semibold text-muted-foreground uppercase tracking-wide mb-1">Checklists</p>
              {card.checklists.map((cl, i) => (
                <div key={i} className="mb-1">
                  <p className="font-medium">{cl.name}</p>
                  {cl.items.slice(0, 5).map((item, j) => (
                    <div key={j} className="flex items-center gap-1 ml-2">
                      <span>{item.state === "complete" ? "✅" : "⬜"}</span>
                      <span className="text-muted-foreground">{item.name}</span>
                    </div>
                  ))}
                  {cl.items.length > 5 && <p className="text-muted-foreground ml-2">+{cl.items.length - 5} more items</p>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function ImportWizardStep1Review({ classifiedCards, onChangeType, onNext }) {
  const grouped = {};
  classifiedCards.forEach(c => {
    const t = c.destinationType;
    if (!grouped[t]) grouped[t] = [];
    grouped[t].push(c);
  });

  const counts = Object.entries(grouped).map(([type, cards]) => ({
    type,
    count: cards.length,
    ...DEST_LABELS[type],
  }));

  return (
    <div>
      <div className="mb-6">
        <h2 className="text-lg font-semibold text-foreground mb-1">Step 1: Review & Classify Cards</h2>
        <p className="text-sm text-muted-foreground">Review how each card was classified. Change the destination type for any card before proceeding.</p>
      </div>

      {/* Summary counts */}
      <div className="flex flex-wrap gap-2 mb-6">
        {counts.map(c => (
          <span key={c.type} className={`text-xs px-3 py-1.5 rounded-full font-medium ${c.color}`}>
            {c.label}: {c.count}
          </span>
        ))}
      </div>

      {/* Cards by group */}
      {Object.entries(grouped).map(([type, cards]) => (
        <div key={type} className="mb-6">
          <h3 className={`text-xs font-bold uppercase tracking-wider px-3 py-1.5 rounded-md inline-block mb-3 ${DEST_LABELS[type]?.color}`}>
            {DEST_LABELS[type]?.label} ({cards.length})
          </h3>
          {cards.map(card => (
            <CardReviewRow key={card.id} card={card} onChangeType={onChangeType} />
          ))}
        </div>
      ))}

      <div className="flex justify-end mt-6">
        <button
          onClick={onNext}
          className="px-6 py-2 bg-primary text-primary-foreground rounded-md text-sm font-medium hover:bg-primary/90 transition-colors"
        >
          Next: Match to CRM Records →
        </button>
      </div>
    </div>
  );
}