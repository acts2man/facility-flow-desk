import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Download, Loader2, RotateCcw } from "lucide-react";
import { MultiSelect } from "@/components/ui/multi-select";
import { exportCSV, exportXLSX, exportPDF } from "@/lib/reportExporters";
import { todayLA } from "@/lib/dateLA";
import {
  formerResidentsRpcArgs, defaultRange, residentName, homeLabel, hasContact, noteTypeLabel,
  formerResidentsQueryKey, formerResidentsView, NO_CONTACT, DATE_NOT_RECORDED,
  EMPTY_FILTERS, formerResidentFilterOptions, applyFormerResidentFilters, isFormerResidentFilterActive,
  formerResidentsExportPayload,
} from "@/lib/placementReports";

// A column multi-select: `null` = everything (the default). Picking every
// option again stores null, so the column counts as unfiltered.
function ColumnFilter({ label, options, value, onChange, allLabel }) {
  const all = options.map(o => o.value);
  return (
    <div className="space-y-1">
      <label className="block text-xs font-medium text-gray-500">{label}</label>
      <MultiSelect
        options={options}
        value={value ?? all}
        onChange={next => onChange(all.length && all.every(v => next.includes(v)) ? null : next)}
        showSelectAll
        allSelectedLabel={allLabel}
        placeholder="None selected"
        className="w-52"
      />
    </div>
  );
}

// Former Residents — read-only. Every rule lives in
// public.placement_report_former_residents(); this screen only picks the date
// window and the "Include deceased" box. The column filters below only narrow
// the rows the function returned (applyFormerResidentFilters). Exports use the
// rows on screen.
export default function FormerResidentsReport() {
  const initial = defaultRange();
  const [mode, setMode] = useState("last60");
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [includeDeceased, setIncludeDeceased] = useState(false);
  const [openNotes, setOpenNotes] = useState(() => new Set());
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const setFilter = (k, v) => setFilters(f => ({ ...f, [k]: v }));

  const args = formerResidentsRpcArgs({ mode, from, to, includeDeceased });
  const customIncomplete = mode === "custom" && (!from || !to);

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: formerResidentsQueryKey(args),
    enabled: !customIncomplete,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("placement_report_former_residents", args);
      if (error) throw error;
      return data || [];
    },
  });

  const view = formerResidentsView({ customIncomplete, isLoading, error, rows });
  const options = useMemo(() => formerResidentFilterOptions(rows, { includeDeceased }), [rows, includeDeceased]);
  const shown = useMemo(() => applyFormerResidentFilters(rows, filters, { includeDeceased }), [rows, filters, includeDeceased]);
  const filterActive = isFormerResidentFilterActive(filters);
  const rangeText = mode === "all" ? "All time" : mode === "custom" ? `${from || "…"} to ${to || "…"}` : `Last 60 days (${initial.from} to ${initial.to})`;

  const doExport = (fn) => {
    const { headers, rows: body } = formerResidentsExportPayload(rows, filters, { includeDeceased });
    fn({
      filename: `former-residents-${todayLA()}`,
      title: `Former Residents — ${rangeText}${includeDeceased ? " — including deceased" : ""}${filterActive ? " — filtered" : ""}`,
      headers,
      rows: body,
    });
  };

  const toggleNotes = (id) => setOpenNotes(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-2xl font-bold text-gray-900">Former Residents</h2>
        <p className="text-sm text-gray-500 mt-1">
          Discharged residents to re-approach about another of our homes. Do-not-readmit residents are never shown.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label className="text-xs font-medium text-gray-500">Discharge date</label>
          <Select value={mode} onValueChange={setMode}>
            <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="last60">Last 60 days</SelectItem>
              <SelectItem value="custom">Custom range</SelectItem>
              <SelectItem value="all">All time</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {mode === "custom" && (
          <>
            <div className="space-y-1">
              <label className="text-xs font-medium text-gray-500">From</label>
              <Input type="date" value={from} onChange={e => setFrom(e.target.value)} className="w-40" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-gray-500">To</label>
              <Input type="date" value={to} onChange={e => setTo(e.target.value)} className="w-40" />
            </div>
          </>
        )}
        <label className="flex items-center gap-2 h-10 text-sm text-gray-700 cursor-pointer">
          <Checkbox checked={includeDeceased} onCheckedChange={v => setIncludeDeceased(v === true)} />
          Include deceased
        </label>
        <div className="flex gap-2 ml-auto">
          <Button variant="outline" className="gap-2" disabled={!shown.length} onClick={() => doExport(exportCSV)}><Download className="w-4 h-4" /> CSV</Button>
          <Button variant="outline" className="gap-2" disabled={!shown.length} onClick={() => doExport(exportXLSX)}><Download className="w-4 h-4" /> Excel</Button>
          <Button variant="outline" className="gap-2" disabled={!shown.length} onClick={() => doExport(exportPDF)}><Download className="w-4 h-4" /> PDF</Button>
        </div>
      </div>

      {(view === "rows" || view === "empty") && (
        <p className="text-sm text-gray-600" data-testid="former-residents-count">
          {filterActive
            ? `${shown.length} of ${rows.length} resident${rows.length === 1 ? "" : "s"}`
            : `${rows.length} resident${rows.length === 1 ? "" : "s"}`} · {rangeText}
          {mode !== "all" && " · residents with no discharge date appear only under All time"}
        </p>
      )}

      {view === "rows" && (
        <div className="flex flex-wrap items-end gap-3" data-testid="former-residents-filters">
          <ColumnFilter label="Type" options={options.types} value={filters.types} onChange={v => setFilter("types", v)} allLabel="All types" />
          <ColumnFilter label="Home left" options={options.homes} value={filters.homes} onChange={v => setFilter("homes", v)} allLabel="All homes" />
          <ColumnFilter label="Family contact" options={options.contact} value={filters.contact} onChange={v => setFilter("contact", v)} allLabel="Any contact" />
          {[["name", "Name"], ["reason", "Reason"], ["notes", "Notes"]].map(([k, label]) => (
            <div key={k} className="space-y-1">
              <label className="block text-xs font-medium text-gray-500">{label}</label>
              <Input value={filters[k]} onChange={e => setFilter(k, e.target.value)} placeholder={`Search ${label.toLowerCase()}`} className="w-40" />
            </div>
          ))}
          {filterActive && (
            <Button variant="ghost" className="gap-2" onClick={() => setFilters(EMPTY_FILTERS)}>
              <RotateCcw className="w-4 h-4" /> Reset filters
            </Button>
          )}
        </div>
      )}

      {view === "incomplete" && <p className="text-sm text-amber-700">Pick both dates to run a custom range.</p>}
      {view === "error" && (
        <p className="text-sm text-red-600" role="alert" data-testid="former-residents-error">
          Could not load the report: {error?.message || "unknown error"}
        </p>
      )}

      {view === "loading" && (
        <div className="p-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-gray-400" /></div>
      )}
      {view === "empty" && (
        <Card>
          <p className="p-8 text-center text-sm text-gray-500" data-testid="former-residents-empty">No former residents match these filters.</p>
        </Card>
      )}
      {view === "rows" && shown.length === 0 && (
        <Card>
          <p className="p-8 text-center text-sm text-gray-500" data-testid="former-residents-filtered-empty">No residents match the column filters.</p>
        </Card>
      )}
      {view === "rows" && shown.length > 0 && (
        <Card>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Home left</th>
                  <th className="px-3 py-2">Discharge date</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2 min-w-[220px]">Reason</th>
                  <th className="px-3 py-2 min-w-[260px]">Notes</th>
                  <th className="px-3 py-2">Family / responsible party</th>
                  <th className="px-3 py-2">Days since</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 align-top">
                {shown.map(r => {
                  const notes = Array.isArray(r.notes) ? r.notes : [];
                  const expanded = openNotes.has(r.resident_id);
                  const visibleNotes = expanded ? notes : notes.slice(0, 1);
                  return (
                    <tr key={r.resident_id}>
                      <td className="px-3 py-2 font-medium text-gray-900 whitespace-nowrap">
                        {residentName(r)}
                        {r.is_deceased && <Badge variant="secondary" className="ml-2">Deceased</Badge>}
                      </td>
                      <td className="px-3 py-2 text-gray-700">{homeLabel(r)}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{r.discharge_date || <span className="text-gray-400">{DATE_NOT_RECORDED}</span>}</td>
                      <td className="px-3 py-2 capitalize">{r.discharge_type || <span className="text-gray-400">—</span>}</td>
                      <td className="px-3 py-2 whitespace-pre-line text-gray-700">{r.discharge_reason || <span className="text-gray-400">—</span>}</td>
                      <td className="px-3 py-2 text-gray-700">
                        {notes.length === 0 ? <span className="text-gray-400">—</span> : (
                          <div className="space-y-2">
                            {visibleNotes.map((n, i) => (
                              <div key={i} className="whitespace-pre-line">
                                <span className={`text-xs font-semibold ${n.discharge_related ? "text-amber-700" : "text-gray-500"}`}>
                                  {noteTypeLabel(n.note_type)}{n.created_at ? ` · ${String(n.created_at).slice(0, 10)}` : ""}
                                </span>
                                <div>{n.body}</div>
                              </div>
                            ))}
                            {notes.length > 1 && (
                              <button type="button" className="text-xs text-primary hover:underline" onClick={() => toggleNotes(r.resident_id)}>
                                {expanded ? "Show fewer" : `Show all ${notes.length} notes`}
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-gray-700">
                        {hasContact(r) ? (
                          <div className="space-y-0.5">
                            <div className="font-medium">{r.responsible_party_name || "—"}</div>
                            {r.responsible_party_relationship && <div className="text-xs text-gray-500">{r.responsible_party_relationship}</div>}
                            {r.responsible_party_phone && <div>{r.responsible_party_phone}</div>}
                            {r.responsible_party_email && <div className="break-all">{r.responsible_party_email}</div>}
                          </div>
                        ) : <span className="text-gray-400">{NO_CONTACT}</span>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">{r.days_since_discharge ?? <span className="text-gray-400">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
