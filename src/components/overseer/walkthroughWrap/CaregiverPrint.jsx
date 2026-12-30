import React from "react";

/**
 * The printed caregiver list (owner rules 2026-12-18): grouped by due date, soonest first; no overseer name on it.
 * On screen it is a preview card; when printed only this sheet comes out (the rest of the page is hidden by the print rule).
 * Props: homeLabel, walkDateText, groups (printGroups)
 */
export const PRINT_ROOT_ATTR = "data-wt-print-root";
const PRINT_CSS = `
@media print {
  @page { size: letter; margin: 0.5in; }
  body * { visibility: hidden !important; }
  [${PRINT_ROOT_ATTR}], [${PRINT_ROOT_ATTR}] * { visibility: visible !important; }
  [${PRINT_ROOT_ATTR}] { position: absolute; left: 0; top: 0; width: 100%; border: none !important; box-shadow: none !important; padding: 0 !important; }
}`;

export default function CaregiverPrint({ homeLabel, walkDateText, groups }) {
  return (
    <div {...{ [PRINT_ROOT_ATTR]: "" }} data-print-title={`Caregiver tasks - ${homeLabel || ""}`.replace(/ - $/, "")} data-testid="wt-caregiver-print" className="bg-white text-slate-900 border rounded-xl p-5 space-y-4">
      <style>{PRINT_CSS}</style>
      <div className="flex justify-between items-end border-b-[3px] border-slate-900 pb-3 gap-3">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-600">{homeLabel}</span>
          <span className="text-2xl font-extrabold">Caregiver tasks</span>
        </div>
        <div className="text-right text-xs text-slate-600 leading-relaxed">From the walkthrough on {walkDateText}<br />Soonest due first</div>
      </div>
      {groups.map((g) => (
        <div key={g.due || "none"} className="flex flex-col" data-testid="wt-print-group">
          <span className="text-base font-extrabold bg-slate-200 px-2.5 py-1.5 rounded">{g.title}</span>
          {g.rows.map((r) => (
            <div key={r.key} className="flex items-center gap-4 py-2.5 border-b border-slate-300" style={{ breakInside: "avoid" }}>
              <span className="flex-none w-7 h-7 border-[2.5px] border-slate-900 rounded" />
              <span className="flex-1 min-w-0 text-base font-semibold leading-snug">
                <span className="block text-xs font-bold uppercase tracking-wide text-slate-600">{r.where}</span>
                {r.task}
                {r.note ? <span className="block text-sm font-normal italic text-slate-600">{r.note}</span> : null}
              </span>
            </div>
          ))}
        </div>
      ))}
      <div className="flex gap-6 pt-6 text-[15px]">
        <span className="flex-1 border-b-[1.5px] border-slate-900 pb-1">Done by:</span>
        <span className="w-40 border-b-[1.5px] border-slate-900 pb-1">Date:</span>
      </div>
      <div className="text-xs text-slate-600">Tick each box when it's done. Leave this sheet in the office binder.</div>
    </div>
  );
}
