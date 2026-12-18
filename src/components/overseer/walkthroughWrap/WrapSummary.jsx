import React from "react";
import { C, MapFooter } from "../walkthroughMap/MapTheme";
import { choicesFor, whereLabel } from "@/lib/walkthroughWrap";

/**
 * After the last section (owner decision 2026-12-18): every finding with who fixes it. Caregiver items go on the caregiver list.
 * A repair offers Caregiver / I'll fix it / Leadership (Leadership = Maintenance); anything else only Caregiver / I'll fix it.
 * Props: resolved (findings with fixBy), counts (wrapCounts), homeName, onPick(key, fixBy), onNext(), onBack(), mobile
 */
export default function WrapSummary({ resolved, counts, homeName, onPick, onNext, onBack, mobile }) {
  return (
    <div className="rounded-2xl overflow-hidden" style={{ background: C.page }} data-testid="wt-wrap-summary">
      <div className="px-4 pt-4 pb-4 text-white space-y-2" style={{ background: C.green }}>
        <button type="button" onClick={onBack} className="text-sm font-semibold" style={{ color: "#DCFCE7" }}>‹ Back</button>
        <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "#DCFCE7" }}>{homeName}</div>
        <h2 className="text-2xl font-extrabold m-0">Summary</h2>
        <div className="flex gap-2">
          <Stat n={counts.not_met} label="Not met" />
          <Stat n={counts.needs_attention} label="Needs attention" />
          <Stat n={counts.caregiver} label="For caregivers" testId="wt-wrap-cg-count" />
        </div>
      </div>
      <div className="p-3 space-y-2.5">
        <div className="bg-white rounded-xl border px-3 py-2.5 text-sm leading-snug" style={{ borderColor: C.line, color: C.slate }}>
          Who fixes each one? <b>Caregiver</b> items go on the caregiver list you print and hand them. <b>I'll fix it</b> is yours.
          Both stay on your Tasks: you check they are done. On a repair, <b>Leadership</b> sends it to Maintenance, and you can follow
          it and message them on the home's Maintenance tab.
        </div>
        {resolved.length === 0 && <p className="text-sm px-1">Nothing needs fixing. Everything you checked was met or N/A.</p>}
        {resolved.map((f) => (
          <div key={f.key} data-testid="wt-wrap-item" className="bg-white rounded-xl border px-3 py-2.5 space-y-2"
            style={{ borderColor: C.line, borderLeft: `8px solid ${f.status === "not_met" ? C.red : C.amberEdge}` }}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-600">{whereLabel(f)}</span>
              <span className="flex-none rounded-full px-2 py-0.5 text-xs font-extrabold"
                style={f.status === "not_met" ? { background: C.red, color: "#fff" } : { background: C.amberBg, color: "#451A03" }}>
                {f.status === "not_met" ? "Not met" : "Needs attention"}
              </span>
            </div>
            <div className="text-base font-bold leading-snug">{f.label}</div>
            {f.note && <div className="text-sm italic text-slate-600">"{f.note}"</div>}
            <div className="flex gap-1.5" role="radiogroup" aria-label={`Who fixes: ${f.label}`}>
              {choicesFor(f).map((c) => {
                const on = f.fixBy === c.value;
                return (
                  <button key={c.value} type="button" role="radio" aria-checked={on} data-fix={c.value}
                    onClick={() => onPick(f.key, c.value)}
                    className="flex-1 min-h-[40px] rounded-lg border-[1.5px] text-sm font-bold px-1"
                    style={on ? { background: C.navy, borderColor: C.navy, color: "#fff" } : { background: "#fff", borderColor: "#94A3B8", color: C.slate }}>
                    {c.label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        <div className={mobile ? "h-24" : ""} />
      </div>
      <MapFooter mobile={mobile}>
        <button type="button" data-testid="wt-wrap-next" onClick={onNext}
          className="flex-1 min-h-[54px] rounded-xl font-extrabold text-base" style={{ background: C.yellow, color: "#1F1300" }}>
          {counts.caregiver > 0 ? `Make caregiver list (${counts.caregiver})` : "Make caregiver list"}
        </button>
      </MapFooter>
    </div>
  );
}

function Stat({ n, label, testId }) {
  return (
    <div className="flex-1 rounded-lg px-2.5 py-2 flex flex-col" style={{ background: "rgba(255,255,255,.14)" }}>
      <span className="text-2xl font-extrabold" data-testid={testId}>{n}</span>
      <span className="text-xs" style={{ color: "#DCFCE7" }}>{label}</span>
    </div>
  );
}
