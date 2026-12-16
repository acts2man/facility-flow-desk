import React, { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { CheckCircle2, AlertTriangle, X, ListChecks, Check, SearchX, History } from "lucide-react";
import WorklistSection from "./WorklistSection";
import WorklistRow from "./WorklistRow";
import WorklistBatchRow from "./WorklistBatchRow";
import WorklistGroupRow from "./WorklistGroupRow";
import WorklistFilterBar from "./WorklistFilterBar";
import MastercareRollup, { MC_SCOPES } from "./MastercareRollup";
import BulkCollectionsUpdateDialog from "./BulkCollectionsUpdateDialog";
import SendReminderDialog from "./SendReminderDialog";
import SendGroupReminderDialog from "./SendGroupReminderDialog";
import LogContactDialog from "./LogContactDialog";
import AddPTPDialog from "./AddPTPDialog";
import RecordArrangementDialog from "./RecordArrangementDialog";
import CloseItemsDialog from "./CloseItemsDialog";
import DayReviewDialog, { fetchCollectorDay } from "./DayReviewDialog";
import { myDayLine } from "@/lib/collectorReport";
import { SECTION_ORDER, SECTION_META, sumAmount, CARRY_STALE_DAYS } from "@/lib/collectionsWorklist";
import { sortGroups, DEFAULT_GROUP_SORT } from "@/lib/collectionsGroups";
import {
  VIEW_GROUPED, VIEW_FLAT, HAS_EMAIL_ANY, EMPTY_FILTERS,
  readViewState, writeViewState, hasActiveFilters, removeFilter,
  filterOptions, groupMatchesFilters, itemMatchesFilters, filterSections,
} from "@/lib/collectionsFilters";

/**
 * TodayWorklist — the Collections tab's default view.
 *
 * IT RENDERS WHAT THE DATABASE PUT ON THE LIST, AND NOTHING ELSE.
 * Every row is one `collections_worklist_item` for today, written by
 * `build_collections_worklist()`. This component does not decide what appears,
 * does not re-score anything, and has no client-side fallback: if the sweep
 * wrote no rows for today, it says "You're done for the day."
 *
 * TWO VIEWS OVER THE SAME ROWS
 *   Group by recipient (default) — one parent row per RECIPIENT, from
 *     `get_collections_worklist_groups()`. Collections work is done per
 *     recipient, not per resident: ASC has four residents across four LLCs and
 *     gets one conversation; a private-pay contact can receive six invoices in
 *     one morning. Expanding a group reveals the same per-case rows, unchanged.
 *   Flat list — the sweep's own sections, in its priority order:
 *     broken_promise → overdue → due_now → due_soon → mastercare → remittance.
 * The choice, the sort and every filter live in the query string, so a refresh
 * or a shared link reproduces the view.
 *
 * FILTERS NEVER MOVE THE PROGRESS DENOMINATOR.
 * The bar always counts every open item the sweep wrote for today. Filtering is
 * reported separately as "showing 12 of 54". If a filter could shrink the
 * denominator, an accountant could hide work and read 100% with the day half
 * done.
 *
 * PROGRESS IS COMPLETION, NOT DISAPPEARANCE
 * Each row carries a Done control that writes `status='done'` on that worklist
 * row. Completed rows move to a "Completed today" band rather than vanishing, so
 * a mis-click is reversible and the count is auditable. A group reads done when
 * every one of its children is done. Logging a contact, sending a reminder and
 * applying a bulk update all close out the rows they answered.
 *
 * SELECTION IS ONE MODEL FOR EVERYTHING
 * One Set of worklist row ids, shared by individual rows, section select-all,
 * group headers and MasterCare group checkboxes. Any non-empty selection raises
 * the same action bar and the SAME bulk dialog — there is no second path. Only
 * rows carrying a collection case can be selected: the bulk update writes a
 * collection_effort, which needs one.
 */

function fmtLong(iso) {
  try { return format(parseISO(iso), "EEEE, MMMM d, yyyy"); } catch { return iso; }
}

const money = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function TodayWorklist({
  today,
  items = [],
  sections,
  progress,
  completedItems = [],
  deferredItems = [],
  hasRowsToday,
  llcByCode,
  facilityMap,
  cadenceConfigured,
  isMastercareDay,
  // Recipient grouping
  groups = [],
  groupByItemId = {},
  ungroupedItems = [],
  groupDuplicatesDropped = 0,
  groupsError,
  markDone,
  closeWithReason,
  markOpen,
  markDoneForCases,
  completionError,
  onViewAllCases,
}) {
  const {
    broken_promise: brokenPromise = [],
    overdue = [],
    due_now: dueNow = [],
    due_soon: dueSoon = [],
    mastercare = [],
    remittance = [],
    other = [],
  } = sections;

  // ── View state, in the URL ───────────────────────────────────────────────
  const [searchParams, setSearchParams] = useSearchParams();
  const { view, sort, filters } = useMemo(
    () => readViewState(searchParams, DEFAULT_GROUP_SORT),
    [searchParams]
  );
  const applyViewState = useCallback(
    (patch) => {
      const next = writeViewState(
        searchParams,
        { view, sort, filters, ...patch },
        DEFAULT_GROUP_SORT
      );
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams, view, sort, filters]
  );
  const setView = (v) => applyViewState({ view: v });
  const setSort = (s) => applyViewState({ sort: s });
  const setFilters = (f) => applyViewState({ filters: f });
  const clearFilters = () => applyViewState({ filters: EMPTY_FILTERS });
  const dropFilter = (field, value) => applyViewState({ filters: removeFilter(filters, field, value) });

  const bySection = useMemo(
    () => ({
      broken_promise: brokenPromise,
      overdue,
      due_now: dueNow,
      due_soon: dueSoon,
      mastercare,
      remittance,
    }),
    [brokenPromise, overdue, dueNow, dueSoon, mastercare, remittance]
  );

  const [openSections, setOpenSections] = useState(() => {
    const busy = progress.remaining > 0;
    return {
      // Every section the sweep can write, open while there is work left. A
      // section missing from this map would render permanently collapsed.
      ...Object.fromEntries(SECTION_ORDER.map((k) => [k, busy])),
      other: true,
      ungrouped: true,
      completed: false,
    };
  });
  const [expandedIds, setExpandedIds] = useState(() => new Set());
  const [expandedGroupIds, setExpandedGroupIds] = useState(() => new Set());
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [mcScope, setMcScope] = useState("llc");
  const anchorRef = useRef(null);

  // Dialog state. `bulkOpen` is used for both the action-bar apply AND a single
  // row's "Set follow-up" — same component, same required fields.
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkItems, setBulkItems] = useState([]);
  const [bulkScopeLabel, setBulkScopeLabel] = useState("");
  const [activeItem, setActiveItem] = useState(null);
  const [logContactOpen, setLogContactOpen] = useState(false);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [ptpOpen, setPtpOpen] = useState(false);
  const [arrangementOpen, setArrangementOpen] = useState(false);
  const [groupEmailOpen, setGroupEmailOpen] = useState(false);
  const [activeGroup, setActiveGroup] = useState(null);

  const allOpenItems = useMemo(() => items.filter((i) => i.status === "open"), [items]);
  const itemById = useMemo(
    () => Object.fromEntries(items.map((i) => [i.id, i])),
    [items]
  );

  // ── Filtering ────────────────────────────────────────────────────────────
  const filterCtx = useMemo(() => ({ llcByCode, groupByItemId }), [llcByCode, groupByItemId]);
  const options = useMemo(
    () => filterOptions({ groups, items: ungroupedItems, llcByCode }),
    [groups, ungroupedItems, llcByCode]
  );
  const filtersActive = hasActiveFilters(filters);

  const visibleGroups = useMemo(
    () => sortGroups(groups.filter((g) => groupMatchesFilters(g, filters)), sort),
    [groups, filters, sort]
  );
  const visibleUngrouped = useMemo(
    () => ungroupedItems.filter((i) => itemMatchesFilters(i, filters, filterCtx)),
    [ungroupedItems, filters, filterCtx]
  );
  const filteredSections = useMemo(
    () => filterSections(bySection, filters, filterCtx),
    [bySection, filters, filterCtx]
  );
  const filteredOther = useMemo(
    () => other.filter((i) => itemMatchesFilters(i, filters, filterCtx)),
    [other, filters, filterCtx]
  );

  // "Showing X of Y" counts OPEN ITEMS in both views, so the number means the
  // same thing whichever view is on. Y is the day's open work, never filtered.
  const totalOpenCount = allOpenItems.length;
  const shownCount = useMemo(() => {
    if (view === VIEW_GROUPED) {
      return (
        visibleGroups.reduce((s, g) => s + g.openCount, 0) +
        visibleUngrouped.filter((i) => i.status === "open").length
      );
    }
    return (
      Object.values(filteredSections).reduce((s, list) => s + list.length, 0) + filteredOther.length
    );
  }, [view, visibleGroups, visibleUngrouped, filteredSections, filteredOther]);

  // A completed item stays inside its group in grouped view (that is what makes
  // "3 of 5 done" and a fully-done group possible), so the "Completed today"
  // band must not render it a second time.
  const completedElsewhere = useMemo(() => {
    if (view !== VIEW_GROUPED) return completedItems;
    return completedItems.filter((i) => !groupByItemId[i.id]);
  }, [view, completedItems, groupByItemId]);

  // An explicit has-email filter hides ungrouped work, which belongs to no
  // recipient and therefore has no email either way. Say so rather than let the
  // count silently shrink.
  const emailFilterHidesUngrouped =
    filters.hasEmail === HAS_EMAIL_ANY
      ? 0
      : ungroupedItems.filter((i) => i.status === "open").length;

  // ── Completion ───────────────────────────────────────────────────────────
  // Done closes an item only when an attempt was logged on that account today
  // (or a batch row). Anything else comes back and opens "Close items", where
  // the collector logs what she did or says why nothing was needed.
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeItems, setCloseItems] = useState([]);

  // "My day": the collector's own counts for today, and the end-of-day review
  // that opens by itself the moment the list is cleared (once per day).
  const dayQ = useQuery({
    queryKey: ["collector-day", today],
    queryFn: () => fetchCollectorDay(today),
    retry: false,
    staleTime: 60_000,
  });
  const [reviewOpen, setReviewOpen] = useState(false);
  const wasClear = useRef(null);
  const remainingNow = progress.remaining;
  const totalNow = progress.total;
  useEffect(() => {
    const clear = totalNow > 0 && remainingNow === 0;
    if (wasClear.current === false && clear) {
      const key = `collections-day-review-shown:${today}`;
      try {
        if (!window.localStorage.getItem(key)) {
          window.localStorage.setItem(key, "1");
          setReviewOpen(true);
        }
      } catch {
        setReviewOpen(true);
      }
    }
    wasClear.current = clear;
  }, [remainingNow, totalNow, today]);
  const itemByRowId = useMemo(() => {
    const m = new Map();
    for (const i of items) if (i?.rowId) m.set(i.rowId, i);
    return m;
  }, [items]);
  const requestDone = useCallback(
    async (rowIds) => {
      const res = await markDone(rowIds);
      const need = (res?.needsAttempt || []).map((id) => itemByRowId.get(id)).filter(Boolean);
      if (need.length > 0) {
        setCloseItems(need);
        setCloseOpen(true);
      }
      return res;
    },
    [markDone, itemByRowId]
  );

  const toggleDone = useCallback(
    (item) => {
      if (item.isDone) return markOpen([item.rowId]);
      return requestDone([item.rowId]);
    },
    [requestDone, markOpen]
  );
  const markItemDone = useCallback((item) => requestDone([item.rowId]), [requestDone]);

  const markSectionDone = useCallback(
    (list) => requestDone(list.filter((i) => !i.isDone).map((i) => i.rowId)),
    [requestDone]
  );

  const toggleGroupDone = useCallback(
    (group) => {
      if (group.allDone) return markOpen(group.itemIds);
      return requestDone(group.items.filter((i) => !i.isDone).map((i) => i.rowId));
    },
    [requestDone, markOpen]
  );

  // ── Selection ────────────────────────────────────────────────────────────
  // Flat render order — the basis for shift-click ranges. In grouped view that
  // is the order the groups are rendered in, so a range still reads the way the
  // screen does.
  const orderedIds = useMemo(() => {
    if (view === VIEW_GROUPED) {
      return [
        ...visibleGroups.flatMap((g) => g.items.map((i) => i.id)),
        ...visibleUngrouped.map((i) => i.id),
      ];
    }
    return [
      ...SECTION_ORDER.flatMap((k) => (filteredSections[k] || []).map((i) => i.id)),
      ...filteredOther.map((i) => i.id),
    ];
  }, [view, visibleGroups, visibleUngrouped, filteredSections, filteredOther]);

  const toggleSelect = useCallback(
    (id, event) => {
      // Shift-click extends the selection from the last row clicked to this one,
      // across group and section boundaries — `orderedIds` is the flat render
      // order of every row on screen. A range only ever ADDS, which is what
      // makes "click the first, shift-click the last" behave like a file list.
      if (event?.shiftKey && anchorRef.current && anchorRef.current !== id) {
        const a = orderedIds.indexOf(anchorRef.current);
        const b = orderedIds.indexOf(id);
        if (a !== -1 && b !== -1) {
          const [from, to] = a < b ? [a, b] : [b, a];
          setSelectedIds((prev) => {
            const next = new Set(prev);
            for (let i = from; i <= to; i += 1) {
              if (itemById[orderedIds[i]]?.caseId) next.add(orderedIds[i]);
            }
            return next;
          });
          anchorRef.current = id;
          return;
        }
      }
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else if (itemById[id]?.caseId) next.add(id);
        return next;
      });
      anchorRef.current = id;
    },
    [orderedIds, itemById]
  );

  const selectMany = useCallback(
    (ids, on) => {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) {
          if (on) {
            if (itemById[id]?.caseId) next.add(id);
          } else next.delete(id);
        }
        return next;
      });
    },
    [itemById]
  );

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const toggleExpand = useCallback((id) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleGroupExpand = useCallback((id) => {
    setExpandedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectedItems = useMemo(
    () => orderedIds.filter((id) => selectedIds.has(id)).map((id) => itemById[id]).filter(Boolean),
    [orderedIds, selectedIds, itemById]
  );

  // A truthful description of what the selection covers, for the dialog's
  // read-only scope box.
  const selectionScopeLabel = useMemo(() => {
    if (view === VIEW_GROUPED) {
      const touched = visibleGroups.filter((g) => g.itemIds.some((id) => selectedIds.has(id)));
      if (touched.length === 0) return "";
      if (touched.length === 1) return touched[0].label;
      return `${touched.length} recipients`;
    }
    const parts = [];
    for (const key of SECTION_ORDER) {
      const n = (filteredSections[key] || []).filter((i) => selectedIds.has(i.id)).length;
      if (!n) continue;
      if (key === "mastercare") {
        const scopeLabel = MC_SCOPES.find((s) => s.value === mcScope)?.label || "";
        parts.push(`${n} MasterCare (${scopeLabel.toLowerCase()})`);
      } else {
        parts.push(`${n} ${SECTION_META[key].title.toLowerCase()}`);
      }
    }
    return parts.join(" · ");
  }, [view, visibleGroups, filteredSections, selectedIds, mcScope]);

  // ── Actions ──────────────────────────────────────────────────────────────
  const handleRowAction = useCallback((action, item) => {
    setActiveItem(item);
    if (action === "log_call") setLogContactOpen(true);
    else if (action === "send_reminder") setReminderOpen(true);
    else if (action === "ptp") setPtpOpen(true);
    // Recording an arrangement is NOT a contact, so it does not close the row
    // out — the sweep will stop raising the case from tomorrow, and nothing here
    // writes a collection_effort to credit somebody for an agreement.
    else if (action === "arrangement") setArrangementOpen(true);
    else if (action === "follow_up") {
      // Deliberately the SAME dialog the action bar opens. A one-case defer has
      // to carry a date, who told us, and what they said, exactly like a batch.
      setBulkItems([item]);
      setBulkScopeLabel("this case");
      setBulkOpen(true);
    }
  }, []);

  const openBulkForSelection = useCallback(() => {
    setBulkItems(selectedItems);
    setBulkScopeLabel(selectionScopeLabel);
    setBulkOpen(true);
  }, [selectedItems, selectionScopeLabel]);

  const openGroupEmail = useCallback((group) => {
    setActiveGroup(group);
    setGroupEmailOpen(true);
  }, []);

  const sectionSelectAll = (list) => (on) =>
    selectMany(list.filter((i) => i.caseId).map((i) => i.id), on);
  const selectionState = (list) => {
    const selectable = list.filter((i) => i.caseId);
    const n = selectable.filter((i) => selectedIds.has(i.id)).length;
    return {
      allSelected: n > 0 && n === selectable.length,
      someSelected: n > 0 && n < selectable.length,
    };
  };

  const renderItem = (item) =>
    item.isBatch ? (
      <WorklistBatchRow
        key={item.id}
        item={item}
        workDate={today}
        onToggleDone={toggleDone}
        onMarkDone={markItemDone}
      />
    ) : (
      <WorklistRow
        key={item.id}
        item={item}
        selected={selectedIds.has(item.id)}
        expanded={expandedIds.has(item.id)}
        onToggleSelect={toggleSelect}
        onToggleExpand={toggleExpand}
        onAction={handleRowAction}
        onToggleDone={toggleDone}
        today={today}
      />
    );

  const allClear = progress.remaining === 0;

  const sectionHeader = (key, list) => {
    const meta = SECTION_META[key];
    return (
      <WorklistSection
        key={key}
        title={meta.title}
        description={key === "mastercare" && isMastercareDay ? "weekly batch day" : meta.description}
        count={list.length}
        countTone={meta.tone}
        emphasis={meta.emphasis}
        note={meta.note}
        amount={sumAmount(list)}
        muted={key === "mastercare" && !isMastercareDay}
        open={openSections[key]}
        onToggle={() => setOpenSections((s) => ({ ...s, [key]: !s[key] }))}
        onSelectAll={list.some((i) => i.caseId) ? sectionSelectAll(list) : undefined}
        onMarkAllDone={() => markSectionDone(list)}
        {...selectionState(list)}
      >
        {key === "mastercare" ? (
          <MastercareRollup
            items={list}
            scope={mcScope}
            onScopeChange={setMcScope}
            llcByCode={llcByCode}
            facilityMap={facilityMap}
            today={today}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
            onSelectMany={selectMany}
            expandedIds={expandedIds}
            onToggleExpand={toggleExpand}
            onAction={handleRowAction}
            onToggleDone={toggleDone}
          />
        ) : (
          list.map(renderItem)
        )}
      </WorklistSection>
    );
  };

  return (
    <div className="space-y-4 pb-24">
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="rounded-md border p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Today in collections</h2>
            <p className="text-xs text-muted-foreground mt-0.5">{fmtLong(today)}</p>
            {dayQ.data && (
              <p className="text-xs mt-1">
                <span className="font-medium">My day:</span> {myDayLine(dayQ.data)}
                {" · "}
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={() => setReviewOpen(true)}
                >
                  Review my day
                </button>
              </p>
            )}
          </div>
          <div className="text-right">
            <p className={`text-2xl font-bold ${allClear ? "text-emerald-600" : ""}`}>
              {progress.remaining}
            </p>
            <p className="text-[11px] text-muted-foreground uppercase tracking-wide">
              left to work
            </p>
          </div>
        </div>

        {/* The bar counts the whole day, never the filtered view.
            "N of 54 done" means 54 things need answering today: everything the
            sweep raised this morning PLUS everything carried forward from a
            previous day, which the carry-forward writes as ordinary rows dated
            today. Carried work is the OLDEST work on the list — counting it out
            would make the day look smaller the longer it went ignored. Only
            `deferred` rows, stood down on purpose, are outside the number. */}
        <div className="mt-3 space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">
              {progress.doneCount} of {progress.total} done
              {progress.carriedCount > 0 ? ` · ${progress.carriedCount} carried over` : ""}
              {progress.deferredCount > 0 ? ` · ${progress.deferredCount} deferred` : ""}
            </span>
            <span className="text-muted-foreground">{progress.pct}%</span>
          </div>
          <Progress value={progress.pct} className="h-2" />
          {progress.staleRemaining > 0 && (
            <p className="flex items-center gap-1.5 text-[11px] text-amber-800">
              <History className="w-3 h-3 shrink-0" aria-hidden="true" />
              {progress.staleRemaining} item{progress.staleRemaining === 1 ? " has" : "s have"} now
              been carried forward {CARRY_STALE_DAYS} mornings or more without being worked.
            </p>
          )}
          {filtersActive && (
            <p className="text-[11px] text-muted-foreground">
              Filters change what is listed below, never this bar — it always counts the whole day.
            </p>
          )}
        </div>

        {completionError && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              Could not save a completion: {completionError.message || String(completionError)}. The
              rows below are still open.
            </span>
          </div>
        )}

        {groupsError && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              Recipient grouping could not load ({groupsError.message || String(groupsError)}). The
              flat list below is unaffected.
            </span>
          </div>
        )}

        {groupDuplicatesDropped > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              {groupDuplicatesDropped} recipient group{groupDuplicatesDropped === 1 ? " was" : "s were"}{" "}
              merged away because the same item appeared in more than one — a resident with two live
              billing profiles for one payer. Each item is shown once, under the recipient that has an
              email on file. Deduplicating those billing profiles will clear this.
            </span>
          </div>
        )}

        {!cadenceConfigured && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              No collections cadence is readable for your role, so track names fall back to their
              raw keys. The list itself is unaffected — it is built in the database.
            </span>
          </div>
        )}
      </div>

      {/* ── All clear ──────────────────────────────────────────────────────── */}
      {allClear && (
        <div className="rounded-md border border-dashed p-10 text-center">
          <CheckCircle2 className="w-10 h-10 text-emerald-500/60 mx-auto mb-3" />
          <p className="text-base font-semibold">You&apos;re done for the day.</p>
          <p className="text-sm text-muted-foreground mt-1">
            {hasRowsToday
              ? `Every item on today's list is closed out — ${progress.doneCount} of ${progress.total}.`
              : "Today's collections sweep found nothing to work."}
          </p>
          <Button variant="outline" size="sm" className="mt-4" onClick={onViewAllCases}>
            View all cases
          </Button>
        </div>
      )}

      {/* ── View toggle, filters, count ────────────────────────────────────── */}
      {!allClear && (
        <WorklistFilterBar
          view={view}
          onViewChange={setView}
          sort={sort}
          onSortChange={setSort}
          filters={filters}
          onFiltersChange={setFilters}
          onRemoveFilter={dropFilter}
          onClearFilters={clearFilters}
          options={options}
          shownCount={shownCount}
          totalCount={totalOpenCount}
          emailFilterHidesUngrouped={emailFilterHidesUngrouped}
        />
      )}

      {/* Nothing survived the filters — say so, and offer the way back. */}
      {!allClear && shownCount === 0 && filtersActive && (
        <div className="rounded-md border border-dashed p-8 text-center">
          <SearchX className="w-8 h-8 text-muted-foreground/40 mx-auto mb-3" />
          <p className="text-sm font-medium">No items match these filters.</p>
          <p className="text-xs text-muted-foreground mt-1">
            {totalOpenCount} item{totalOpenCount === 1 ? " is" : "s are"} still open today.
          </p>
          <Button variant="outline" size="sm" className="mt-4" onClick={clearFilters}>
            Clear all filters
          </Button>
        </div>
      )}

      {/* ── a) Grouped by recipient (default) ──────────────────────────────── */}
      {!allClear && view === VIEW_GROUPED && (
        <div className="space-y-3">
          {visibleGroups.map((group) => (
            <WorklistGroupRow
              key={group.id}
              group={group}
              expanded={expandedGroupIds.has(group.id)}
              onToggleExpand={toggleGroupExpand}
              selectedIds={selectedIds}
              onToggleSelect={toggleSelect}
              onSelectMany={selectMany}
              expandedIds={expandedIds}
              onToggleItemExpand={toggleExpand}
              onAction={handleRowAction}
              onToggleDone={toggleDone}
              onMarkGroupDone={toggleGroupDone}
              onEmailGroup={openGroupEmail}
              today={today}
            />
          ))}

          {/* Work the grouping RPC cannot place: batch actions and invoices with
              no open case. Named, never dropped. */}
          {visibleUngrouped.length > 0 && (
            <WorklistSection
              title="Not in a recipient group"
              description="batch actions and invoices with no open case"
              count={visibleUngrouped.length}
              amount={sumAmount(visibleUngrouped)}
              open={openSections.ungrouped}
              onToggle={() => setOpenSections((s) => ({ ...s, ungrouped: !s.ungrouped }))}
              onSelectAll={
                visibleUngrouped.some((i) => i.caseId) ? sectionSelectAll(visibleUngrouped) : undefined
              }
              onMarkAllDone={() => markSectionDone(visibleUngrouped)}
              {...selectionState(visibleUngrouped)}
            >
              {visibleUngrouped.map(renderItem)}
            </WorklistSection>
          )}
        </div>
      )}

      {/* ── b) Flat list — the sweep's own sections, in its order ──────────── */}
      {!allClear && view === VIEW_FLAT && (
        <>
          {SECTION_ORDER.map((key) =>
            (filteredSections[key] || []).length > 0 ? sectionHeader(key, filteredSections[key]) : null
          )}

          {/* A row the sweep tagged with a section this build does not know.
              Named, never dropped — losing work is worse than an odd heading. */}
          {filteredOther.length > 0 && (
            <WorklistSection
              title="Other"
              description="sections this build does not recognise"
              count={filteredOther.length}
              amount={sumAmount(filteredOther)}
              open={openSections.other}
              onToggle={() => setOpenSections((s) => ({ ...s, other: !s.other }))}
            >
              {filteredOther.map(renderItem)}
            </WorklistSection>
          )}
        </>
      )}

      {/* ── Completed today ────────────────────────────────────────────────── */}
      {/* In grouped view a completed item stays visible INSIDE its group, struck
          through, so the group can read "3 of 5 done". Repeating it here would
          render the same row twice, so this band carries only what no group
          holds. In flat view it carries everything completed. */}
      {completedElsewhere.length > 0 && (
        <WorklistSection
          title="Completed today"
          description={
            view === VIEW_GROUPED
              ? "closed out, and not inside a recipient group above"
              : "closed out — reopen from the row"
          }
          count={completedElsewhere.length}
          amount={sumAmount(completedElsewhere)}
          muted
          open={openSections.completed}
          onToggle={() => setOpenSections((s) => ({ ...s, completed: !s.completed }))}
        >
          {completedElsewhere.map(renderItem)}
        </WorklistSection>
      )}

      {deferredItems.length > 0 && (
        <p className="text-xs text-muted-foreground px-1">
          {deferredItems.length} item{deferredItems.length === 1 ? " was" : "s were"} deferred off
          today&apos;s list ({money(sumAmount(deferredItems))}).
        </p>
      )}

      {/* ── Persistent action bar ──────────────────────────────────────────── */}
      {selectedItems.length > 0 && (
        <div className="fixed bottom-0 left-0 right-0 z-40 border-t bg-background/95 backdrop-blur px-4 py-3 shadow-lg">
          <div className="flex items-center gap-3 flex-wrap max-w-5xl mx-auto">
            <Badge className="border-0 bg-primary text-primary-foreground gap-1.5">
              <ListChecks className="w-3.5 h-3.5" />
              {selectedItems.length} selected
            </Badge>
            {selectionScopeLabel && (
              <span className="text-xs text-muted-foreground hidden sm:inline truncate max-w-xs">
                {selectionScopeLabel}
              </span>
            )}
            <div className="ml-auto flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={clearSelection}>
                <X className="w-3.5 h-3.5 mr-1.5" />Clear
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  await requestDone(selectedItems.filter((i) => !i.isDone).map((i) => i.rowId));
                  clearSelection();
                }}
              >
                <Check className="w-3.5 h-3.5 mr-1.5" />Mark done
              </Button>
              <Button size="sm" onClick={openBulkForSelection}>Apply update</Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Dialogs ────────────────────────────────────────────────────────── */}
      <BulkCollectionsUpdateDialog
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        selectedItems={bulkItems}
        scopeLabel={bulkScopeLabel}
        onApplied={({ succeededItems, failed }) => {
          // An applied update IS the work the row asked for, so the rows that
          // took are closed out. The ones that failed stay open AND stay
          // selected, so a retry from the bar is still armed.
          const doneRowIds = (succeededItems || []).map((i) => i.rowId).filter(Boolean);
          if (doneRowIds.length > 0) requestDone(doneRowIds);
          if (!failed || failed.length === 0) clearSelection();
          else setSelectedIds(new Set(failed.map((f) => f.id)));
        }}
      />

      <DayReviewDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        day={today}
        cleared={allClear && progress.total > 0}
      />

      <CloseItemsDialog
        open={closeOpen}
        onOpenChange={setCloseOpen}
        items={closeItems}
        onLogWork={(list) => {
          if (list.length === 1) {
            setActiveItem(list[0]);
            setLogContactOpen(true);
          } else {
            setBulkItems(list);
            setBulkScopeLabel(`${list.length} items to close`);
            setBulkOpen(true);
          }
        }}
        onCloseWithReason={(reason, note) =>
          closeWithReason(closeItems.map((i) => i.rowId), reason, note)
        }
      />

      <SendGroupReminderDialog
        open={groupEmailOpen}
        onOpenChange={setGroupEmailOpen}
        group={activeGroup}
        // A resend is recorded but is not a collection attempt, so nothing is
        // closed here: the items stay on the list until someone reaches out.
        onSent={() => {}}
      />

      {activeItem && (
        <>
          <LogContactDialog
            open={logContactOpen}
            onOpenChange={setLogContactOpen}
            collectionCase={activeItem.collectionCase}
            residentName={activeItem.residentName}
            onLogged={() => markDoneForCases([activeItem.caseId])}
          />
          <SendReminderDialog
            open={reminderOpen}
            onOpenChange={setReminderOpen}
            collectionCase={activeItem.collectionCase}
            residentName={activeItem.residentName}
            onSent={() => {}}
          />
          <AddPTPDialog
            open={ptpOpen}
            onOpenChange={setPtpOpen}
            collectionCase={activeItem.collectionCase}
          />
          <RecordArrangementDialog
            open={arrangementOpen}
            onOpenChange={setArrangementOpen}
            collectionCase={activeItem.collectionCase}
            residentName={activeItem.residentName}
          />
        </>
      )}
    </div>
  );
}
