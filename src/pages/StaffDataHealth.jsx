import { filterAll } from "@/lib/paginatedFetch";
import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  CheckCircle2, XCircle, Download, HeartPulse, ArrowUp, ArrowDown, ChevronsUpDown,
  Ban, ShieldAlert, CalendarClock, MailWarning,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { formatDateOnly, formatDateTimePT } from "@/lib/timezone";
import { exportCSV } from "@/lib/reportExporters";
import {
  loadStaffDataHealth,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_NOT_SET,
} from "@/lib/staffDataHealth";
import { getFutureAssignmentsForStaffIds } from "@/lib/doNotRehireData";

// Green check ("On file") / red MISSING cell used by every boolean info column.
function Indicator({ ok }) {
  return ok ? (
    <span className="inline-flex items-center gap-1 text-emerald-600" title="On file">
      <CheckCircle2 className="w-4 h-4" />
      <span className="sr-only">On file</span>
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-red-600 font-medium" title="Missing">
      <XCircle className="w-4 h-4" />
      <span className="text-xs">MISSING</span>
    </span>
  );
}

// The Email column is TRI-state, not a boolean. "No email" and "Email bouncing"
// are different problems with different fixes, and collapsing them is exactly how
// eight undelivered timesheet links went unnoticed: contact_email was filled in,
// so the column showed a green check while every message was being rejected.
//   on file  → green check
//   BOUNCING → amber, with the reason and the date it started on hover
//   MISSING  → red, unchanged
function EmailIndicator({ row }) {
  if (row.emailBouncing) {
    const since = row.emailBouncedAt ? formatDateOnly(row.emailBouncedAt) : null;
    const reason = row.emailBounceReason === "complaint" ? "marked as spam" : "hard bounce";
    return (
      <span
        className="inline-flex items-center gap-1 text-amber-600 font-medium"
        title={[
          `${row.emailAddress || "This address"} is not accepting our mail (${reason}).`,
          since ? `Bouncing since ${since}.` : null,
          row.emailBounceDetail || null,
          "Edit the address on their staff profile to clear this and try again.",
        ].filter(Boolean).join(" ")}
      >
        <MailWarning className="w-4 h-4" />
        <span className="text-xs">BOUNCING</span>
      </span>
    );
  }
  return <Indicator ok={row.email} />;
}

function SummaryCard({ label, value, tone }) {
  const toneClass =
    tone === "danger"
      ? "text-red-600"
      : tone === "warn"
      ? "text-amber-600"
      : "text-foreground";
  return (
    <Card>
      <CardContent className="p-4">
        <div className={`text-2xl font-bold ${toneClass}`}>{value}</div>
        <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
      </CardContent>
    </Card>
  );
}

// ── DO NOT REHIRE cleanup queue ──────────────────────────────────────────────
// Flagging a staff member NEVER deletes their existing schedule_assignment rows
// (that is deliberate — a human removes them by hand). This section lists every
// flagged person who still holds FUTURE shifts and exactly which ones (date +
// home), so those shifts can be pulled off the board manually.
function DoNotRehireSection() {
  const { data: flaggedStaff = [], isLoading } = useQuery({
    queryKey: ["staff", "do-not-rehire"],
    queryFn: () => filterAll("Staff", { do_not_rehire: true }, "last_name"),
  });

  const flaggedIds = useMemo(() => flaggedStaff.map((s) => s.id), [flaggedStaff]);

  const { data: futureRows = [], isLoading: loadingRows } = useQuery({
    queryKey: ["dnr-future-rows", flaggedIds],
    queryFn: () => getFutureAssignmentsForStaffIds(flaggedIds),
    enabled: flaggedIds.length > 0,
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });
  const facilityName = useMemo(() => {
    const m = {};
    facilities.forEach((f) => { m[f.id] = (f.name || "").replace(/^#\d+\s*/, "").trim(); });
    return m;
  }, [facilities]);

  const rowsByStaff = useMemo(() => {
    const m = {};
    futureRows.forEach((r) => { (m[r.staff_id] ||= []).push(r); });
    return m;
  }, [futureRows]);

  const totalFutureShifts = futureRows.length;
  const staffWithShifts = flaggedStaff.filter((s) => (rowsByStaff[s.id] || []).length > 0).length;

  return (
    <section className="mt-10">
      <div className="flex items-center gap-2 mb-1">
        <Ban className="w-5 h-5 text-red-600" />
        <h2 className="text-lg font-semibold text-red-700">DO NOT REHIRE — cleanup queue</h2>
      </div>
      <p className="text-sm text-muted-foreground mb-4">
        Flagging a staff member never deletes their existing shifts — those rows stay on the schedule
        (marked red) and must be removed by hand. Each person below still holds future shifts that need to be pulled.
      </p>

      {/* Summary tiles */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-5">
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <Ban className="w-6 h-6 text-red-600 shrink-0" />
            <div>
              <p className="text-xs text-muted-foreground">Flagged DO NOT REHIRE</p>
              <p className="text-2xl font-bold text-red-700">{flaggedStaff.length}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <ShieldAlert className="w-6 h-6 text-red-600 shrink-0" />
            <div>
              <p className="text-xs text-muted-foreground">Flagged with future shifts</p>
              <p className="text-2xl font-bold text-red-700">{staffWithShifts}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <CalendarClock className="w-6 h-6 text-red-600 shrink-0" />
            <div>
              <p className="text-xs text-muted-foreground">Future shifts to remove manually</p>
              <p className="text-2xl font-bold text-red-700">{totalFutureShifts}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-10"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : flaggedStaff.length === 0 ? (
        <EmptyState icon={ShieldAlert} title="No flagged staff" description="No staff members are flagged DO NOT REHIRE." />
      ) : (
        <div className="rounded-lg border overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Staff</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Flagged</TableHead>
                <TableHead className="text-center">Future shifts</TableHead>
                <TableHead>Remaining shifts (remove manually)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {flaggedStaff.map((s) => {
                const rows = rowsByStaff[s.id] || [];
                return (
                  <TableRow key={s.id} className="align-top">
                    <TableCell className="font-medium whitespace-nowrap">
                      <Link to={`/staff/${s.id}`} className="hover:underline text-foreground">
                        {s.first_name} {s.last_name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-[240px]">
                      {s.do_not_rehire_reason || "—"}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {s.do_not_rehire_at ? formatDateTimePT(s.do_not_rehire_at) : "—"}
                    </TableCell>
                    <TableCell className="text-center">
                      {loadingRows && flaggedIds.length > 0 ? (
                        <span className="text-xs text-muted-foreground">…</span>
                      ) : rows.length > 0 ? (
                        <Badge variant="outline" className="bg-red-600 text-white font-bold">{rows.length}</Badge>
                      ) : (
                        <Badge variant="outline" className="bg-emerald-100 text-emerald-700">0</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {rows.length === 0 ? (
                        <span className="text-muted-foreground">None — nothing to clean up.</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {rows.slice(0, 12).map((r) => (
                            <span key={r.id} className="inline-flex items-center rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-red-700">
                              {formatDateOnly(r.service_date)} · {facilityName[r.facility_id] || "Home"}
                            </span>
                          ))}
                          {rows.length > 12 && (
                            <span className="inline-flex items-center text-muted-foreground">+{rows.length - 12} more</span>
                          )}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

// Column registry — `key` drives sorting; `sortVal` extracts the comparable.
// Booleans sort so that MISSING (false) is "smaller"; the default worst-first
// sort surfaces gaps at the top when a boolean column is chosen descending.
const COLUMNS = [
  { key: "name", label: "Name", sortVal: (r) => r.name.toLowerCase(), align: "left" },
  { key: "home", label: "Home", sortVal: (r) => r.home.toLowerCase(), align: "left" },
  { key: "status", label: "Status", sortVal: (r) => r.status, align: "left" },
  // Sorts worst-first within the column: missing (0) < bouncing (1) < on file (2).
  // A bouncing address ranks above no address at all because at least an address
  // is on record to correct.
  { key: "email", label: "Email", sortVal: (r) => (r.email ? 2 : r.emailBouncing ? 1 : 0), align: "center" },
  { key: "phone", label: "Phone", sortVal: (r) => (r.phone ? 1 : 0), align: "center" },
  { key: "payRate", label: "Pay Rate", sortVal: (r) => (r.payRate ? 1 : 0), align: "center" },
  { key: "paymentMethod", label: "Payment Method", sortVal: (r) => r.paymentMethodLabel, align: "left" },
  { key: "ach", label: "ACH", sortVal: (r) => (r.ach ? 1 : 0), align: "center" },
  { key: "w9", label: "W-9", sortVal: (r) => (r.w9 ? 1 : 0), align: "center" },
  { key: "crmLogin", label: "CRM Login", sortVal: (r) => (r.crmLogin ? 1 : 0), align: "center" },
  { key: "shifts30", label: "Shifts (30d)", sortVal: (r) => r.shifts30, align: "right" },
  { key: "lastScheduled", label: "Last Scheduled", sortVal: (r) => r.lastScheduled || "", align: "left" },
];

const STATUS_LABEL = (s) =>
  s === "active" ? "Active" : s === "on_leave" ? "On Leave" : s === "inactive" ? "Inactive" : s;

export default function StaffDataHealth() {
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["staff-data-health"],
    queryFn: loadStaffDataHealth,
  });
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const rows = data?.rows || [];

  const [homeFilter, setHomeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("active"); // default: Active only
  const [methodFilter, setMethodFilter] = useState("all");
  const [onlyIncomplete, setOnlyIncomplete] = useState(false);
  // Default sort: most missing fields first (worst records on top).
  const [sort, setSort] = useState({ key: null, dir: "desc" });

  // Summary cards — computed live over the full staff population (not the
  // filtered view), so they read as org-wide setup-health metrics.
  const summary = useMemo(() => {
    const active = rows.filter((r) => r.status === "active").length;
    return {
      active,
      // "Missing email" counts genuinely-absent addresses only; a bouncing one
      // gets its own tile so the two never hide inside a single number.
      missingEmail: rows.filter((r) => !r.email && !r.emailBouncing).length,
      emailBouncing: rows.filter((r) => r.emailBouncing).length,
      missingPhone: rows.filter((r) => !r.phone).length,
      missingPayRate: rows.filter((r) => !r.payRate).length,
      onLiveCheck: rows.filter((r) => r.paymentMethod === "live_check").length,
      missingAch: rows.filter((r) => !r.ach).length,
    };
  }, [rows]);

  const filtered = useMemo(() => {
    let list = rows.filter((r) => {
      if (homeFilter === "__none__") {
        if (r.facilityId) return false;
      } else if (homeFilter !== "all" && r.facilityId !== homeFilter) {
        return false;
      }
      if (statusFilter === "active" && r.status !== "active") return false;
      if (statusFilter === "inactive" && r.status === "active") return false;
      if (methodFilter === "__none__" && r.paymentMethod) return false;
      if (
        methodFilter !== "all" &&
        methodFilter !== "__none__" &&
        r.paymentMethod !== methodFilter
      )
        return false;
      if (onlyIncomplete && r.missingCount === 0) return false;
      return true;
    });

    const col = sort.key ? COLUMNS.find((c) => c.key === sort.key) : null;
    const cmp = (a, b) => {
      // Default (no explicit column): worst-first by missing count, then name.
      if (!col) {
        if (b.missingCount !== a.missingCount) return b.missingCount - a.missingCount;
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      }
      const av = col.sortVal(a);
      const bv = col.sortVal(b);
      let c;
      if (typeof av === "number" && typeof bv === "number") c = av - bv;
      else c = String(av).localeCompare(String(bv));
      if (c === 0) c = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      return sort.dir === "asc" ? c : -c;
    };
    return [...list].sort(cmp);
  }, [rows, homeFilter, statusFilter, methodFilter, onlyIncomplete, sort]);

  const toggleSort = (key) =>
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key, dir: "asc" },
    );

  const handleExport = () => {
    const headers = COLUMNS.map((c) => c.label);
    const yesNo = (b) => (b ? "On file" : "MISSING");
    const exportRows = filtered.map((r) => [
      r.name,
      r.home,
      STATUS_LABEL(r.status),
      // Export must carry the same three states as the screen — "MISSING" for a
      // bouncing address would send someone hunting for an address that is there.
      r.emailBouncing
        ? `BOUNCING${r.emailBouncedAt ? ` since ${formatDateOnly(r.emailBouncedAt)}` : ""}`
        : yesNo(r.email),
      yesNo(r.phone),
      yesNo(r.payRate), // "On file"/"MISSING" — never a pay amount
      r.paymentMethodLabel,
      yesNo(r.ach), // "On file"/"MISSING" — never ACH digits
      yesNo(r.w9),
      yesNo(r.crmLogin),
      r.shifts30,
      r.lastScheduled ? formatDateOnly(r.lastScheduled) : "",
    ]);
    exportCSV({
      filename: `staff-data-health-${data?.today || "export"}`,
      headers,
      rows: exportRows,
    });
  };

  const SortIcon = ({ colKey }) => {
    if (sort.key !== colKey) return <ChevronsUpDown className="w-3 h-3 opacity-40" />;
    return sort.dir === "asc" ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />;
  };

  return (
    <div>
      <PageHeader
        title="Staff Data Health"
        description="Missing contact, pay-setup, and scheduling info per staff member — no pay amounts shown."
      >
        <Button variant="outline" onClick={handleExport} disabled={filtered.length === 0}>
          <Download className="w-4 h-4 mr-1.5" />
          Export CSV
        </Button>
      </PageHeader>

      {/* Summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-7 gap-3 mb-5">
        <SummaryCard label="Active staff" value={summary.active} />
        <SummaryCard label="Missing email" value={summary.missingEmail} tone={summary.missingEmail ? "danger" : "default"} />
        <SummaryCard label="Email bouncing" value={summary.emailBouncing} tone={summary.emailBouncing ? "warn" : "default"} />
        <SummaryCard label="Missing phone" value={summary.missingPhone} tone={summary.missingPhone ? "danger" : "default"} />
        <SummaryCard label="Missing pay rate" value={summary.missingPayRate} tone={summary.missingPayRate ? "danger" : "default"} />
        <SummaryCard label="On live check" value={summary.onLiveCheck} tone={summary.onLiveCheck ? "warn" : "default"} />
        <SummaryCard label="Missing ACH" value={summary.missingAch} tone={summary.missingAch ? "danger" : "default"} />
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 mb-4 flex-wrap">
        <Select value={homeFilter} onValueChange={setHomeFilter}>
          <SelectTrigger className="w-52"><SelectValue placeholder="All Homes" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Homes</SelectItem>
            <SelectItem value="__none__">Unassigned</SelectItem>
            {facilities.map((f) => (
              <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
            <SelectItem value="all">All</SelectItem>
          </SelectContent>
        </Select>

        <Select value={methodFilter} onValueChange={setMethodFilter}>
          <SelectTrigger className="w-44"><SelectValue placeholder="All payment methods" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All payment methods</SelectItem>
            {Object.entries(PAYMENT_METHOD_LABELS).map(([val, label]) => (
              <SelectItem key={val} value={val}>{label}</SelectItem>
            ))}
            <SelectItem value="__none__">{PAYMENT_METHOD_NOT_SET}</SelectItem>
          </SelectContent>
        </Select>

        <div className="flex items-center gap-2">
          <Switch id="only-incomplete" checked={onlyIncomplete} onCheckedChange={setOnlyIncomplete} />
          <Label htmlFor="only-incomplete" className="text-sm cursor-pointer">Show only incomplete</Label>
        </div>

        <span className="text-sm text-muted-foreground ml-auto">
          {filtered.length} staff member{filtered.length !== 1 ? "s" : ""}
        </span>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : isError ? (
        <EmptyState icon={HeartPulse} title="Couldn't load staff data health" description={error?.message || "Unexpected error."} />
      ) : filtered.length === 0 ? (
        <EmptyState icon={HeartPulse} title="No staff match these filters" description="Adjust the filters above to see staff records." />
      ) : (
        <div className="rounded-lg border overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                {COLUMNS.map((c) => (
                  <TableHead
                    key={c.key}
                    className={`cursor-pointer select-none whitespace-nowrap ${
                      c.align === "center" ? "text-center" : c.align === "right" ? "text-right" : ""
                    }`}
                    onClick={() => toggleSort(c.key)}
                  >
                    <span className={`inline-flex items-center gap-1 ${c.align === "center" ? "justify-center" : ""}`}>
                      {c.label}
                      <SortIcon colKey={c.key} />
                    </span>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium whitespace-nowrap">
                    <Link to={`/staff/${r.id}`} className="hover:underline text-foreground">{r.name}</Link>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground whitespace-nowrap">{r.home}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className={r.status === "active" ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-500"}>
                      {STATUS_LABEL(r.status)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-center"><EmailIndicator row={r} /></TableCell>
                  <TableCell className="text-center"><Indicator ok={r.phone} /></TableCell>
                  <TableCell className="text-center"><Indicator ok={r.payRate} /></TableCell>
                  <TableCell className="whitespace-nowrap">
                    {r.paymentMethod ? (
                      <span className="text-sm">{r.paymentMethodLabel}</span>
                    ) : (
                      <span className="text-sm text-red-600">{PAYMENT_METHOD_NOT_SET}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-center"><Indicator ok={r.ach} /></TableCell>
                  <TableCell className="text-center"><Indicator ok={r.w9} /></TableCell>
                  <TableCell className="text-center"><Indicator ok={r.crmLogin} /></TableCell>
                  <TableCell className="text-right tabular-nums">{r.shifts30}</TableCell>
                  <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                    {r.lastScheduled ? formatDateOnly(r.lastScheduled) : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <DoNotRehireSection />
    </div>
  );
}
