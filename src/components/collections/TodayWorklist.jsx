import React, { useState, useMemo, useCallback, useRef } from "react";
import { format, parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { CheckCircle2, AlertTriangle, X, ListChecks, Check } from "lucide-react";
import WorklistSection from "./WorklistSection";
import WorklistRow from "./WorklistRow";
import WorklistBatchRow from "./WorklistBatchRow";
import WorklistGroupRow from "./WorklistGroupRow";
import WorklistFilterBar from "./WorklistFilterBar";
import MastercareRollup, { MC_SCOPES } from "./MastercareRollup";
import BulkCollectionsUpdateDialog from "./BulkCollectionsUpdateDialog";
import GroupReminderDialog from "./GroupReminderDialog";
import SendReminderDialog from "./SendReminderDialog";
import LogContactDialog from "./LogContactDialog";
import AddPTPDialog from "./AddPTPDialog";
import { SECTION_ORDER, SECTION_META, sumAmount } from "@/lib/collectionsWorklist";
import {
  rendersAsGroup,
  openRowIdsInGroup,
  selectableIdsInGroup,
  indexGroupsByItem,
} from "@/lib/collectionsGroups";
import {
  DEFAULT_FILTERS,
  VIEW_GROUPED,
  filterGroups,
  filterItems,
  filterUngrouped,
  sortGroups,
  filterOptions,
  isFilterActive,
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
 * SECTION ORDER IS THE DATABASE'S PRIORITY ORDER
 *   1. overdue     — past a cadence milestone. Real work, now.
 *   2. due_soon    — the pre-due ladder, which exists to stop a balance
 *                    becoming delinquent at all.
 *   3. mastercare  — rolled up by LLC, and de-emphasised except on its weekly
 *                    batch day.
 *   4. remittance  — unmatched remittance lines, worked in Remittance Review.
 *
 * PROGRESS IS COMPLETION, NOT DISAPPEARANCE
 * Each row carries a Done control that writes `status='done'` on that worklist
 * row, and the bar counts done against today's total. Completed rows move to a
 * "Completed today" band rather than vanishing, so a mis-click is reversible and
 * the count is auditable. Logging a contact, sending a reminder and applying a
 * bulk update all close out the rows they answered.
 *
 * SELECTION IS ONE MODEL FOR EVERYTHING
 * One Set of worklist row ids, shared by individual rows, section select-all,
 * MasterCare group checkboxes and recipient-group headers. Any non-empty
 * selection raises the same action bar and the same dialog. Only rows carrying a
 * collection case can be selected — the bulk update writes a collection_effort,
 * which needs one.
 *
 * TWO VIEWS OVER THE SAME ROWS
 * "Group by recipient" is the DEFAULT, because collections work is done per
 * recipient and not per resident: one fiduciary is four residents across four
 * LLCs and one conversation, and a private-pay contact can be six separate
 * invoices in one morning. Grouping only changes the LAYOUT — the case rows
 * inside a group are the same rows, with the same inline detail and the same
 * actions, and "Flat list" (`?group=flat`) is the sectioned view unchanged.
 *
 * FILTERS NEVER MOVE THE PROGRESS DENOMINATOR.
 * The bar counts every open row the sweep wrote for today, filtered or not; the
 * filtered count is reported separately as "showing X of Y". A filter that could
 * shrink the denominator would let an accountant hide work and read 100% with
 * the day half done.
 */

function fmtLong(iso) {
  try { return format(parseISO(iso), "EEEE, MMMM d, yyyy"); } catch { return iso; }
}

const money = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function TodayWorklist({
  today,
  sections,
  progress,
  completedItems = [],
  /** Completed rows NO recipient group holds — what the grouped view's
   *  "Completed today" band carries, so a done row is never rendered twice. */
  completedUngroupedItems = [],
  deferredItems = [],
  hasRowsToday,
  llcByCode,
  facilityMap,
  cadenceConfigured,
  isMastercareDay,
  markDone,
  markOpen,
  markDoneForCases,
  completionError,
  onViewAllCases,
  // ── Recipient grouping + filters (URL-backed; see collectionsFilters) ──
  filters = DEFAULT_FILTERS,
  onFiltersChange = () => {},
  recipientGroups = [],
  ungroupedItems = [],
  groupsMergedAway = 0,
  groupsLoading = false,
  groupsError = null,
}) {
  const {
    overdue = [],
    due_soon: dueSoon = [],
    mastercare = [],
    remittance = [],
    other = [],
  } = sections;

  const bySection = useMemo(
    () => ({ overdue, due_soon: dueSoon, mastercare, remittance }),
    [overdue, dueSoon, mastercare, remittance]
  );

  const [openSections, setOpenSections] = useState(() => {
    const busy = progress.remaining > 0;
    return {
      overdue: busy,
      due_soon: busy,
      mastercare: busy,
      remittance: busy,
      other: true,
      ungrouped: true,
      completed: false,
    };
  });
  const [expandedIds, setExpandedIds] = useState(() => new Set());
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());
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
  const [emailGroup, setEmailGroup] = useState(null);
  const [groupEmailOpen, setGroupEmailOpen] = useState(false);

  const allOpenItems = useMemo(
    () => [...overdue, ...dueSoon, ...mastercare, ...remittance, ...other],
    [overdue, dueSoon, mastercare, remittance, other]
  );
  // Every row that can be on screen in EITHER view, including the completed
  // ones a recipient group still holds — selection and shift-ranges are looked
  // up through this, and a done row inside a group is still selectable.
  const itemById = useMemo(
    () =>
      Object.fromEntries(
        [
          ...allOpenItems,
          ...completedItems,
          ...recipientGroups.flatMap((g) => g.items),
        ].map((i) => [i.id, i])
      ),
    [allOpenItems, completedItems, recipientGroups]
  );
  // Flat render order — the fallback basis for shift-click ranges.
  const orderedIds = useMemo(() => allOpenItems.map((i) => i.id), [allOpenItems]);

  // The order rows are ACTUALLY on screen, which the view and the filters
  // decide. A shift-click range has to follow what the operator sees, not the
  // section order underneath it, so it is read through a ref updated each
  // render — putting it in the callback's dependencies instead would rebuild
  // every row's handler on every filter keystroke.
  const renderedIdsRef = useRef(orderedIds);

  // ── Completion ───────────────────────────────────────────────────────────
  const toggleDone = useCallback(
    (item) => {
      if (item.isDone) return markOpen([item.rowId]);
      return markDone([item.rowId]);
    },
    [markDone, markOpen]
  );
  const markItemDone = useCallback((item) => markDone([item.rowId]), [markDone]);

  const markSectionDone = useCallback(
    (items) => markDone(items.filter((i) => !i.isDone).map((i) => i.rowId)),
    [markDone]
  );

  // ── Selection ────────────────────────────────────────────────────────────
  const toggleSelect = useCallback(
    (id, event) => {
      // Shift-click extends the selection from the last row clicked to this one,
      // across section boundaries — `orderedIds` is the flat render order of
      // every row on screen. A range only ever ADDS, which is what makes
      // "click the first, shift-click the last" behave the way a file list does.
      const rendered = renderedIdsRef.current;
      if (event?.shiftKey && anchorRef.current && anchorRef.current !== id) {
        const a = rendered.indexOf(anchorRef.current);
        const b = rendered.indexOf(id);
        if (a !== -1 && b !== -1) {
          const [from, to] = a < b ? [a, b] : [b, a];
          setSelectedIds((prev) => {
            const next = new Set(prev);
            for (let i = from; i <= to; i += 1) {
              if (itemById[rendered[i]]?.caseId) next.add(rendered[i]);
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
    [itemById]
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

  const toggleGroupExpand = useCallback((key) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // ── View, filters and sort ───────────────────────────────────────────────
  // Grouping needs the RPC. If it failed, or the sweep produced nothing it can
  // place, the screen falls back to the flat list and says why rather than
  // rendering an empty grouped view.
  const groupsUnavailable = !!groupsError || (!groupsLoading && recipientGroups.length === 0);
  // While the grouping call is in flight NOTHING is claimed yet, so a grouped
  // render would briefly file every row under "Not in a recipient group" —
  // true, but misleading. The flat list is shown until the groups land.
  const grouped = filters.view === VIEW_GROUPED && !groupsUnavailable && !groupsLoading;
  const filtersActive = isFilterActive(filters);

  const groupByItemId = useMemo(() => indexGroupsByItem(recipientGroups), [recipientGroups]);

  // Built from the UNFILTERED sets, so choosing one filter never empties
  // another's menu.
  const options = useMemo(
    () => filterOptions(recipientGroups, ungroupedItems, llcByCode || {}),
    [recipientGroups, ungroupedItems, llcByCode]
  );

  const visibleGroups = useMemo(
    () => sortGroups(filterGroups(recipientGroups, filters), filters.sort),
    [recipientGroups, filters]
  );

  const ungroupedResult = useMemo(
    () => filterUngrouped(ungroupedItems, filters, llcByCode || {}),
    [ungroupedItems, filters, llcByCode]
  );

  // Flat view runs the SAME predicate, reading each row's recipient through the
  // group index — switching view changes the layout, never what is filtered.
  const filteredSections = useMemo(() => {
    if (!filtersActive) return bySection;
    const out = {};
    for (const key of SECTION_ORDER) {
      out[key] = filterItems(bySection[key] || [], filters, llcByCode || {}, groupByItemId);
    }
    return out;
  }, [bySection, filters, filtersActive, llcByCode, groupByItemId]);

  const filteredOther = useMemo(
    () => (filtersActive ? filterItems(other, filters, llcByCode || {}, groupByItemId) : other),
    [other, filters, filtersActive, llcByCode, groupByItemId]
  );

  // "Showing X of Y" counts OPEN items in both views, so the figure means the
  // same thing either way. It is reported next to the progress bar, never inside
  // it — see the header note.
  const counts = useMemo(() => {
    if (grouped) {
      const openIn = (gs) => gs.reduce((n, g) => n + g.openCount, 0);
      const amountIn = (gs) => gs.reduce((n, g) => n + g.openAmount, 0);
      return {
        total: openIn(recipientGroups) + ungroupedItems.length,
        shown: openIn(visibleGroups) + ungroupedResult.items.length,
        shownAmount:
          Math.round((amountIn(visibleGroups) + sumAmount(ungroupedResult.items)) * 100) / 100,
      };
    }
    const shownItems = [
      ...SECTION_ORDER.flatMap((k) => filteredSections[k] || []),
      ...filteredOther,
    ];
    return {
      total: allOpenItems.length,
      shown: shownItems.length,
      shownAmount: sumAmount(shownItems),
    };
  }, [
    grouped,
    recipientGroups,
    visibleGroups,
    ungroupedItems,
    ungroupedResult,
    filteredSections,
    filteredOther,
    allOpenItems,
  ]);

  // The ids in the order they are about to be painted — what a shift-click
  // range walks. Assigned during render (not in an effect) so a range clicked
  // in the same commit as a filter change still follows what is on screen.
  renderedIdsRef.current = useMemo(
    () =>
      grouped
        ? [
            ...visibleGroups.flatMap((g) => g.items.map((i) => i.id)),
            ...ungroupedResult.items.map((i) => i.id),
          ]
        : [
            ...SECTION_ORDER.flatMap((k) => (filteredSections[k] || []).map((i) => i.id)),
            ...filteredOther.map((i) => i.id),
          ],
    [grouped, visibleGroups, ungroupedResult, filteredSections, filteredOther]
  );

  const selectedItems = useMemo(
    () => orderedIds.filter((id) => selectedIds.has(id)).map((id) => itemById[id]).filter(Boolean),
    [orderedIds, selectedIds, itemById]
  );


  // A truthful description of what the selection covers, for the dialog's
  // read-only scope box.
  const selectionScopeLabel = useMemo(() => {
    const parts = [];
    for (const key of SECTION_ORDER) {
      const n = (bySection[key] || []).filter((i) => selectedIds.has(i.id)).length;
      if (!n) continue;
      if (key === "mastercare") {
        const scopeLabel = MC_SCOPES.find((s) => s.value === mcScope)?.label || "";
        parts.push(`${n} MasterCare (${scopeLabel.toLowerCase()})`);
      } else {
        parts.push(`${n} ${SECTION_META[key].title.toLowerCase()}`);
      }
    }
    return parts.join(" · ");
  }, [bySection, selectedIds, mcScope]);

  // ── Actions ──────────────────────────────────────────────────────────────
  const handleRowAction = useCallback((action, item) => {
    setActiveItem(item);
    if (action === "log_call") setLogContactOpen(true);
    else if (action === "send_reminder") setReminderOpen(true);
    else if (action === "ptp") setPtpOpen(true);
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

  const sectionSelectAll = (items) => (on) =>
    selectMany(items.filter((i) => i.caseId).map((i) => i.id), on);
  const selectionState = (items) => {
    const selectable = items.filter((i) => i.caseId);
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

  // ── Group actions ────────────────────────────────────────────────────────
  // Every one of these funnels into a control that already exists: the header
  // checkbox feeds the SAME bulk dialog a manual multi-select does, and "Mark
  // all done" is the same completion mutation a row's own Done button calls.
  const groupSelectAll = (group) => (on) => selectMany(selectableIdsInGroup(group), on);

  const groupSelectionState = (group) => selectionState(group.items);

  const markGroupDone = useCallback(
    (group) => markDone(openRowIdsInGroup(group)),
    [markDone]
  );

  const openGroupEmail = useCallback((group) => {
    setEmailGroup(group);
    setGroupEmailOpen(true);
  }, []);

  /**
   * One recipient. A group holding a single item is NOT wrapped in a header —
   * it renders as the plain case row it already is, because a collapsible
   * around one child costs a click and says nothing. A recipient with no email
   * on file keeps its header either way: the amber warning is the point.
   */
  const renderGroup = (group) => {
    if (!rendersAsGroup(group)) {
      return (
        <div key={group.key} className="rounded-md border overflow-hidden">
          {group.items.map(renderItem)}
        </div>
      );
    }
    return (
      <WorklistGroupRow
        key={group.key}
        group={group}
        expanded={expandedGroups.has(group.key)}
        onToggleExpand={toggleGroupExpand}
        onSelectAll={selectableIdsInGroup(group).length > 0 ? groupSelectAll(group) : undefined}
        onMarkAllDone={group.openCount > 0 ? markGroupDone : undefined}
        onEmailRecipient={openGroupEmail}
        {...groupSelectionState(group)}
      >
        {group.items.map(renderItem)}
      </WorklistGroupRow>
    );
  };

  const allClear = progress.remaining === 0;

  const completedBandItems = grouped ? completedUngroupedItems : completedItems;

  const sectionHeader = (key, items) => {
    const meta = SECTION_META[key];
    const mastercareDescription =
      isMastercareDay ? "weekly batch day" : meta.description;
    return (
      <WorklistSection
        key={key}
        title={meta.title}
        description={key === "mastercare" ? mastercareDescription : meta.description}
        count={items.length}
        countTone={meta.tone}
        amount={sumAmount(items)}
        muted={key === "mastercare" && !isMastercareDay}
        open={openSections[key]}
        onToggle={() => setOpenSections((s) => ({ ...s, [key]: !s[key] }))}
        onSelectAll={items.some((i) => i.caseId) ? sectionSelectAll(items) : undefined}
        onMarkAllDone={() => markSectionDone(items)}
        {...selectionState(items)}
      >
        {key === "mastercare" ? (
          <MastercareRollup
            items={items}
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
          items.map(renderItem)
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

        <div className="mt-3 space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">
              {progress.doneCount} of {progress.total} done
              {progress.deferredCount > 0 ? ` · ${progress.deferredCount} deferred` : ""}
            </span>
            <span className="text-muted-foreground">{progress.pct}%</span>
          </div>
          <Progress value={progress.pct} className="h-2" />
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

      {/* ── View toggle, filters and sort ──────────────────────────────────── */}
      {hasRowsToday && (
        <WorklistFilterBar
          state={filters}
          onChange={onFiltersChange}
          options={options}
          shownCount={counts.shown}
          totalCount={counts.total}
          shownAmount={counts.shownAmount}
          hiddenUngroupedCount={grouped ? ungroupedResult.hiddenByEmailFilter : 0}
          mergedAwayCount={grouped ? groupsMergedAway : 0}
          groupsUnavailable={groupsUnavailable}
        />
      )}

      {groupsError && filters.view === VIEW_GROUPED && (
        <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>
            Could not group today&apos;s work by recipient ({groupsError.message ||
              String(groupsError)}). Showing the flat list instead — every item is still here.
          </span>
        </div>
      )}

      {grouped ? (
        <>
          {/* ── One row per recipient ─────────────────────────────────────── */}
          {visibleGroups.map(renderGroup)}

          {/* Work the recipient RPC cannot place: batch actions (both ids null)
              and hand-delivered invoices with no open case. It belongs to nobody,
              so it gets its own heading rather than disappearing when the view is
              grouped. */}
          {ungroupedResult.items.length > 0 && (
            <WorklistSection
              title="Not in a recipient group"
              description="batch actions and invoices with no open case"
              count={ungroupedResult.items.length}
              amount={sumAmount(ungroupedResult.items)}
              open={openSections.ungrouped}
              onToggle={() => setOpenSections((s) => ({ ...s, ungrouped: !s.ungrouped }))}
              onSelectAll={
                ungroupedResult.items.some((i) => i.caseId)
                  ? sectionSelectAll(ungroupedResult.items)
                  : undefined
              }
              onMarkAllDone={() => markSectionDone(ungroupedResult.items)}
              {...selectionState(ungroupedResult.items)}
            >
              {ungroupedResult.items.map(renderItem)}
            </WorklistSection>
          )}

          {visibleGroups.length === 0 && ungroupedResult.items.length === 0 && !allClear && (
            <div className="rounded-md border border-dashed p-8 text-center">
              <p className="text-sm font-medium">No recipient matches these filters.</p>
              <p className="text-xs text-muted-foreground mt-1">
                {counts.total} item{counts.total === 1 ? " is" : "s are"} still open today — clear
                a filter to see {counts.total === 1 ? "it" : "them"}.
              </p>
            </div>
          )}
        </>
      ) : (
        <>
          {/* ── Sections, in the database's order ─────────────────────────── */}
          {SECTION_ORDER.map((key) =>
            (filteredSections[key] || []).length > 0
              ? sectionHeader(key, filteredSections[key])
              : null
          )}

          {/* A row the sweep tagged with a section this build does not know. Named,
              never dropped — losing a unit of work is worse than an odd heading. */}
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

          {filtersActive && counts.shown === 0 && !allClear && (
            <div className="rounded-md border border-dashed p-8 text-center">
              <p className="text-sm font-medium">Nothing matches these filters.</p>
              <p className="text-xs text-muted-foreground mt-1">
                {counts.total} item{counts.total === 1 ? " is" : "s are"} still open today.
              </p>
            </div>
          )}
        </>
      )}

      {/* ── Completed today ────────────────────────────────────────────────── */}
      {/* In grouped view a done row stays inside its recipient's group (so the
          group can read "3 of 5 done"), and this band carries only what no group
          holds — otherwise the same unit of work would be listed twice. */}
      {completedBandItems.length > 0 && (
        <WorklistSection
          title="Completed today"
          description="closed out — reopen from the row"
          count={completedBandItems.length}
          amount={sumAmount(completedBandItems)}
          muted
          open={openSections.completed}
          onToggle={() => setOpenSections((s) => ({ ...s, completed: !s.completed }))}
        >
          {completedBandItems.map(renderItem)}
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
              <span className="text-xs text-muted-foreground hidden sm:inline">{selectionScopeLabel}</span>
            )}
            <div className="ml-auto flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={clearSelection}>
                <X className="w-3.5 h-3.5 mr-1.5" />Clear
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  await markDone(selectedItems.filter((i) => !i.isDone).map((i) => i.rowId));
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
          if (doneRowIds.length > 0) markDone(doneRowIds);
          if (!failed || failed.length === 0) clearSelection();
          else setSelectedIds(new Set(failed.map((f) => f.id)));
        }}
      />

      <GroupReminderDialog
        open={groupEmailOpen}
        onOpenChange={setGroupEmailOpen}
        group={emailGroup}
        onSent={({ caseIds }) => markDoneForCases(caseIds || [])}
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
            onSent={() => markDoneForCases([activeItem.caseId])}
          />
          <AddPTPDialog
            open={ptpOpen}
            onOpenChange={setPtpOpen}
            collectionCase={activeItem.collectionCase}
          />
        </>
      )}
    </div>
  );
}
