import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Lightbulb, Database } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import PhotoCapture from "../PhotoCapture";
import {
  isResidentItem, residentNames, residentState, residentNote, residentPhotos, findPersonRow, homeItemsOf, homeState, firstName, TICK_TAG,
} from "@/lib/walkthroughResidents";
import { C, TickBox, TAG_STYLE, NUDGE_CLASS } from "./MapTheme";

/** "Everything else is met" / "All met": the one box that fills the rest with Met. It flashes when `nudged`. */
function EverythingBox({ checked, ticked, nudged, onTap, testId, label }) {
  const help = nudged && !checked
    ? "Still needed: tick this if the rest of the list is fine"
    : checked ? "Tap an item below to change it" : ticked ? "Tick when the rest of the list is fine" : "One tap when nothing needs work";
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={checked}
      onClick={onTap}
      className={`flex items-center gap-3 w-full min-h-[58px] px-3 py-2 text-left text-[17px] font-extrabold ${nudged && !checked ? NUDGE_CLASS : ""}`}
      style={{ background: C.greenBg, color: C.greenDark }}
    >
      <TickBox tone={checked ? "met" : null} />
      <span className="flex-1 flex flex-col gap-0.5">
        <span>{label || (ticked ? "Everything else is met" : "All met")}</span>
        <span className="text-[13px] font-semibold" style={{ color: nudged && !checked ? "#92400E" : "#166534" }}>{help}</span>
      </span>
    </button>
  );
}

/** One tickable line: empty box = fine (or not looked at yet); a ticked box = needs work / not met / N/A. */
function TickRow({ text, status, onTap, rowKey, itemId, first }) {
  const ticked = status && status !== "met";
  return (
    <button
      type="button"
      data-row-key={rowKey || undefined}
      data-item-id={rowKey ? undefined : itemId}
      onClick={onTap}
      className="flex items-center gap-3 w-full min-h-[52px] px-3 py-2 bg-white text-left text-base leading-snug text-slate-900"
      style={{ borderTop: first ? "none" : "1px solid #E5E7EB" }}
    >
      <TickBox tone={ticked ? status : null} />
      <span className="flex-1 flex flex-col gap-[3px]">
        <span>{text}</span>
        {ticked && <span className="self-start text-xs font-extrabold rounded-md px-[7px] py-0.5" style={TAG_STYLE[status]}>{TICK_TAG[status]}</span>}
      </span>
    </button>
  );
}

/**
 * Resident Check / Resident Care / Forms grouped by person (Option B, owner rules 2026-12-18):
 *   - names come from who lives in the home today (the rows the screen seeds from the CRM); each name is closed until tapped;
 *   - inside: "All met", or tick only what needs work and then "Everything else is met";
 *   - ONE notes box and ONE "Add photos" button per resident (saved on each of that resident's rows), one hints list;
 *   - the section's whole-home items (showers, meals, activities ...) stay whole-home, under "For the whole home".
 * Props: items (the section's items), answers, walkthroughId, api (the answer hook), onTick({ item, name|null }),
 *   nudge (null | "home" | { resident }), openName / setOpenName.
 */
export default function ResidentGroup({ items, answers, walkthroughId, api, onTick, nudge, openName, setOpenName }) {
  const names = residentNames(items, answers);
  const resItems = items.filter(isResidentItem);
  const ids = resItems.map((i) => i.id);
  const homeItems = homeItemsOf(items);
  const home = homeState(items, answers);
  const [hintsOpen, setHintsOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const nudgeRef = useRef(null);
  const nudgedName = nudge && typeof nudge === "object" ? nudge.resident : null;
  useEffect(() => {
    if (nudge && nudgeRef.current && typeof nudgeRef.current.scrollIntoView === "function") nudgeRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [nudge]);

  const addName = () => {
    const n = newName.trim();
    if (!n) return;
    for (const id of ids) api.seedRows(id, [n]);
    setNewName("");
    setOpenName(n);
  };

  return (
    <div className="flex flex-col gap-2" data-testid="wt-residents">
      <div className="flex items-center gap-2 text-[13px] text-slate-600 px-0.5 pb-0.5">
        <Database className="h-4 w-4 flex-none" style={{ color: C.navySoft }} aria-hidden="true" />
        <span>Names come from who lives here today in the CRM. Tap a name to check that person.</span>
      </div>
      {names.length === 0 && <p className="text-sm text-slate-600">No residents are listed for this home. Add a name below if someone lives here.</p>}

      {names.map((name) => {
        const st = residentState(items, answers, name);
        const open = openName === name;
        const ticked = Object.keys(st.marks).length;
        const look = st.done ? { background: C.green, borderColor: C.greenDark, color: "#FFFFFF" }
          : st.started ? { background: C.amberBg, borderColor: C.amberEdge, color: "#451A03" }
            : { background: "#FFFFFF", borderColor: C.line, color: "#0F172A" };
        const edge = st.done ? C.greenDark : st.started ? C.amberEdge : C.line;
        const sub = st.done ? (st.problems ? "Checked · rest met" : "All met") : st.started ? `Started · ${st.answered} of ${st.total}` : `${st.total} ${st.total === 1 ? "question" : "questions"} · tap to check`;
        const nudged = nudgedName === name;
        return (
          <div key={name} className="flex flex-col" data-resident={name} ref={nudged ? nudgeRef : undefined}>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpenName(open ? null : name)}
              className={`flex items-center gap-2 min-h-[60px] px-[14px] py-2 border-2 text-left text-[17px] font-bold ${open ? "rounded-t-[14px]" : "rounded-[14px]"}`}
              style={look}
            >
              <span className="flex-1 flex flex-col gap-px"><span>{name}</span><span className="text-[13px] font-semibold">{sub}</span></span>
              {st.problems > 0 && (
                <span className="rounded-full bg-white px-[9px] py-[3px] text-xs font-extrabold" style={{ color: C.red, border: `1.5px solid ${C.red}` }}>{st.problems} to work on</span>
              )}
              {open ? <ChevronUp className="h-5 w-5" aria-hidden="true" /> : <ChevronDown className="h-5 w-5" aria-hidden="true" />}
            </button>
            {open && (
              <div className="bg-white border-2 border-t-0 rounded-b-[14px] overflow-hidden" style={{ borderColor: edge }}>
                <EverythingBox
                  testId="wt-resident-all-met"
                  checked={st.done}
                  ticked={ticked > 0}
                  nudged={nudged}
                  onTap={() => { if (!st.done) api.residentFillRest(ids, name, "met"); }}
                />
                <div className="px-3 pt-[10px] pb-1.5 text-[13px] font-bold text-slate-600 border-t border-[#E5E7EB]">Tick anything that needs work</div>
                {resItems.map((it, i) => {
                  const row = findPersonRow(answers, it.id, name);
                  const s = row?.status;
                  return (
                    <TickRow
                      key={it.id}
                      first={i === 0}
                      text={it.label}
                      status={s}
                      rowKey={row?.key}
                      itemId={it.id}
                      onTap={() => (s && s !== "met" ? api.residentClear(it.id, name) : onTick({ item: it, name }))}
                    />
                  );
                })}
                <div className="border-t border-[#E5E7EB] p-3 flex flex-col gap-[10px] bg-slate-50">
                  <label className="flex flex-col gap-1.5 text-sm font-bold text-slate-700">Notes about {firstName(name)}
                    <Textarea
                      rows={2}
                      value={residentNote(items, answers, name)}
                      onChange={(e) => api.residentAll(ids, name, { note: e.target.value })}
                      placeholder="Anything else to know (optional)"
                      className="text-base font-normal bg-white"
                    />
                  </label>
                  <PhotoCapture
                    walkthroughId={walkthroughId}
                    size="large"
                    paths={residentPhotos(items, answers, name)}
                    onChange={(p) => api.residentAll(ids, name, { photo_paths: p })}
                    label="Add photos"
                    note="Add as many as you need. Show the room or supplies, never a resident's face."
                  />
                  <button
                    type="button"
                    onClick={() => setHintsOpen((o) => !o)}
                    aria-expanded={hintsOpen}
                    className="flex items-center gap-2 min-h-12 px-3 rounded-xl bg-white text-[15px] font-extrabold"
                    style={{ border: `1.5px solid ${C.navySoft}`, color: C.navySoft }}
                  >
                    <Lightbulb className="h-5 w-5" aria-hidden="true" />
                    <span className="flex-1 text-left">Hints: what a problem looks like</span><span>{hintsOpen ? "Hide" : "Show"}</span>
                  </button>
                  {hintsOpen && (
                    <div className="flex flex-col gap-2 px-3 py-[10px] rounded-xl" style={{ background: "#EEF4FB", border: "1px solid #C9D8EC" }}>
                      {resItems.filter((it) => it.looks_like || it.check_text).map((it) => (
                        <div key={it.id} className="text-sm leading-snug"><b>{it.label}</b> · {it.looks_like || it.check_text}</div>
                      ))}
                    </div>
                  )}
                  {!st.done && (
                    <button type="button" onClick={() => api.residentFillRest(ids, name, "na")} className="self-start text-[13px] font-semibold underline text-slate-600">
                      Not here today? Mark the rest N/A
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}

      <div className="flex gap-2 items-center">
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") addName(); }}
          maxLength={60}
          placeholder="Someone not listed? First name or room"
          className="flex-1 min-h-11 rounded-xl border-[1.5px] border-slate-400 px-3 text-base bg-white"
        />
        <button type="button" onClick={addName} disabled={!newName.trim()} className="min-h-11 rounded-xl px-4 font-bold text-white disabled:opacity-50" style={{ background: C.navySoft }}>Add</button>
      </div>

      {homeItems.length > 0 && (
        <>
          <div className="mt-2 text-[13px] font-extrabold uppercase tracking-[.06em] text-slate-600 px-0.5">For the whole home</div>
          <div className="bg-white border-2 rounded-[14px] overflow-hidden" style={{ borderColor: home.done ? C.greenDark : home.started ? C.amberEdge : C.line }} ref={nudge === "home" ? nudgeRef : undefined}>
            <EverythingBox
              testId="wt-home-all-met"
              checked={home.done}
              ticked={home.answered > 0}
              nudged={nudge === "home"}
              onTap={() => { if (!home.done) api.fillItemsMet(items); }}
            />
            {homeItems.map((it) => {
              const s = answers[it.id]?.status;
              return (
                <TickRow
                  key={it.id}
                  text={it.label}
                  status={s}
                  itemId={it.id}
                  onTap={() => (s && s !== "met" ? api.change(it.id, { status: "met", urgent: false, ...(answers[it.id]?.maintenance_route != null ? { maintenance_route: null } : {}) }) : onTick({ item: it, name: null }))}
                />
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
