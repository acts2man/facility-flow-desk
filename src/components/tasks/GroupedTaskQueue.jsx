// My Queue body: Next up strip, search, filter chips, a Grouped / Flat switch, priority sections and an optional Finished list.
// It fetches nothing and decides nothing about who sees what: it is handed the rows the Tasks screen already loaded and
// permission-filtered (`tasks`, and `finishedTasks` picked from that same list), and a `renderCard` that draws each row exactly as
// the screen always has (so every action button keeps its existing wiring). All rules live in src/lib/taskQueueGrouping.js.
import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  FILTER_CHIPS, SECTION_LABELS, STARTS_EXPANDED, COLLAPSE_AFTER,
  applyFilters, groupQueue, nextUp, visibleCount, normalizePriority,
  readQueueView, writeQueueView,
  defaultIsOverdue,
} from "@/lib/taskQueueGrouping";
import { todayLA } from "@/lib/dateLA";

const PRIORITY_DOT = { high: "bg-red-500", normal: "bg-blue-500", low: "bg-slate-400" };
const SECTION_TONE = { overdue: "text-red-700", high: "text-red-700", normal: "text-foreground", low: "text-muted-foreground" };

function CompactRow({ task, onOpen, right = undefined, overdue = false }) {
  return (
    <button
      type="button"
      onClick={() => onOpen?.(task.id)}
      className="w-full text-left flex items-center gap-2 rounded-md border bg-card px-3 py-2 hover:bg-muted/50 min-w-0"
    >
      <span className={`w-2 h-2 rounded-full flex-shrink-0 ${PRIORITY_DOT[normalizePriority(task.priority)]}`} aria-hidden="true" />
      <span className="flex-1 min-w-0 truncate text-sm font-medium">{task.title}</span>
      <span className={`text-xs flex-shrink-0 ${overdue ? "text-red-600 font-medium" : "text-muted-foreground"}`}>
        {right ?? (task.due_date ? `Due ${task.due_date}` : "No date")}
      </span>
    </button>
  );
}

export default function GroupedTaskQueue({
  tasks, finishedTasks = [], userId, renderCard, onOpen, focusTaskId = null,
  isOverdue = defaultIsOverdue,
}) {
  const [view, setView] = useState(() => readQueueView(userId));
  const [search, setSearch] = useState("");
  const [chips, setChips] = useState([]);
  const [showFinished, setShowFinished] = useState(false);
  // Per-section overrides of the starting state: folded (whole section) and "all rows" (past the first five).
  const [folded, setFolded] = useState({});
  const [allRows, setAllRows] = useState({});

  const chooseView = (v) => { setView(v); writeQueueView(userId, v); };
  const toggleChip = (id) => setChips((cur) => (cur.includes(id) ? cur.filter((c) => c !== id) : [...cur, id]));

  const today = todayLA();
  const filtersOn = chips.length > 0 || search.trim() !== "";
  const open = useMemo(() => applyFilters(tasks, { chips, search, today }), [tasks, chips, search, today]);
  const finished = useMemo(
    () => (showFinished ? applyFilters(finishedTasks, { chips, search, today }) : []),
    [showFinished, finishedTasks, chips, search, today],
  );
  const sections = useMemo(() => groupQueue(open, { isOverdue }), [open, isOverdue]);
  const top = useMemo(() => nextUp(open, { isOverdue }), [open, isOverdue]);
  const [finishedAll, setFinishedAll] = useState(false);

  const clearFilters = () => { setChips([]); setSearch(""); };

  return (
    <div className="space-y-3" data-testid="queue-body">
      {/* Controls. Stacked on a phone; the chips and switches wrap rather than scroll sideways. */}
      <div className="space-y-2">
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" aria-hidden="true" />
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search my tasks"
            aria-label="Search my tasks"
            className="h-10 pl-9"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Queue layout" className="inline-flex rounded-md border overflow-hidden">
            {[["grouped", "Grouped"], ["flat", "Flat"]].map(([v, label]) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => chooseView(v)}
                className={`px-3 h-9 text-sm ${view === v ? "bg-primary text-primary-foreground" : "bg-background hover:bg-muted"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="inline-flex items-center gap-2 text-sm cursor-pointer min-h-9">
            <input
              type="checkbox"
              className="w-4 h-4"
              checked={showFinished}
              onChange={(e) => setShowFinished(e.target.checked)}
            />
            Show finished{finishedTasks.length > 0 ? ` (${finishedTasks.length})` : ""}
          </label>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filters">
          {FILTER_CHIPS.map((c) => {
            const on = chips.includes(c.id);
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggleChip(c.id)}
                className={`px-3 h-9 rounded-full border text-sm ${on ? "bg-primary text-primary-foreground border-primary" : "bg-background hover:bg-muted"}`}
              >
                {c.label}
              </button>
            );
          })}
        </div>
      </div>

      {open.length === 0 && finished.length === 0 && (
        <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          {filtersOn ? "No tasks match these filters." : "Nothing in your queue."}
          {filtersOn && (
            <>
              {" "}
              <button type="button" onClick={clearFilters} className="underline text-foreground">Clear filters</button>
            </>
          )}
        </div>
      )}

      {view === "grouped" && top.length > 0 && (
        <section aria-label="Next up" className="rounded-lg border bg-muted/30 p-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Next up</h3>
          <div className="grid gap-2 sm:grid-cols-3">
            {top.map((t) => (
              <CompactRow key={t.id} task={t} onOpen={onOpen} overdue={isOverdue(t)} />
            ))}
          </div>
        </section>
      )}

      {view === "flat" && open.length > 0 && (
        <div className="space-y-3" data-testid="flat-list">
          {open.map((t) => <React.Fragment key={t.id}>{renderCard(t)}</React.Fragment>)}
        </div>
      )}

      {view === "grouped" && sections.map((g) => {
        const holdsFocus = !!focusTaskId && g.tasks.some((t) => t.id === focusTaskId);
        const isFolded = holdsFocus ? false : (folded[g.key] ?? false);
        const expanded = holdsFocus || (allRows[g.key] ?? STARTS_EXPANDED[g.key]);
        const shown = isFolded ? 0 : visibleCount(g.tasks.length, expanded);
        const hidden = g.tasks.length - shown;
        return (
          <section key={g.key} aria-label={`${g.label} tasks`} data-testid={`section-${g.key}`}>
            <button
              type="button"
              aria-expanded={!isFolded}
              onClick={() => setFolded((f) => ({ ...f, [g.key]: !isFolded }))}
              className={`w-full flex items-center gap-2 py-1 text-left font-semibold ${SECTION_TONE[g.key]}`}
            >
              {isFolded ? <ChevronRight className="w-4 h-4" aria-hidden="true" /> : <ChevronDown className="w-4 h-4" aria-hidden="true" />}
              <span>{SECTION_LABELS[g.key]}</span>
              <span className="text-sm font-normal text-muted-foreground" data-testid={`count-${g.key}`}>({g.tasks.length})</span>
            </button>
            {!isFolded && (
              <div className="space-y-3 mt-1">
                {g.tasks.slice(0, shown).map((t) => <React.Fragment key={t.id}>{renderCard(t)}</React.Fragment>)}
                {hidden > 0 && (
                  <button
                    type="button"
                    onClick={() => setAllRows((a) => ({ ...a, [g.key]: true }))}
                    className="text-sm underline text-muted-foreground hover:text-foreground min-h-9"
                  >
                    Show {hidden} more
                  </button>
                )}
                {hidden === 0 && expanded && g.tasks.length > COLLAPSE_AFTER && !holdsFocus && (
                  <button
                    type="button"
                    onClick={() => setAllRows((a) => ({ ...a, [g.key]: false }))}
                    className="text-sm underline text-muted-foreground hover:text-foreground min-h-9"
                  >
                    Show fewer
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })}

      {showFinished && (
        <section aria-label="Finished tasks" data-testid="section-finished">
          <h3 className="py-1 font-semibold text-muted-foreground">
            Finished <span className="text-sm font-normal" data-testid="count-finished">({finished.length})</span>
          </h3>
          {finished.length === 0 ? (
            <p className="text-sm text-muted-foreground">No finished tasks{filtersOn ? " match these filters" : ""}.</p>
          ) : (
            <div className="space-y-2">
              {(finishedAll ? finished : finished.slice(0, COLLAPSE_AFTER)).map((t) => (
                <CompactRow
                  key={t.id}
                  task={t}
                  onOpen={onOpen}
                  right={t.status === "cancelled" ? "Cancelled" : "Done"}
                />
              ))}
              {finished.length > COLLAPSE_AFTER && (
                <button
                  type="button"
                  onClick={() => setFinishedAll((v) => !v)}
                  className="text-sm underline text-muted-foreground hover:text-foreground min-h-9"
                >
                  {finishedAll ? "Show fewer" : `Show ${finished.length - COLLAPSE_AFTER} more`}
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
