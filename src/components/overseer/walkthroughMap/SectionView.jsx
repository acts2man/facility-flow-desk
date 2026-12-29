import React, { useEffect, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import WalkthroughItemRow from "../WalkthroughItemRow";
import QuestionCard from "./QuestionCard";
import ResidentGroup from "./ResidentGroup";
import TickSheet from "./TickSheet";
import { C, MapFooter, TickBox, NUDGE_CLASS } from "./MapTheme";
import { crmLineFor } from "@/lib/walkthroughFormDates";
import { todayLA } from "@/lib/dateLA";
import { visibleRows, itemDone, sectionProgress } from "@/lib/walkthroughAnswers";
import {
  isResidentSection, residentNames, residentState, rowItemsOf, findPersonRow, nextNudge, isResidentItem, isCaregiverFileItem, RESIDENT, CAREGIVER,
} from "@/lib/walkthroughResidents";

const SEG = { met: "#4ADE80", needs_attention: "#FBBF24", not_met: "#F87171", na: "#CBD5E1" };

/**
 * One section at a time (Option B, owner decision 2026-12-18).
 * Props: section ({ section, label, items }), number, answers, walkthroughId, api (the answer hook), next ({ n, label } or null),
 *   onBack() (to the map), onNext() (to the next section, or the map after the last one), mobile.
 * Pressing Next on a section that was started but not finished flashes "Everything else is met" once; a second press moves on.
 */
export default function SectionView({ section, number, answers, walkthroughId, api, formDates = null, next, onBack, onNext, mobile = false }) {
  const items = section.items;
  const residents = isResidentSection(items);
  const [nudge, setNudge] = useState(null);
  const [nudgedOnce, setNudgedOnce] = useState(false);
  const [openName, setOpenName] = useState(null);
  const [tick, setTick] = useState(null); // { item, name|null }
  const boxRef = useRef(null);
  const topRef = useRef(null);
  const p = sectionProgress(items, answers);
  const ordinary = items.filter((it) => !it.per_resident);
  const rowItems = rowItemsOf(items);
  const firstOpenId = ordinary.find((it) => !answers[it.id]?.status)?.id;
  const sectionDone = p.total > 0 && p.done === p.total;

  // Opening a section (from the map, or with Next) starts at its header, not wherever the last section was scrolled to
  // (overseer feedback 2026-12-22: Next landed at the bottom of the next section).
  useEffect(() => {
    const el = topRef.current;
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "start", behavior: "auto" });
  }, [section.section]);

  useEffect(() => {
    if (nudge === "section" && boxRef.current && typeof boxRef.current.scrollIntoView === "function") boxRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [nudge]);

  const pressNext = () => {
    const n = nextNudge(items, answers);
    if (n && !nudgedOnce) {
      setNudgedOnce(true);
      setNudge(n);
      if (n && typeof n === "object" && n.resident) setOpenName(`${n.kind || RESIDENT}:${n.resident}`);
      return;
    }
    onNext();
  };

  // Header progress: one segment per resident in a resident section, one per question otherwise.
  // Forms has two groups of people (Stage 4): residents' files and caregivers' files. Every other resident section has one.
  const hasRes = items.some(isResidentItem);
  const hasCare = items.some(isCaregiverFileItem);
  const people = residents
    ? [...(hasRes ? residentNames(items, answers).map((nm) => ({ nm, kind: RESIDENT })) : []),
      ...(hasCare ? residentNames(items, answers, CAREGIVER).map((nm) => ({ nm, kind: CAREGIVER })) : [])]
    : [];
  const states = people.map((x) => residentState(items, answers, x.nm, x.kind));
  const segs = residents
    ? states.map((st) => (st.done ? "#4ADE80" : st.started ? C.yellow : "rgba(255,255,255,.22)"))
    : items.map((it) => (it.per_resident ? (itemDone(it, answers) ? "#4ADE80" : "rgba(255,255,255,.22)") : SEG[answers[it.id]?.status] || "rgba(255,255,255,.22)"));
  const doneRes = states.filter((st) => st.done).length;
  const subline = residents ? `${doneRes} of ${people.length} ${hasCare ? "files" : "residents"} checked` : `${p.done} of ${p.total} answered`;
  const groupProps = { items, answers, walkthroughId, api, formDates, onTick: setTick, nudge: nudge === "section" ? null : nudge, openName, setOpenName };

  const tickAnswer = tick ? (tick.name ? findPersonRow(answers, tick.item.id, tick.name) || {} : answers[tick.item.id] || {}) : null;
  const tickPatch = (patch) => {
    if (!tick) return;
    if (tick.name) api.residentAnswer(tick.item.id, tick.name, patch);
    else api.change(tick.item.id, patch);
  };

  return (
    <div ref={topRef} className="space-y-3 scroll-mt-20" data-testid="wt-section" data-section={section.section}>
      <header className="rounded-2xl px-4 py-[14px] flex flex-col gap-[10px] text-white" style={{ background: C.navy }}>
        <button type="button" data-testid="wt-all-sections" onClick={onBack} className="self-start min-h-8 flex items-center gap-1 text-sm font-bold" style={{ color: C.navyText }}>
          <ChevronLeft className="h-[18px] w-[18px]" aria-hidden="true" />All sections
        </button>
        <div className="flex items-center gap-3">
          <span className="flex-none w-12 h-12 rounded-xl flex items-center justify-center text-[22px] font-extrabold" style={{ background: C.yellow, color: "#451A03" }}>{number}</span>
          <div className="flex-1 flex flex-col gap-0.5">
            <h2 className="m-0 text-[21px] leading-tight font-extrabold">{section.label}</h2>
            <span className="text-[13px]" style={{ color: C.navyText }}>{subline}</span>
          </div>
        </div>
        {segs.length > 0 && (
          <div className="flex gap-[3px]" aria-hidden="true">
            {segs.map((bg, i) => <span key={i} className="flex-1 h-2 rounded-[3px]" style={{ background: bg }} />)}
          </div>
        )}
      </header>

      {residents && !hasCare && <ResidentGroup {...groupProps} />}
      {residents && hasCare && (
        <div className="flex flex-col gap-4">
          {hasRes && (
            <ResidentGroup
              {...groupProps}
              title="Resident files"
              help="One file per resident who lives here today (from the CRM). Tap a name to check that file."
              tickHelp="Tick any form that is missing, out of date or worn (bent, torn, smudged)"
              allMetLabels={{ all: (n) => `All ${n} forms are in the binder`, rest: "Every other form is in the binder" }}
              countWords={["form", "forms"]}
              showHome={false}
            />
          )}
          <ResidentGroup
            {...groupProps}
            kind={CAREGIVER}
            testId="wt-caregivers"
            title="Caregiver files"
            help="Who is on shift today plus 2 picked at random from this home. Tap a name to check that file."
            emptyText="No caregivers are listed for today. Add a first name below for each file you check."
            addPlaceholder="Another caregiver? First name"
            tickHelp="Tick anything that is missing, out of date or worn"
            allMetLabels={{ all: (n) => `All ${n} items are in the file`, rest: "Everything else is in the file" }}
            countWords={["item", "items"]}
            homeTitle="Other paperwork"
          />
        </div>
      )}
      {!residents && (
        <div className="flex flex-col gap-3">
          {ordinary.length > 0 && (
            <div ref={boxRef} className="rounded-[14px] overflow-hidden" style={{ border: "1.5px solid #86EFAC" }}>
              <button
                type="button"
                data-testid="section-all-met"
                aria-pressed={sectionDone}
                onClick={() => { if (!sectionDone) api.markSectionMet(items); else if (typeof api.clearSectionMet === "function") api.clearSectionMet(items); }}
                className={`flex items-center gap-3 w-full min-h-[58px] px-3 py-2 text-left text-[17px] font-extrabold ${nudge === "section" && !sectionDone ? NUDGE_CLASS : ""}`}
                style={{ background: C.greenBg, color: C.greenDark }}
              >
                <TickBox tone={sectionDone ? "met" : null} />
                <span className="flex-1 flex flex-col gap-0.5">
                  <span>{p.done > 0 ? "Everything else is met" : "All met"}</span>
                  <span className="text-[13px] font-semibold" style={{ color: nudge === "section" && !sectionDone ? "#92400E" : "#166534" }}>
                    {nudge === "section" && !sectionDone ? "Still needed: tick this if the rest is fine" : sectionDone ? "Every question here is answered. Tap again to undo." : "Answers every open question below as Met"}
                  </span>
                </span>
              </button>
            </div>
          )}
          {ordinary.map((it, i) => (
            <QuestionCard
              key={it.id}
              item={it}
              answer={answers[it.id]}
              index={i + 1}
              total={ordinary.length}
              walkthroughId={walkthroughId}
              isNext={it.id === firstOpenId}
              onChange={(patch) => api.change(it.id, patch)}
            />
          ))}
        </div>
      )}

      {rowItems.map((it) => (
        <WalkthroughItemRow
          key={it.id}
          item={it}
          rows={visibleRows(answers, it.id)}
          walkthroughId={walkthroughId}
          onChangeRow={api.changeRowAnswer}
          onChangeName={api.changeName}
          onCommitName={api.commitRowName}
          onAddRow={() => api.addRow(it.id)}
          onRemoveRow={api.removeRowAt}
        />
      ))}

      <MapFooter mobile={mobile}>
        <button type="button" onClick={onBack} className="flex-1 min-h-[54px] rounded-xl border-2 font-extrabold text-[15px] flex items-center justify-center bg-white" style={{ borderColor: C.navySoft, color: C.navySoft }}>
          All sections
        </button>
        <button
          type="button"
          data-testid="wt-next"
          onClick={pressNext}
          className="flex-[1.5] min-h-[54px] rounded-xl text-white font-extrabold text-[15px] flex flex-col items-center justify-center leading-tight px-2"
          style={{ background: sectionDone ? C.green : C.navy }}
        >
          <span className="text-xs font-semibold" style={{ color: C.navyText }}>{next ? "Next" : "Last section"}</span>
          <span className="truncate max-w-full">{next ? `${next.n} · ${next.label}` : "Back to all sections"}</span>
        </button>
      </MapFooter>

      {tick && (
        <TickSheet
          who={tick.name || "Whole home"}
          item={tick.item}
          answer={tickAnswer}
          walkthroughId={walkthroughId}
          resident={!!tick.name}
          crmLine={crmLineFor(tick.item, tick.name, formDates, todayLA())}
          onPatch={tickPatch}
          onClose={() => setTick(null)}
        />
      )}
    </div>
  );
}
