import React, { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Loader2, ChevronDown, ChevronRight, ImageOff } from "lucide-react";
import { listForHome, getWalkthrough, overseerToday } from "@/lib/overseerPortalApi";
import { lateEntryLine } from "@/lib/checkoutReasons";
import { signedPhotoUrl, loadHomeOverseers } from "@/lib/overseerLeadershipWalkthroughApi";
import {
  rowHeading, rowCountsLine, indexOpenTasks, describeAnswers, summarizeAnswers, formatClock,
  PHOTO_FAILED_TEXT, OVERSEER_SOURCE_NOTE, filterAnswers, nextAnswerFilter,
} from "@/lib/overseerLeadershipWalkthroughLogic";
import { ROUTE_LABELS, NOT_AVAILABLE } from "@/lib/overseerWalkthroughLogic";

// Phone = below 768px (Tailwind max-md). Every tappable thing is at least 44px tall there; desktop classes are unchanged.
export const LEADERSHIP_TAP_44 = "max-md:min-h-[44px]";
export const LEADERSHIP_PHOTO_BOX = "h-24 w-24 max-md:h-28 max-md:w-28";

const STATUS_STYLE = {
  met: "bg-green-100 text-green-800 border-green-200",
  needs_attention: "bg-amber-100 text-amber-900 border-amber-200",
  not_met: "bg-red-100 text-red-800 border-red-200",
  na: "bg-muted text-muted-foreground",
};

/** One photo from the private bucket. Shows a plain fallback with a Retry button if the link or the image fails. */
export function LeadershipPhoto({ path, index }) {
  const [state, setState] = useState({ phase: "loading", url: null });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ phase: "loading", url: null });
    signedPhotoUrl(path).then((r) => { if (live) setState(r.ok ? { phase: "ready", url: r.url } : { phase: "failed", url: null }); });
    return () => { live = false; };
  }, [path, tries]);

  if (state.phase === "failed") {
    return (
      <div role="group" aria-label={`Photo ${index + 1} failed to load`} className={`${LEADERSHIP_PHOTO_BOX} rounded border border-dashed flex flex-col items-center justify-center gap-1 p-1 text-center`}>
        <ImageOff className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span className="text-[11px] leading-tight text-muted-foreground">{PHOTO_FAILED_TEXT}</span>
        <button type="button" onClick={() => setTries((n) => n + 1)} className={`text-xs underline ${LEADERSHIP_TAP_44}`}>Try again</button>
      </div>
    );
  }
  if (state.phase === "loading") {
    return <div className={`${LEADERSHIP_PHOTO_BOX} rounded border flex items-center justify-center`} aria-label={`Photo ${index + 1} loading`}><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>;
  }
  return (
    <a href={state.url} target="_blank" rel="noopener noreferrer" aria-label={`Open photo ${index + 1} full size`} className="block rounded">
      <img
        src={state.url}
        alt={`Walkthrough photo ${index + 1}`}
        className={`${LEADERSHIP_PHOTO_BOX} rounded border object-cover`}
        onError={() => setState({ phase: "failed", url: null })}
      />
    </a>
  );
}

function AnswerCard({ a }) {
  return (
    <div className={`rounded border p-2 text-sm space-y-1 ${a.urgent ? "border-red-300" : ""}`} data-testid="lw-answer">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{a.label}</span>
        <Badge variant="outline" className={STATUS_STYLE[a.status] || "bg-muted text-muted-foreground"}>{a.statusText}</Badge>
        {a.urgent && <Badge className="bg-red-600 text-white">Urgent</Badge>}
      </div>
      {a.residentLabel && <div className="text-muted-foreground">Resident or room: {a.residentLabel}</div>}
      {a.note && <div className="whitespace-pre-wrap">{a.note}</div>}
      {a.route && ROUTE_LABELS[a.route] && <div className="text-muted-foreground">Repair: {ROUTE_LABELS[a.route]}</div>}
      {a.task.kind !== "none" && (
        <div data-testid="lw-task" className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">Task:</span>
          <Badge variant="outline" className={a.task.kind === "open" ? "bg-amber-50 text-amber-900" : a.task.kind === "closed" ? "bg-green-50 text-green-800" : "bg-muted text-muted-foreground"}>{a.task.label}</Badge>
          {a.task.kind === "open" && a.task.dueDate && <span className="text-muted-foreground">Due {a.task.dueDate}</span>}
        </div>
      )}
      {a.photoPaths.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {a.photoPaths.map((p, i) => <LeadershipPhoto key={p} path={p} index={i} />)}
        </div>
      )}
    </div>
  );
}

/** A count chip that filters the answers below it. aria-pressed tells which one is on. */
function CountChip({ filterKey, current, onPick, className = "", variant = "outline", disabled = false, children }) {
  const on = current === filterKey && filterKey !== "all";
  return (
    <button
      type="button"
      data-testid={`lw-chip-${filterKey}`}
      aria-pressed={on}
      disabled={disabled}
      onClick={() => onPick(filterKey)}
      className={`rounded-md ${LEADERSHIP_TAP_44} disabled:cursor-default ${on ? "ring-2 ring-offset-1 ring-slate-900" : ""}`}
    >
      <Badge variant={variant} className={`${className} ${disabled ? "" : "cursor-pointer hover:opacity-80"}`}>{children}</Badge>
    </button>
  );
}

function WalkthroughDetail({ id, overseers }) {
  const [state, setState] = useState({ phase: "loading" });
  const [filter, setFilter] = useState("all");
  const listRef = useRef(null);
  const pick = (key) => {
    setFilter((cur) => nextAnswerFilter(cur, key));
    // Jump to the answers once the filtered list has drawn.
    setTimeout(() => { try { listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); } catch { /* old browser */ } }, 0);
  };
  const load = useCallback(async () => {
    setState({ phase: "loading" });
    const w = await getWalkthrough(id);
    if (!w?.ok) { setState({ phase: "error", error: w?.error || NOT_AVAILABLE }); return; }
    // Fresh open/closed status of the linked tasks. One call per opened walkthrough, for the walkthrough's own home.
    const today = await overseerToday(w.walkthrough?.facility_id || null);
    setState({ phase: "ready", wt: w.walkthrough, answers: w.answers || [], late: w.entered_after_checkout || null, openIndex: indexOpenTasks(today) });
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (state.phase === "loading") return <div className="p-3 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;
  if (state.phase === "error") {
    return (
      <div className="p-3 text-sm space-y-2">
        <p className="text-muted-foreground">{state.error}</p>
        <button type="button" onClick={load} className={`underline ${LEADERSHIP_TAP_44}`}>Try again</button>
      </div>
    );
  }
  const described = describeAnswers(state.answers, state.openIndex);
  const s = summarizeAnswers(described);
  const arrival = formatClock(state.wt?.arrival_at);
  const departure = formatClock(state.wt?.departure_at);
  return (
    <div className="p-2 space-y-3" data-testid="lw-detail">
      <div className="text-sm space-y-0.5">
        <div><span className="text-muted-foreground">Overseer: </span>{overseers.length ? overseers.join(", ") : "Not found for this home"}</div>
        <div className="text-xs text-muted-foreground">{OVERSEER_SOURCE_NOTE}</div>
        {(arrival || departure) && <div><span className="text-muted-foreground">Visit: </span>{arrival || "-"} to {departure || "-"} (Pacific)</div>}
      </div>
      {lateEntryLine(state.late) && (
        <p data-testid="lw-late-entry" className="rounded-md border border-amber-400 bg-amber-50 p-2 text-sm text-amber-900">{lateEntryLine(state.late)}</p>
      )}
      <div className="flex flex-wrap gap-2 text-xs" data-testid="lw-chips">
        <CountChip filterKey="all" current={filter} onPick={pick}>{s.total} answers</CountChip>
        <CountChip filterKey="met" current={filter} onPick={pick} className={STATUS_STYLE.met} disabled={!s.met}>Met {s.met}</CountChip>
        <CountChip filterKey="needs_attention" current={filter} onPick={pick} className={STATUS_STYLE.needs_attention} disabled={!s.needsAttention}>Needs attention {s.needsAttention}</CountChip>
        <CountChip filterKey="not_met" current={filter} onPick={pick} className={STATUS_STYLE.not_met} disabled={!s.notMet}>Not met {s.notMet}</CountChip>
        {s.urgent > 0 && <CountChip filterKey="urgent" current={filter} onPick={pick} variant="default" className="bg-red-600 text-white">Urgent {s.urgent}</CountChip>}
        <CountChip filterKey="tasks" current={filter} onPick={pick} disabled={!s.tasks}>Tasks {s.tasks} ({s.openTasks} open)</CountChip>
      </div>
      {described.length === 0 && <p className="text-sm text-muted-foreground">No answers were recorded.</p>}
      <div ref={listRef} className="space-y-2 scroll-mt-4" data-testid="lw-answers">
        {filter !== "all" && (
          <p className="text-xs text-muted-foreground" data-testid="lw-filter-note">
            Showing {filterAnswers(described, filter).length} of {described.length} answers.{" "}
            <button type="button" className={`underline ${LEADERSHIP_TAP_44}`} onClick={() => setFilter("all")}>Show all</button>
          </p>
        )}
        {filterAnswers(described, filter).map((a) => <AnswerCard key={a.id} a={a} />)}
      </div>
    </div>
  );
}

/** Leadership-only list of a home's past (non-practice) walkthroughs. Tap a row to open it. Read-only. Props: { facilityId } */
export default function LeadershipWalkthroughs({ facilityId = null }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState(null);
  const [overseers, setOverseers] = useState([]);

  useEffect(() => {
    let live = true;
    setRows(null); setError(""); setOpenId(null);
    if (!facilityId) { setRows([]); return () => { live = false; }; }
    listForHome(facilityId, 20).then((r) => {
      if (!live) return;
      if (r?.ok) setRows(r.walkthroughs || []); else { setError(r?.error || NOT_AVAILABLE); setRows([]); }
    });
    loadHomeOverseers(facilityId).then((r) => { if (live) setOverseers(r.names || []); });
    return () => { live = false; };
  }, [facilityId]);

  if (!facilityId) return <p className="text-sm text-muted-foreground">Open a home to see its walkthroughs.</p>;
  if (rows === null) return <div className="p-3 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;
  return (
    <div className="space-y-2" data-testid="leadership-walkthroughs">
      <h3 className="font-semibold text-sm">Walkthroughs</h3>
      {error && <p className="text-sm text-muted-foreground">{error}</p>}
      {!error && rows.length === 0 && <p className="text-sm text-muted-foreground">No walkthroughs have been started for this home yet.</p>}
      {rows.map((w) => {
        const open = openId === w.id;
        const Chevron = open ? ChevronDown : ChevronRight;
        return (
          <div key={w.id} className="rounded border">
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpenId(open ? null : w.id)}
              className={`w-full flex items-center gap-2 p-2 text-left text-sm ${LEADERSHIP_TAP_44}`}
            >
              <Chevron className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="flex-1 min-w-0">
                <span className="block font-medium">{rowHeading(w)}</span>
                <span className="block text-xs text-muted-foreground">{rowCountsLine(w.counts)}</span>
              </span>
            </button>
            {open && <div className="border-t"><WalkthroughDetail id={w.id} overseers={overseers} /></div>}
          </div>
        );
      })}
    </div>
  );
}
