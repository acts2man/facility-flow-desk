import React, { useEffect, useMemo, useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, AlertTriangle, RefreshCw, Inbox, Search, ListFilter, X, Archive } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { StatusBadge, PriorityBadge } from "./TicketBadges";
import { categoryLabel, statusLabelForViewer, STATUS_CONFIG, TICKET_CATEGORIES } from "./supportConstants";
import { formatTimestamp } from "@/lib/dates";
import { fetchAllTickets, fetchUserProfilesByIds } from "./supportApi";

const ALL_STATUSES = Object.keys(STATUS_CONFIG);
// Default: only tickets still needing work. Resolved and closed start unchecked
// (owner decision 2026-12-16); tick them in the status filter to see them.
const FINISHED_STATUSES = ["resolved", "closed"];
const DEFAULT_STATUSES = ALL_STATUSES.filter((s) => !FINISHED_STATUSES.includes(s));

function StatusFilter({ selected, onChange }) {
  const toggle = (status) => {
    if (selected.includes(status)) {
      onChange(selected.filter((s) => s !== status));
    } else {
      onChange([...selected, status]);
    }
  };
  const label =
    selected.length === ALL_STATUSES.length
      ? "All statuses"
      : selected.length === 0
      ? "No statuses"
      : `${selected.length} status${selected.length === 1 ? "" : "es"}`;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className="justify-start gap-2 min-w-[10rem]">
          <ListFilter className="w-4 h-4" />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-2">
        <div className="flex items-center justify-between px-1 pb-2 mb-1 border-b border-border">
          <span className="text-xs font-medium text-muted-foreground">Filter by status</span>
          <button
            type="button"
            className="text-xs text-primary hover:underline"
            onClick={() => onChange(selected.length === ALL_STATUSES.length ? [] : ALL_STATUSES)}
          >
            {selected.length === ALL_STATUSES.length ? "Clear" : "All"}
          </button>
        </div>
        <div className="space-y-1">
          {ALL_STATUSES.map((status) => (
            <label
              key={status}
              className="flex items-center gap-2 px-1 py-1.5 rounded-md hover:bg-muted cursor-pointer"
            >
              <Checkbox
                checked={selected.includes(status)}
                onCheckedChange={() => toggle(status)}
              />
              <span className="text-sm">{statusLabelForViewer(status, { isAdmin: true })}</span>
            </label>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default function ManageQueue() {
  const navigate = useNavigate();
  const [tickets, setTickets] = useState([]);
  const [assigneeMap, setAssigneeMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [statusFilter, setStatusFilter] = useState(DEFAULT_STATUSES);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [searchText, setSearchText] = useState("");
  // Archived tickets are hidden by default; switch to the "Archived" view to see them.
  const [view, setView] = useState("active"); // 'active' | 'archived'

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await fetchAllTickets();
      setTickets(rows);
      const assigneeIds = rows.map((t) => t.assigned_to).filter(Boolean);
      const map = await fetchUserProfilesByIds(assigneeIds);
      setAssigneeMap(map);
    } catch (err) {
      setError(err?.message || "Failed to load the ticket queue.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const archivedCount = useMemo(() => tickets.filter((t) => t.archived_at).length, [tickets]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return tickets.filter((t) => {
      // Archived is hidden by default; the "Archived" view shows only archived.
      if (view === "archived" ? !t.archived_at : !!t.archived_at) return false;
      if (statusFilter.length > 0 && !statusFilter.includes(t.status)) return false;
      if (categoryFilter !== "all" && t.category !== categoryFilter) return false;
      if (q) {
        const haystack = [t.ticket_number, t.subject, t.reporter_name]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [tickets, view, statusFilter, categoryFilter, searchText]);

  const assigneeName = (t) => {
    if (!t.assigned_to) return null;
    return assigneeMap[t.assigned_to]?.full_name || "Assigned";
  };

  const filtersActive =
    searchText.trim() !== "" ||
    categoryFilter !== "all" ||
    statusFilter.length !== DEFAULT_STATUSES.length ||
    !DEFAULT_STATUSES.every((s) => statusFilter.includes(s));

  const resetFilters = () => {
    setStatusFilter(DEFAULT_STATUSES);
    setCategoryFilter("all");
    setSearchText("");
  };

  return (
    <div className="space-y-4">
      {/* Active / Archived segmented control */}
      <div className="inline-flex rounded-md border border-border p-0.5 bg-muted/30">
        {[
          { key: "active", label: "Active" },
          { key: "archived", label: `Archived${archivedCount ? ` (${archivedCount})` : ""}` },
        ].map((seg) => (
          <button
            key={seg.key}
            type="button"
            onClick={() => setView(seg.key)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-[5px] transition-colors ${
              view === seg.key ? "bg-background shadow-sm font-medium" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {seg.key === "archived" && <Archive className="w-3.5 h-3.5" />}
            {seg.label}
          </button>
        ))}
      </div>

      {/* Filter bar */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <StatusFilter selected={statusFilter} onChange={setStatusFilter} />

        <Select value={categoryFilter} onValueChange={setCategoryFilter}>
          <SelectTrigger className="sm:w-56">
            <SelectValue placeholder="All categories" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All categories</SelectItem>
            {TICKET_CATEGORIES.map((c) => (
              <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="relative flex-1 min-w-[12rem]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search ticket #, subject, or reporter…"
            className="pl-8"
          />
        </div>

        {filtersActive && (
          <Button variant="ghost" size="sm" onClick={resetFilters} className="gap-1">
            <X className="w-4 h-4" /> Reset
          </Button>
        )}
        <Button variant="outline" size="icon" onClick={load} title="Refresh">
          <RefreshCw className="w-4 h-4" />
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="w-5 h-5 mr-2 animate-spin" />
          Loading queue…
        </div>
      ) : error ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 text-center">
            <AlertTriangle className="w-8 h-8 text-destructive mb-3" />
            <p className="text-sm text-foreground font-medium mb-1">Couldn't load the queue</p>
            <p className="text-sm text-muted-foreground mb-4">{error}</p>
            <Button variant="outline" size="sm" onClick={load}>
              <RefreshCw className="w-4 h-4 mr-2" /> Retry
            </Button>
          </CardContent>
        </Card>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-14 text-center">
            <Inbox className="w-10 h-10 text-muted-foreground/60 mb-3" />
            <p className="text-sm text-foreground font-medium mb-1">
              {tickets.length === 0 ? "No tickets yet" : "No tickets match your filters"}
            </p>
            <p className="text-sm text-muted-foreground">
              {tickets.length === 0
                ? "New support tickets will appear here as they come in."
                : "Try adjusting or resetting the filters above."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Ticket</TableHead>
                    <TableHead>Reporter</TableHead>
                    <TableHead>Subject</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Priority</TableHead>
                    <TableHead>Assigned</TableHead>
                    <TableHead>Updated</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((t) => {
                    const name = assigneeName(t);
                    return (
                      <TableRow
                        key={t.id}
                        className="cursor-pointer"
                        onClick={() => navigate(`/support/${t.id}`)}
                      >
                        <TableCell className="font-medium whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            {t.ticket_number || "—"}
                            {t.archived_at && (
                              <Badge variant="outline" className="bg-slate-100 text-slate-600 border-slate-300 text-[10px] px-1 py-0">
                                <Archive className="w-2.5 h-2.5 mr-0.5" />Archived
                              </Badge>
                            )}
                          </span>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{t.reporter_name || "—"}</TableCell>
                        <TableCell className="max-w-xs truncate">{t.subject}</TableCell>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {categoryLabel(t.category)}
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={t.status} label={statusLabelForViewer(t.status, { isAdmin: true })} />
                        </TableCell>
                        <TableCell><PriorityBadge priority={t.priority} /></TableCell>
                        <TableCell className="whitespace-nowrap">
                          {name ? (
                            <span>{name}</span>
                          ) : (
                            <span className="text-muted-foreground italic">Unassigned</span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {formatTimestamp(t.updated_at)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
