import React, { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { todayLA } from "@/lib/dateLA";
import { formatDateOnly } from "@/lib/timezone";
import { stageLabel, buildPeopleRows, daysLeftText } from "@/lib/adminCertificates";
import {
  PEOPLE_COLUMNS, EMPTY_PEOPLE_FILTERS, STAGE_FILTER_OPTIONS, LOGIN_FILTER_OPTIONS, peopleView,
} from "@/lib/adminCertListControls";
import ExpirationBadge from "@/components/admincerts/ExpirationBadge";
import {
  useListControls, useListLayout, SortHeader, FilterCell, SortStrip, TextFilter, SelectFilter, RangeFilter,
  MatchCount, FiltersSheetButton, SheetField,
} from "@/components/admincerts/listControls";

/** The People tab's filters, sort and "Show inactive" switch. Held by the page so they survive opening a person. */
export function usePeopleControls() {
  const list = useListControls(EMPTY_PEOPLE_FILTERS);
  const [includeInactive, setIncludeInactive] = useState(false);
  return { ...list, includeInactive, setIncludeInactive };
}

const dash = <span className="text-muted-foreground">—</span>;
const CELL = "p-2 align-middle border-b";

/** The seven filters, once. `big` is the phone sheet (labelled, full width); otherwise the table's filter row. */
function peopleFilterFields(c, big) {
  const f = c.filters;
  const set = (key) => (value) => c.setFilter(key, value);
  return {
    legalName: <TextFilter label="Filter legal name" value={f.legalName} onChange={set("legalName")} big={big} testId="filter-legalName" />,
    everydayName: <TextFilter label="Filter everyday name" value={f.everydayName} onChange={set("everydayName")} big={big} testId="filter-everydayName" />,
    stage: <SelectFilter label="Filter stage" value={f.stage} onChange={set("stage")} options={STAGE_FILTER_OPTIONS} big={big} testId="filter-stage" />,
    expires: <RangeFilter label="Expires" type="date" low={f.expiresFrom} high={f.expiresTo} onLow={set("expiresFrom")} onHigh={set("expiresTo")} lowLabel="From" highLabel="To" big={big} stack={!big} testId="filter-expires" />,
    daysLeft: <RangeFilter label="Days left" type="number" low={f.daysMin} high={f.daysMax} onLow={set("daysMin")} onHigh={set("daysMax")} lowLabel="Min" highLabel="Max" big={big} testId="filter-daysLeft" />,
    homes: <TextFilter label="Filter homes covered" value={f.homes} onChange={set("homes")} big={big} testId="filter-homes" />,
    login: <SelectFilter label="Filter CRM login" value={f.login} onChange={set("login")} options={LOGIN_FILTER_OPTIONS} big={big} testId="filter-login" />,
  };
}

const SHEET_LABELS = { expires: "Expires (from / to)", daysLeft: "Days left (min / max; a past date is a minus number)" };

function nameCell(r) {
  return (
    <>
      {r.person.legal_name}
      {r.person.active === false && <Badge variant="outline" className="ml-2 text-xs bg-gray-100 text-gray-600 border-gray-300" data-testid="inactive-badge">Inactive</Badge>}
      {r.extraCertificates > 0 && <span className="ml-2 text-xs text-muted-foreground">+{r.extraCertificates} more certificate{r.extraCertificates > 1 ? "s" : ""}</span>}
    </>
  );
}
const stageCell = (r) => (r.certificate ? stageLabel(r.certificate.stage) : <span className="text-muted-foreground">No certificate yet</span>);
const loginCell = (r) => (r.hasLogin ? <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">Yes</Badge> : <span className="text-muted-foreground">No</span>);

/**
 * One row per PERSON (never per certificate), most urgent first unless a header is clicked. Every column sorts and
 * filters; the count line says how many people match. Clicking a row opens that person. Below CARD_LAYOUT_BELOW_PX the
 * rows are stacked cards, and below INLINE_FILTERS_FROM_PX the filters open from a Filters button (listControls.jsx).
 */
export default function PeopleTab({ data, onOpenPerson, onAddPerson, controls }) {
  const own = usePeopleControls();
  const c = controls || own;
  const { ref, cards, inlineFilters } = useListLayout();
  const today = todayLA();
  const built = useMemo(() => buildPeopleRows({
    persons: data.persons, certificates: data.certificates, homes: data.homes,
    facilities: data.facilities, today, settings: data.settings,
  }), [data.persons, data.certificates, data.homes, data.facilities, data.settings, today]);
  const view = useMemo(
    () => peopleView({ rows: built, filters: c.filters, sort: c.sort, includeInactive: c.includeInactive }),
    [built, c.filters, c.sort, c.includeInactive],
  );
  const rows = view.rows;
  const fields = peopleFilterFields(c, !inlineFilters);
  const emptyText = data.persons.length === 0 ? "No one is on the list yet. Use Add person to start." : "No one matches these filters.";
  const hiddenNote = view.inactiveHidden > 0 ? `${view.inactiveHidden} inactive hidden` : null;

  return (
    <div ref={ref}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {!inlineFilters && (
            <FiltersSheetButton activeCount={c.activeCount} matched={view.matched} noun={view.matched === 1 ? "person" : "people"} onClear={c.clearFilters}>
              {PEOPLE_COLUMNS.map((col) => <SheetField key={col.id} label={SHEET_LABELS[col.id] || col.label}>{fields[col.id]}</SheetField>)}
            </FiltersSheetButton>
          )}
          <label className="flex items-center gap-2 text-sm min-h-[44px] md:min-h-0 cursor-pointer">
            <Switch checked={c.includeInactive} onCheckedChange={c.setIncludeInactive} aria-label="Show inactive people" className="min-h-0" /> Show inactive
          </label>
        </div>
        <Button onClick={onAddPerson} className="gap-1.5"><Plus className="w-4 h-4" /> Add person</Button>
      </div>

      <div className="mb-2">
        <MatchCount
          matched={view.matched} total={view.total} noun={view.total === 1 ? "person" : "people"} note={hiddenNote}
          activeCount={c.activeCount} onClear={c.clearFilters} testId="people-count"
        />
      </div>

      {cards ? (
        <>
          <SortStrip columns={PEOPLE_COLUMNS} sort={c.sort} onSort={c.toggleSort} />
          <ul className="mt-3 grid gap-2" data-testid="people-cards">
            {rows.length === 0 && <li className="rounded-md border bg-card p-6 text-center text-sm text-muted-foreground">{emptyText}</li>}
            {rows.map((r) => (
              <li key={r.person.id}>
                <div
                  role="button" tabIndex={0} data-testid="people-row"
                  onClick={() => onOpenPerson(r.person.id)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpenPerson(r.person.id); } }}
                  className={`rounded-md border bg-card p-3 text-sm cursor-pointer active:bg-muted/40 ${r.person.active === false ? "opacity-70" : ""}`}
                >
                  <div className="font-medium break-words">{nameCell(r)}</div>
                  <dl className="mt-2 grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                    <dt className="text-muted-foreground">Everyday name</dt><dd className="break-words">{r.person.display_name || dash}</dd>
                    <dt className="text-muted-foreground">Stage</dt><dd>{stageCell(r)}</dd>
                    <dt className="text-muted-foreground">Expires</dt>
                    <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span>{r.certificate?.expiration_date ? formatDateOnly(r.certificate.expiration_date) : "—"}</span>
                      {r.certificate?.expiration_date && <ExpirationBadge status={r.status} />}
                    </dd>
                    <dt className="text-muted-foreground">Days left</dt><dd>{daysLeftText(r.daysLeft)}</dd>
                    <dt className="text-muted-foreground">Homes covered</dt><dd className="break-words">{r.homeNames.length ? r.homeNames.join(", ") : dash}</dd>
                    <dt className="text-muted-foreground">CRM login</dt><dd>{loginCell(r)}</dd>
                  </dl>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        // This box scrolls both ways, so the header row can stay at its top (see listControls.jsx HEAD_CELL).
        <div className="rounded-md border bg-card overflow-auto max-h-[calc(100vh-9rem)]" data-testid="people-scroll">
          <table className="w-full caption-bottom text-sm border-separate border-spacing-0">
            <thead>
              <tr>
                {PEOPLE_COLUMNS.map((col) => <SortHeader key={col.id} column={col.id} label={col.label} sort={c.sort} onSort={c.toggleSort} />)}
              </tr>
              {inlineFilters && (
              <tr data-testid="people-filter-row">
                <FilterCell className="min-w-[8rem]">{fields.legalName}</FilterCell>
                <FilterCell className="min-w-[6rem]">{fields.everydayName}</FilterCell>
                <FilterCell className="min-w-[9rem]">{fields.stage}</FilterCell>
                <FilterCell className="w-[9rem] min-w-[9rem]">{fields.expires}</FilterCell>
                <FilterCell className="w-[7.5rem] min-w-[7.5rem]">{fields.daysLeft}</FilterCell>
                <FilterCell className="min-w-[8rem]">{fields.homes}</FilterCell>
                <FilterCell className="w-[5rem] min-w-[5rem]">{fields.login}</FilterCell>
              </tr>
              )}
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr><td colSpan={PEOPLE_COLUMNS.length} className="text-center text-muted-foreground py-8">{emptyText}</td></tr>
              )}
              {rows.map((r) => (
                <tr
                  key={r.person.id} data-testid="people-row" onClick={() => onOpenPerson(r.person.id)}
                  className={`cursor-pointer transition-colors hover:bg-muted/40 ${r.person.active === false ? "text-muted-foreground" : ""}`}
                >
                  <td className={`${CELL} font-medium`}>{nameCell(r)}</td>
                  <td className={CELL}>{r.person.display_name || dash}</td>
                  <td className={CELL}>{stageCell(r)}</td>
                  <td className={CELL}>
                    <div className="flex flex-col gap-1">
                      <span>{r.certificate?.expiration_date ? formatDateOnly(r.certificate.expiration_date) : "—"}</span>
                      <ExpirationBadge status={r.status} />
                    </div>
                  </td>
                  <td className={`${CELL} whitespace-nowrap`}>{daysLeftText(r.daysLeft)}</td>
                  <td className={`${CELL} max-w-[260px]`}>{r.homeNames.length ? r.homeNames.join(", ") : dash}</td>
                  <td className={CELL}>{loginCell(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
