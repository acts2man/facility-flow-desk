import React, { useState, useMemo, useCallback, useRef } from "react";
import { format, parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { CheckCircle2, AlertTriangle, X, ListChecks } from "lucide-react";
import WorklistSection from "./WorklistSection";
import WorklistRow from "./WorklistRow";
import MastercareRollup, { MC_SCOPES } from "./MastercareRollup";
import BulkCollectionsUpdateDialog from "./BulkCollectionsUpdateDialog";
import SendReminderDialog from "./SendReminderDialog";
import LogContactDialog from "./LogContactDialog";
import AddPTPDialog from "./AddPTPDialog";

/**
 * TodayWorklist — the Collections tab's default view.
 *
 * A worklist, not a data grid. It answers one question: what do I work right
 * now, and it is finished when the answer is "nothing" — which it says out
 * loud rather than rendering an empty table with a filter bar over it.
 *
 * SECTION ORDER IS THE PRIORITY ORDER
 *   1. Overdue reminders — past their track's cadence date. Real work, now.
 *   2. Due soon          — private pay's 7/3/1 pre-due ladder, which exists to
 *                          stop a balance becoming delinquent at all.
 *   3. MasterCare        — rolled up by LLC, and de-emphasised except on its
 *                          weekly batch day.
 *
 * SELECTION IS ONE MODEL FOR EVERYTHING
 * One Set of case ids, shared by individual rows, section select-all, and
 * MasterCare group checkboxes. Any non-empty selection raises the same action
 * bar and the same dialog, whether it holds one case or sixty-two. There is no
 * separate single-case update path — see BulkCollectionsUpdateDialog for why.
 */

function fmtLong(iso) {
  try { return format(parseISO(iso), "EEEE, MMMM d, yyyy"); } catch { return iso; }
}

export default function TodayWorklist({
  today,
  sections,
  progress,
  residentMap,
  facilityMap,
  llcByCode,
  aliasById,
  cadenceConfigured,
  isMastercareDay,
  mastercareCadence,
  onViewAllCases,
}) {
  const { overdue = [], dueSoon = [], mastercare = [], scheduled = [] } = sections;

  // On a day with nothing due, the sections start collapsed — the answer to
  // "what do I work now" is the empty state, and 62 standing MasterCare rows
  // under it would contradict that. They are one click away.
  const [openSections, setOpenSections] = useState(() => {
    const busy = progress.needsActionCount > 0;
    return { overdue: busy, dueSoon: busy, mastercare: busy };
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

  const allItems = useMemo(
    () => [...overdue, ...dueSoon, ...mastercare],
    [overdue, dueSoon, mastercare]
  );
  const itemById = useMemo(
    () => Object.fromEntries(allItems.map((i) => [i.id, i])),
    [allItems]
  );
  // Flat render order — the basis for shift-click ranges across sections.
  const orderedIds = useMemo(() => allItems.map((i) => i.id), [allItems]);

  const residentNameOf = useCallback(
    (item) => {
      const r = residentMap[item.collectionCase.resident_id];
      return r ? `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unknown resident" : "Unknown resident";
    },
    [residentMap]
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
            for (let i = from; i <= to; i += 1) next.add(orderedIds[i]);
            return next;
          });
          anchorRef.current = id;
          return;
        }
      }
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      anchorRef.current = id;
    },
    [orderedIds]
  );

  const selectMany = useCallback((ids, on) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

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
    const inOverdue = overdue.filter((i) => selectedIds.has(i.id)).length;
    const inDueSoon = dueSoon.filter((i) => selectedIds.has(i.id)).length;
    const inMC = mastercare.filter((i) => selectedIds.has(i.id)).length;
    if (inOverdue) parts.push(`${inOverdue} overdue`);
    if (inDueSoon) parts.push(`${inDueSoon} due soon`);
    if (inMC) {
      const scopeLabel = MC_SCOPES.find((s) => s.value === mcScope)?.label || "";
      parts.push(`${inMC} MasterCare (${scopeLabel.toLowerCase()})`);
    }
    return parts.join(" · ");
  }, [overdue, dueSoon, mastercare, selectedIds, mcScope]);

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

  const sectionSelectAll = (items) => (on) => selectMany(items.map((i) => i.id), on);
  const selectionState = (items) => {
    const n = items.filter((i) => selectedIds.has(i.id)).length;
    return { allSelected: n > 0 && n === items.length, someSelected: n > 0 && n < items.length };
  };

  const renderRows = (items) =>
    items.map((item) => (
      <WorklistRow
        key={item.id}
        item={item}
        residentName={residentNameOf(item)}
        payerName={item.collectionCase.payer_name || aliasById[item.collectionCase.payer_alias_id]?.canonical || null}
        selected={selectedIds.has(item.id)}
        expanded={expandedIds.has(item.id)}
        onToggleSelect={toggleSelect}
        onToggleExpand={toggleExpand}
        onAction={handleRowAction}
        today={today}
      />
    ));

  const allClear = progress.needsActionCount === 0;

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
              {progress.needsActionCount}
            </p>
            <p className="text-[11px] text-muted-foreground uppercase tracking-wide">
              need{progress.needsActionCount === 1 ? "s" : ""} action
            </p>
          </div>
        </div>

        <div className="mt-3 space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">
              {progress.doneCount} of {progress.total} done
            </span>
            <span className="text-muted-foreground">{progress.pct}%</span>
          </div>
          <Progress value={progress.pct} className="h-2" />
        </div>

        {!cadenceConfigured && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              No collections cadence is readable for your role, so nothing can be scheduled against a
              ladder. Cases still appear, ordered by what is past due.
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
            Nothing is past its cadence date and nothing is coming due inside its pre-due window.
          </p>
          {(scheduled.length > 0 || mastercare.length > 0) && (
            <p className="text-xs text-muted-foreground mt-3">
              {scheduled.length + mastercare.length} open case
              {scheduled.length + mastercare.length === 1 ? " is" : "s are"} still open but not due today
              {mastercare.length > 0 ? " — the MasterCare batch is below, collapsed." : "."}
            </p>
          )}
          <Button variant="outline" size="sm" className="mt-4" onClick={onViewAllCases}>
            View all cases
          </Button>
        </div>
      )}

      {/* ── a) Overdue reminders ───────────────────────────────────────────── */}
      {overdue.length > 0 && (
        <WorklistSection
          title="Overdue reminders"
          description="past their track's cadence date"
          count={overdue.length}
          countTone="danger"
          open={openSections.overdue}
          onToggle={() => setOpenSections((s) => ({ ...s, overdue: !s.overdue }))}
          onSelectAll={sectionSelectAll(overdue)}
          {...selectionState(overdue)}
        >
          {renderRows(overdue)}
        </WorklistSection>
      )}

      {/* ── b) Due soon ────────────────────────────────────────────────────── */}
      {dueSoon.length > 0 && (
        <WorklistSection
          title="Due soon"
          description="private pay pre-due ladder"
          count={dueSoon.length}
          countTone="warning"
          open={openSections.dueSoon}
          onToggle={() => setOpenSections((s) => ({ ...s, dueSoon: !s.dueSoon }))}
          onSelectAll={sectionSelectAll(dueSoon)}
          {...selectionState(dueSoon)}
        >
          {renderRows(dueSoon)}
        </WorklistSection>
      )}

      {/* ── c) MasterCare ──────────────────────────────────────────────────── */}
      {mastercare.length > 0 && (
        <WorklistSection
          title="MasterCare"
          description={
            isMastercareDay
              ? "weekly batch day"
              : mastercareCadence?.weekly_report_dow === 5
                ? "worked as a Friday batch"
                : "worked as a weekly batch"
          }
          count={mastercare.length}
          countTone="default"
          muted={!isMastercareDay}
          open={openSections.mastercare}
          onToggle={() => setOpenSections((s) => ({ ...s, mastercare: !s.mastercare }))}
          onSelectAll={sectionSelectAll(mastercare)}
          {...selectionState(mastercare)}
        >
          <MastercareRollup
            items={mastercare}
            scope={mcScope}
            onScopeChange={setMcScope}
            llcByCode={llcByCode}
            facilityMap={facilityMap}
            residentMap={residentMap}
            aliasById={aliasById}
            today={today}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
            onSelectMany={selectMany}
            expandedIds={expandedIds}
            onToggleExpand={toggleExpand}
            onAction={handleRowAction}
          />
        </WorklistSection>
      )}

      {/* Held-back cases: named, not hidden, but not on today's list. */}
      {scheduled.length > 0 && !allClear && (
        <p className="text-xs text-muted-foreground px-1">
          {scheduled.length} more open case{scheduled.length === 1 ? "" : "s"} scheduled for a later date —{" "}
          <button type="button" onClick={onViewAllCases} className="text-primary hover:underline">
            view all cases
          </button>
          .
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
        residentMap={residentMap}
        onApplied={({ failed }) => {
          // Keep failed cases selected so a retry from the bar is still armed;
          // drop the rest.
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
            residentName={residentNameOf(activeItem)}
          />
          <SendReminderDialog
            open={reminderOpen}
            onOpenChange={setReminderOpen}
            collectionCase={activeItem.collectionCase}
            residentName={residentNameOf(activeItem)}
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
