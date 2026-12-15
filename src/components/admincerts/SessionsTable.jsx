import React, { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { formatSessionTime } from "@/lib/adminCertificates";
import {
  SESSION_COLUMNS, EMPTY_SESSION_FILTERS, KIND_FILTER_OPTIONS, STATUS_FILTER_OPTIONS, sessionsView,
} from "@/lib/adminCertListControls";
import { updateSession } from "@/lib/adminCertificatesData";
import { useInvalidateAdminCert } from "@/hooks/useAdminCertData";
import SessionDialog from "@/components/admincerts/SessionDialog";
import {
  useListControls, useListLayout, SortHeader, PlainHeader, FilterCell, SortStrip, TextFilter, SelectFilter,
  RangeFilter, MatchCount, FiltersSheetButton, SheetField,
} from "@/components/admincerts/listControls";

const STATUS_TONE = {
  booked: "bg-blue-50 text-blue-700 border-blue-200",
  done: "bg-emerald-50 text-emerald-700 border-emerald-200",
  moved: "bg-amber-50 text-amber-700 border-amber-200",
  cancelled: "bg-gray-100 text-gray-500 border-gray-200",
};

/** The Sessions tab's filters and sort. Held by the page so they survive switching tabs. */
export const useSessionControls = () => useListControls(EMPTY_SESSION_FILTERS);

const dash = <span className="text-muted-foreground">—</span>;
const CELL = "p-2 align-middle border-b";

function sessionFilterFields(c, big) {
  const f = c.filters;
  const set = (key) => (value) => c.setFilter(key, value);
  return {
    date: <RangeFilter label="Date" type="date" low={f.dateFrom} high={f.dateTo} onLow={set("dateFrom")} onHigh={set("dateTo")} lowLabel="From" highLabel="To" big={big} stack={!big} testId="filter-date" />,
    kind: <SelectFilter label="Filter kind" value={f.kind} onChange={set("kind")} options={KIND_FILTER_OPTIONS} big={big} testId="filter-kind" />,
    person: <TextFilter label="Filter person" value={f.person} onChange={set("person")} big={big} testId="filter-person" />,
    title: <TextFilter label="Filter title or location" value={f.title} onChange={set("title")} big={big} testId="filter-title" />,
    status: <SelectFilter label="Filter status" value={f.status} onChange={set("status")} options={STATUS_FILTER_OPTIONS} big={big} testId="filter-status" />,
  };
}
const SHEET_LABELS = { date: "Date (Pacific, from / to)" };

/**
 * Sessions list with add / edit / cancel / mark moved / mark done.
 * `rows` are sessions; `certificateOptions` is [{ id, label }]; `labelFor(session)` names the person.
 * `fixedCertificateId` locks new sessions to one certificate (the per-certificate list, which has no Person column).
 * `sortable` adds the sort and filter headers and the "3 of 5" line (the Sessions tab); `controls` is that state when
 * the page holds it. Below CARD_LAYOUT_BELOW_PX each session is a stacked card, so the date and time always show in
 * full and nothing scrolls sideways; below INLINE_FILTERS_FROM_PX the filters open from a Filters button.
 */
export default function SessionsTable({ rows, certificateOptions, labelFor, fixedCertificateId = null, sortable = false, controls }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const own = useSessionControls();
  const c = controls || own;
  const { ref, cards, inlineFilters } = useListLayout();
  const [dialog, setDialog] = useState({ open: false, session: null });
  const setStatus = useMutation({
    mutationFn: ({ id, status }) => updateSession(id, { status }),
    onSuccess: () => invalidate(),
    onError: (e) => toast({ title: "Could not change the session", description: e.message, variant: "destructive" }),
  });
  // Without `sortable` the filters and sort are never set, so this is every session, newest first, as before.
  const view = useMemo(
    () => sessionsView({ sessions: rows, labelFor, filters: sortable ? c.filters : EMPTY_SESSION_FILTERS, sort: sortable ? c.sort : null }),
    [rows, labelFor, sortable, c.filters, c.sort],
  );
  const columns = fixedCertificateId ? SESSION_COLUMNS.filter((col) => col.id !== "person") : SESSION_COLUMNS;
  const fields = sessionFilterFields(c, !inlineFilters);
  const emptyText = rows.length === 0 ? "No sessions yet." : "No sessions match these filters.";

  const actions = (s, size = "sm") => (
    <>
      <Button size={size} variant="ghost" onClick={() => setDialog({ open: true, session: s })}>Edit</Button>
      {s.status === "booked" && (
        <>
          <Button size={size} variant="ghost" onClick={() => setStatus.mutate({ id: s.id, status: "done" })}>Mark done</Button>
          <Button size={size} variant="ghost" onClick={() => setStatus.mutate({ id: s.id, status: "moved" })}>Mark moved</Button>
          <Button size={size} variant="ghost" className="text-red-600" onClick={() => setStatus.mutate({ id: s.id, status: "cancelled" })}>Cancel</Button>
        </>
      )}
    </>
  );
  const statusBadge = (r) => <Badge variant="outline" className={STATUS_TONE[r.session.status] || ""}>{r.statusLabel}</Badge>;

  return (
    <div ref={ref}>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {sortable && !inlineFilters && (
            <FiltersSheetButton activeCount={c.activeCount} matched={view.matched} noun={view.matched === 1 ? "session" : "sessions"} onClear={c.clearFilters}>
              {columns.map((col) => <SheetField key={col.id} label={SHEET_LABELS[col.id] || col.label}>{fields[col.id]}</SheetField>)}
            </FiltersSheetButton>
          )}
          {sortable && (
            <MatchCount
              matched={view.matched} total={view.total} noun={view.total === 1 ? "session" : "sessions"}
              activeCount={c.activeCount} onClear={c.clearFilters} testId="sessions-count"
            />
          )}
        </div>
        <Button size="sm" className="gap-1.5 ml-auto" onClick={() => setDialog({ open: true, session: null })}><Plus className="w-4 h-4" /> Add session</Button>
      </div>

      {cards ? (
        <>
          {sortable && <SortStrip columns={columns} sort={c.sort} onSort={c.toggleSort} />}
          <ul className={`grid gap-2 ${sortable ? "mt-3" : ""}`} data-testid="session-cards">
            {view.rows.length === 0 && <li className="rounded-md border bg-card p-6 text-center text-sm text-muted-foreground">{emptyText}</li>}
            {view.rows.map((r) => (
              <li key={r.session.id} className="rounded-md border bg-card p-3 text-sm" data-testid="session-row">
                <div className="flex items-start justify-between gap-2">
                  {/* The whole date and time, allowed to wrap: never clipped at phone width. */}
                  <div className="font-medium min-w-0 break-words" data-testid="session-when">{formatSessionTime(r.session.start_at)}</div>
                  <div className="shrink-0">{statusBadge(r)}</div>
                </div>
                <div className="mt-1 break-words">
                  {r.kindLabel}{!fixedCertificateId && <span className="text-muted-foreground"> · {r.personName}</span>}
                </div>
                {r.titleText && <div className="text-muted-foreground break-words">{r.titleText}</div>}
                <div className="mt-1 -mx-2 flex flex-wrap items-center gap-x-1">{actions(r.session)}</div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <div className={`rounded-md border bg-card overflow-auto ${sortable ? "max-h-[calc(100vh-9rem)]" : ""}`} data-testid="sessions-scroll">
          <table className="w-full caption-bottom text-sm border-separate border-spacing-0">
            <thead>
              <tr>
                {columns.map((col) => (sortable
                  ? <SortHeader key={col.id} column={col.id} label={col.label} sort={c.sort} onSort={c.toggleSort} />
                  : <PlainHeader key={col.id}>{col.label}</PlainHeader>))}
                <PlainHeader className="text-right">Actions</PlainHeader>
              </tr>
              {sortable && inlineFilters && (
                <tr data-testid="sessions-filter-row">
                  {columns.map((col) => <FilterCell key={col.id} className={{ date: "w-[9.5rem] min-w-[9.5rem]", kind: "min-w-[9.5rem]", status: "min-w-[8rem]" }[col.id] || "min-w-[7rem]"}>{fields[col.id]}</FilterCell>)}
                  <FilterCell />
                </tr>
              )}
            </thead>
            <tbody>
              {view.rows.length === 0 && <tr><td colSpan={columns.length + 1} className="text-center text-muted-foreground py-6">{emptyText}</td></tr>}
              {view.rows.map((r) => (
                <tr key={r.session.id} data-testid="session-row" className="transition-colors hover:bg-muted/50">
                  <td className={`${CELL} whitespace-nowrap`} data-testid="session-when">{formatSessionTime(r.session.start_at)}</td>
                  <td className={CELL}>{r.kindLabel}</td>
                  {!fixedCertificateId && <td className={CELL}>{r.personName}</td>}
                  <td className={CELL}>{r.titleText || dash}</td>
                  <td className={CELL}>{statusBadge(r)}</td>
                  <td className={CELL}><div className="flex flex-wrap justify-end gap-x-1">{actions(r.session)}</div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <SessionDialog
        open={dialog.open}
        onOpenChange={(o) => setDialog((d) => ({ ...d, open: o }))}
        session={dialog.session}
        certificates={certificateOptions}
        fixedCertificateId={fixedCertificateId}
      />
    </div>
  );
}
