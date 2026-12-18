import React from "react";
import { ChevronRight, Home } from "lucide-react";
import { C, SEG_BG, MapFooter } from "./MapTheme";

const ROW_STYLE = {
  open: { row: { background: "#FFFFFF", borderColor: C.line, color: "#0F172A" }, tile: { background: "#E2E8F0", color: "#1E293B" } },
  started: { row: { background: C.amberBg, borderColor: C.amberEdge, color: "#451A03" }, tile: { background: C.yellow, color: "#451A03" } },
  done: { row: { background: C.green, borderColor: C.greenDark, color: "#FFFFFF" }, tile: { background: C.greenDark, color: "#FFFFFF" } },
};

/**
 * The numbered section map (Option B, owner decision 2026-12-18). One line per section with its fixed number, its state and
 * how many problems were found in it. Tapping a line opens that section.
 * Props: rows (from mapRows()), homeName, setupText?, onOpen(section), continueRow (or null), onFinish(), mobile, children (extra content
 * under the list: the second living room button, the blocker list).
 */
export default function SectionMap({ rows, homeName, setupText, onOpen, continueRow, onFinish, finishDisabled = false, mobile = false, children }) {
  const done = rows.filter((r) => r.state === "done").length;
  return (
    <div className="space-y-3" data-testid="wt-map">
      <header className="rounded-2xl px-4 pt-[18px] pb-4 flex flex-col gap-3 text-white" style={{ background: C.navy }}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs font-semibold uppercase tracking-[.08em]" style={{ color: C.navyText }}>{homeName}</span>
            <h2 className="m-0 text-[23px] font-extrabold">Weekly walkthrough</h2>
          </div>
          <div className="flex-none text-right flex flex-col">
            <span className="text-[22px] font-extrabold" data-testid="wt-map-count">{done}<span className="text-sm" style={{ color: C.navyText }}> / {rows.length}</span></span>
            <span className="text-xs" style={{ color: C.navyText }}>sections done</span>
          </div>
        </div>
        <div className="flex gap-[3px]" aria-hidden="true">
          {rows.map((r) => <span key={r.section} className="flex-1 h-2 rounded-[3px]" style={{ background: SEG_BG[r.state] }} />)}
        </div>
        {setupText && (
          <div className="flex items-center gap-[10px] rounded-xl px-3 py-[10px]" style={{ background: "rgba(255,255,255,.08)", border: "1px solid rgba(255,255,255,.18)" }}>
            <Home className="h-[22px] w-[22px] flex-none" style={{ color: C.yellow }} aria-hidden="true" />
            <span className="flex-1 text-[13px] leading-snug" style={{ color: C.navyText2 }}>Built from this home's setup: <b className="text-white">{setupText}</b></span>
          </div>
        )}
      </header>

      <div className="flex flex-col gap-2">
        {rows.map((r) => {
          const st = ROW_STYLE[r.state];
          const sub = r.state === "done" ? "Done" : r.state === "started" ? `Started · ${r.done} of ${r.total}` : r.count;
          return (
            <button
              key={r.section}
              type="button"
              data-map-section={r.section}
              data-state={r.state}
              onClick={() => onOpen(r.section)}
              className="flex items-stretch min-h-[60px] rounded-[14px] border-2 overflow-hidden text-left"
              style={st.row}
            >
              <span className="flex-none w-[52px] flex items-center justify-center text-xl font-extrabold" style={st.tile}>{r.n}</span>
              <span className="flex-1 flex flex-col justify-center gap-0.5 px-3 py-2">
                <span className="text-base font-bold leading-tight">{r.label}</span>
                <span className="text-[13px] font-semibold">{sub}</span>
              </span>
              {r.problems > 0 && (
                <span className="self-center rounded-full bg-white px-[9px] py-[3px] text-xs font-extrabold" style={{ color: C.red, border: `1.5px solid ${C.red}` }}>
                  {r.problems} {r.problems === 1 ? "problem" : "problems"}
                </span>
              )}
              <span className="self-center flex pl-1.5 pr-2.5"><ChevronRight className="h-[18px] w-[18px]" aria-hidden="true" /></span>
            </button>
          );
        })}
      </div>

      {children}

      <MapFooter mobile={mobile}>
        {continueRow && (
          <button
            type="button"
            data-testid="wt-map-continue"
            onClick={() => onOpen(continueRow.section)}
            className="flex-[1.4] min-h-[54px] rounded-xl font-extrabold text-[15px] flex flex-col items-center justify-center leading-tight px-2"
            style={{ background: C.yellow, color: "#1F1300" }}
          >
            <span className="text-xs font-bold" style={{ color: "#5B4300" }}>Continue</span>
            <span className="truncate max-w-full">{continueRow.n} · {continueRow.label}</span>
          </button>
        )}
        <button
          type="button"
          data-testid="wt-map-finish"
          onClick={onFinish}
          disabled={finishDisabled}
          className="flex-1 min-h-[54px] rounded-xl text-white font-extrabold text-[15px] flex items-center justify-center disabled:opacity-50"
          style={{ background: C.green }}
        >
          Finish
        </button>
      </MapFooter>
    </div>
  );
}
