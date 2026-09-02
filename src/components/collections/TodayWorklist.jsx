import React, { useState, useMemo, useCallback, useRef } from "react";
import { format, parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { CheckCircle2, AlertTriangle, X, ListChecks, Check } from "lucide-react";
import WorklistSection from "./WorklistSection";
import WorklistRow from "./WorklistRow";
import WorklistBatchRow from "./WorklistBatchRow";
import MastercareRollup, { MC_SCOPES } from "./MastercareRollup";
import BulkCollectionsUpdateDialog from "./BulkCollectionsUpdateDialog";
import SendReminderDialog from "./SendReminderDialog";
import LogContactDialog from "./LogContactDialog";
import AddPTPDialog from "./AddPTPDialog";
import { SECTION_ORDER, SECTION_META, sumAmount } from "@/lib/collectionsWorklist";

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
 * and MasterCare group checkboxes. Any non-empty selection raises the same
 * action bar and the same dialog. Only rows carrying a collection case can be
 * selected — the bulk update writes a collection_effort, which needs one.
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
      completed: false,
    };
  });
  const [expandedIds, setExpandedIds] = useState(() => new Set());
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

  const allOpenItems = useMemo(
    () => [...overdue, ...dueSoon, ...mastercare, ...remittance, ...other],
    [overdue, dueSoon, mastercare, remittance, other]
  );
  const itemById = useMemo(
    () => Object.fromEntries(allOpenItems.map((i) => [i.id, i])),
    [allOpenItems]
  );
  // Flat render order — the basis for shift-click ranges across sections.
  const orderedIds = useMemo(() => allOpenItems.map((i) => i.id), [allOpenItems]);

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

  const allClear = progress.remaining === 0;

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

      {/* ── Sections, in the database's order ──────────────────────────────── */}
      {SECTION_ORDER.map((key) =>
        (bySection[key] || []).length > 0 ? sectionHeader(key, bySection[key]) : null
      )}

      {/* A row the sweep tagged with a section this build does not know. Named,
          never dropped — losing a unit of work is worse than an odd heading. */}
      {other.length > 0 && (
        <WorklistSection
          title="Other"
          description="sections this build does not recognise"
          count={other.length}
          amount={sumAmount(other)}
          open={openSections.other}
          onToggle={() => setOpenSections((s) => ({ ...s, other: !s.other }))}
        >
          {other.map(renderItem)}
        </WorklistSection>
      )}

      {/* ── Completed today ────────────────────────────────────────────────── */}
      {completedItems.length > 0 && (
        <WorklistSection
          title="Completed today"
          description="closed out — reopen from the row"
          count={completedItems.length}
          amount={sumAmount(completedItems)}
          muted
          open={openSections.completed}
          onToggle={() => setOpenSections((s) => ({ ...s, completed: !s.completed }))}
        >
          {completedItems.map(renderItem)}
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
