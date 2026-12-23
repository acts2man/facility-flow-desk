import React, { useState } from "react";
import { C, MapFooter } from "../walkthroughMap/MapTheme";
import { dueChoices, dueShort, dueOk, whereLabel, EXTRA_MAX, EXTRA_TEXT_MAX } from "@/lib/walkthroughWrap";

/**
 * The caregiver list (owner decisions 2026-12-18): tick what the caregivers should finish, a due day for the whole list (Thursday
 * unless she changes it), and a due day of its own for any one line. She can add lines of her own. Unticking a line moves it back
 * to her own Tasks ("I'll fix it").
 * Props: candidates (findings to show: on the list or taken off it), todayYmd, listDue, onListDue(ymd),
 *        onToggle(key, on), onDue(key, ymd|null), extras [{text, due}], onExtras(next), otherCounts {self, leadership},
 *        onNext(), onBack(), mobile
 */
export default function CaregiverList({ candidates, todayYmd, listDue, onListDue, onToggle, onDue, extras, onExtras, otherCounts, onNext, onBack, mobile }) {
  const [openKey, setOpenKey] = useState(null);
  const [draft, setDraft] = useState("");
  const choices = dueChoices(todayYmd);
  const onCount = candidates.filter((f) => f.fixBy === "caregiver").length + extras.length;
  const allOn = candidates.length > 0 && candidates.every((f) => f.fixBy === "caregiver");
  const addLine = () => {
    const text = draft.trim().slice(0, EXTRA_TEXT_MAX);
    if (!text || extras.length >= EXTRA_MAX) return;
    onExtras([...extras, { text, due: null }]);
    setDraft("");
  };

  return (
    <div className="rounded-2xl overflow-hidden" style={{ background: C.page }} data-testid="wt-caregiver-list">
      <div className="px-4 pt-4 pb-3.5 text-white space-y-1.5" style={{ background: C.navy }}>
        <button type="button" onClick={onBack} className="text-sm font-semibold" style={{ color: C.navyText }}>‹ Summary</button>
        <h2 className="text-2xl font-extrabold m-0">Caregiver list</h2>
        <div className="text-sm" style={{ color: C.navyText2 }}>Tick what the caregivers should finish. Hand them the printout.</div>
      </div>
      <div className="p-3 space-y-2">
        <div className="bg-white rounded-xl border px-3 py-2.5 space-y-1.5" style={{ borderColor: C.line }}>
          <div className="text-sm font-extrabold">Due day for the whole list <span className="font-medium text-slate-600">(Thursday unless you change it)</span></div>
          <DayPicker todayYmd={todayYmd} choices={choices} value={listDue} onPick={onListDue} testId="wt-list-due" />
        </div>

        <div className="flex items-center justify-between px-0.5 pt-1">
          <span className="text-sm font-extrabold">Caregiver items ({candidates.filter((f) => f.fixBy === "caregiver").length} of {candidates.length} ticked)</span>
          {candidates.length > 0 && (
            <button type="button" className="text-sm font-extrabold underline" style={{ color: C.navySoft }}
              onClick={() => candidates.forEach((f) => onToggle(f.key, !allOn))}>{allOn ? "Clear all" : "Select all"}</button>
          )}
        </div>
        {candidates.length > 0 && <div className="text-xs text-slate-600 px-0.5">Need one done sooner (or later)? Tap its due day to change just that item.</div>}
        {candidates.length === 0 && <div className="text-sm text-slate-600 px-0.5">No findings are set to Caregiver. Go back to the Summary to change that, or add your own below.</div>}

        {candidates.map((f) => {
          const on = f.fixBy === "caregiver";
          const own = !!f.ownDue && f.ownDue !== listDue;
          return (
            <div key={f.key} data-testid="wt-cg-item" data-on={on ? "true" : "false"} className="rounded-xl border-[1.5px] overflow-hidden"
              style={on ? { borderColor: C.green, background: C.greenBg } : { borderColor: C.line, background: "#fff" }}>
              <button type="button" role="checkbox" aria-checked={on} onClick={() => onToggle(f.key, !on)}
                className="w-full flex items-start gap-3 p-3 text-left">
                <span className="flex-none w-[26px] h-[26px] rounded-md border-2 flex items-center justify-center"
                  style={on ? { background: C.green, borderColor: C.green } : { background: "#fff", borderColor: "#64748B" }}>
                  {on && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>}
                </span>
                <span className="flex-1 flex flex-col gap-0.5">
                  <span className="text-xs font-bold uppercase tracking-wide text-slate-600">{whereLabel(f)}</span>
                  <span className="text-[15px] font-bold leading-snug">{f.label}</span>
                  {f.note && <span className="text-sm italic text-slate-600">"{f.note}"</span>}
                </span>
              </button>
              {on && (
                <div className="flex items-center justify-between gap-2 pl-[50px] pr-3 pb-2.5">
                  <span className="text-xs text-slate-600">{own ? "Its own due day" : "Same as the list"}</span>
                  <button type="button" data-testid="wt-cg-due" onClick={() => setOpenKey(openKey === f.key ? null : f.key)}
                    className="rounded-full border-[1.5px] text-sm font-extrabold px-3 py-1"
                    style={own ? { background: "#FEF3C7", borderColor: C.amberEdge, color: "#7C2D12" } : { background: "#fff", borderColor: "#94A3B8", color: C.navy }}>
                    Due {f.due ? dueShort(todayYmd, f.due) : "?"} ▾
                  </button>
                </div>
              )}
              {on && openKey === f.key && (
                <div className="pl-[50px] pr-3 pb-3 space-y-1.5">
                  <DayPicker todayYmd={todayYmd} choices={choices} value={f.due} onPick={(d) => { onDue(f.key, d === listDue ? null : d); setOpenKey(null); }} small />
                  <button type="button" className="text-sm font-bold underline" style={{ color: C.navySoft }} onClick={() => { onDue(f.key, null); setOpenKey(null); }}>Same as list</button>
                </div>
              )}
            </div>
          );
        })}

        <div className="text-sm font-extrabold px-0.5 pt-2">Add your own</div>
        {extras.map((e, i) => (
          <div key={i} data-testid="wt-cg-extra" className="rounded-xl border-[1.5px] bg-white p-3 space-y-1.5" style={{ borderColor: C.green }}>
            <div className="flex items-start justify-between gap-2">
              <span className="text-[15px] font-bold leading-snug">{e.text}</span>
              <button type="button" className="text-sm font-bold underline text-slate-600" onClick={() => onExtras(extras.filter((_, k) => k !== i))}>Remove</button>
            </div>
            <DayPicker todayYmd={todayYmd} choices={choices} value={e.due || listDue}
              onPick={(d) => onExtras(extras.map((x, k) => (k === i ? { ...x, due: d === listDue ? null : d } : x)))} small />
          </div>
        ))}
        {extras.length < EXTRA_MAX && (
          <div className="flex gap-2">
            <input value={draft} onChange={(ev) => setDraft(ev.target.value)} maxLength={EXTRA_TEXT_MAX} data-testid="wt-cg-extra-input"
              onKeyDown={(ev) => { if (ev.key === "Enter") { ev.preventDefault(); addLine(); } }}
              placeholder={'Type a task (e.g. "Wipe down patio table")'}
              className="flex-1 min-h-[48px] rounded-xl border-[1.5px] border-dashed bg-white px-3 text-[15px]" style={{ borderColor: "#94A3B8" }} />
            <button type="button" onClick={addLine} disabled={!draft.trim()} data-testid="wt-cg-extra-add"
              className="min-h-[48px] rounded-xl px-4 font-extrabold text-white disabled:opacity-50" style={{ background: C.navy }}>Add</button>
          </div>
        )}

        {(otherCounts.self > 0 || otherCounts.leadership > 0) && (
          <div className="text-sm text-slate-600 px-0.5 pt-1.5 leading-snug">
            Not on this list: {plural(otherCounts.self, "item you'll fix yourself", "items you'll fix yourself")}
            {otherCounts.self > 0 && otherCounts.leadership > 0 ? ", " : ""}
            {otherCounts.leadership > 0 ? `${plural(otherCounts.leadership, "repair", "repairs")} sent to Maintenance` : ""}. Those stay on Tasks.
          </div>
        )}
        <div className="text-sm text-slate-600 px-0.5 leading-snug">Each line is also saved as a task for you, so you can check it got done.</div>
        <div className={mobile ? "h-24" : ""} />
      </div>
      <MapFooter mobile={mobile}>
        <button type="button" data-testid="wt-cg-next" onClick={onNext}
          className="flex-1 min-h-[54px] rounded-xl font-extrabold text-base text-white" style={{ background: C.green }}>
          {`Continue to Submit (${onCount} on the list)`}
        </button>
      </MapFooter>
    </div>
  );
}

function plural(n, one, many) { return n > 0 ? `${n} ${n === 1 ? one : many}` : ""; }

function DayPicker({ todayYmd, choices, value, onPick, small = false, testId }) {
  const picked = choices.some((c) => c.date === value);
  const max = (() => { const d = new Date(`${todayYmd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 60); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`; })();
  const cls = small ? "min-h-[36px] text-sm" : "min-h-[42px] text-sm";
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={testId}>
      {choices.map((c) => {
        const on = c.date === value;
        return (
          <button key={c.key} type="button" aria-pressed={on} data-day={c.key} onClick={() => onPick(c.date)}
            className={`flex-1 basis-[18%] rounded-lg border-[1.5px] font-bold ${cls}`}
            style={on ? { background: C.navy, borderColor: C.navy, color: "#fff" } : { background: "#fff", borderColor: "#94A3B8", color: C.slate }}>
            {c.label}
          </button>
        );
      })}
      <label className={`relative flex-1 basis-[30%] rounded-lg border-[1.5px] font-bold flex items-center justify-center gap-1 px-1 ${cls}`}
        style={!picked && value ? { background: C.navy, borderColor: C.navy, color: "#fff" } : { background: "#fff", borderColor: "#94A3B8", color: C.slate }}>
        <span>{!picked && value ? dueShort(todayYmd, value) : "Pick date"}</span>
        <input type="date" aria-label="Pick a due date" min={todayYmd} max={max} value={!picked && value ? value : ""}
          onChange={(ev) => { if (dueOk(todayYmd, ev.target.value)) onPick(ev.target.value); }}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" />
      </label>
    </div>
  );
}
