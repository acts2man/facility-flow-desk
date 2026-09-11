import React, { useEffect, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useAuth } from "@/lib/AuthContext";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { format, parseISO } from "date-fns";

// Leadership-only, mirroring the same role set the migration's
// _is_accounting_exceptions_leadership() RLS predicate uses (which in turn
// mirrors _can_read_audit_log()): executive_director, app_manager,
// it_department, compliance_manager. The real enforcement is server-side RLS
// on accounting_exception and the SECURITY DEFINER RPCs — this client check
// only keeps the wrong audience from seeing the page at all.
const LEADERSHIP_ROLES = ["executive_director", "app_manager", "it_department", "compliance_manager"];

const SEVERITY_COLOR = {
  high: "bg-red-100 text-red-800",
  medium: "bg-amber-100 text-amber-800",
  low: "bg-slate-100 text-slate-700",
};

const STATUS_COLOR = {
  open: "bg-red-50 text-red-700 border-red-200",
  resolved: "bg-green-50 text-green-700 border-green-200",
  not_an_error: "bg-slate-50 text-slate-600 border-slate-200",
};

export default function AccountingExceptions() {
  const { functionalRole } = useAuth();
  const allowed = LEADERSHIP_ROLES.includes(String(functionalRole || "").toLowerCase());

  const [rows, setRows] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [severityFilter, setSeverityFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("open");
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState(null);

  const load = async () => {
    setIsLoading(true);
    setError(null);
    try {
      let query = supabase.from("accounting_exception").select("*").order("severity", { ascending: false }).order("first_seen_at", { ascending: false });
      if (statusFilter !== "all") query = query.eq("status", statusFilter);
      const { data, error: err } = await query.limit(1000);
      if (err) throw err;
      setRows(data || []);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (allowed) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, statusFilter]);

  const runScan = async () => {
    setScanning(true);
    setError(null);
    try {
      const { error: err } = await supabase.rpc("accounting_exceptions_scan_and_persist");
      if (err) throw err;
      await load();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setScanning(false);
    }
  };

  const resolve = async (id, status) => {
    try {
      const note = status === "not_an_error" ? window.prompt("Why is this not an error? (optional)") || null : null;
      const { error: err } = await supabase.rpc("resolve_accounting_exception", { p_id: id, p_status: status, p_note: note });
      if (err) throw err;
      await load();
    } catch (e) {
      setError(e.message || String(e));
    }
  };

  if (!allowed) {
    return (
      <div className="p-8">
        <Card><CardContent className="p-8 text-center text-muted-foreground">
          Accounting Exceptions is Leadership-only (Executive Director, App Manager, IT, or Compliance Manager).
        </CardContent></Card>
      </div>
    );
  }

  const types = Array.from(new Set(rows.map(r => r.exception_type))).sort();
  const filtered = rows.filter(r =>
    (severityFilter === "all" || r.severity === severityFilter) &&
    (typeFilter === "all" || r.exception_type === typeFilter)
  );

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader
        title="Accounting Exceptions"
        description="Leadership-only detection layer over checks/payouts, expense coding, deposits/billing, bank rec, corrections and billing setup. Detection only — resolving here never writes to billing tables."
      />

      {error && (
        <Card className="border-red-200"><CardContent className="p-4 text-sm text-red-700">{error}</CardContent></Card>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={runScan} disabled={scanning}>{scanning ? "Scanning…" : "Run scan now"}</Button>

        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-40"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="resolved">Resolved</SelectItem>
            <SelectItem value="not_an_error">Not an error</SelectItem>
            <SelectItem value="all">All</SelectItem>
          </SelectContent>
        </Select>

        <Select value={severityFilter} onValueChange={setSeverityFilter}>
          <SelectTrigger className="w-36"><SelectValue placeholder="Severity" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All severities</SelectItem>
            <SelectItem value="high">High</SelectItem>
            <SelectItem value="medium">Medium</SelectItem>
            <SelectItem value="low">Low</SelectItem>
          </SelectContent>
        </Select>

        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="w-64"><SelectValue placeholder="Rule" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All rules</SelectItem>
            {types.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
          </SelectContent>
        </Select>

        <span className="text-sm text-muted-foreground">{filtered.length} of {rows.length} shown</span>
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 text-center text-muted-foreground">Loading…</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Severity</TableHead>
                  <TableHead>Rule</TableHead>
                  <TableHead>Detail</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>First seen</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map(r => (
                  <TableRow key={r.id}>
                    <TableCell><Badge className={SEVERITY_COLOR[r.severity] || ""}>{r.severity}</Badge></TableCell>
                    <TableCell className="font-mono text-xs">{r.exception_type}</TableCell>
                    <TableCell className="max-w-md text-sm">
                      {r.link ? <a href={r.link} className="underline">{r.detail}</a> : r.detail}
                    </TableCell>
                    <TableCell>{r.amount != null ? `$${Number(r.amount).toFixed(2)}` : "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {r.first_seen_at ? format(parseISO(r.first_seen_at), "MMM d, yyyy") : "—"}
                    </TableCell>
                    <TableCell><Badge variant="outline" className={STATUS_COLOR[r.status] || ""}>{r.status}</Badge></TableCell>
                    <TableCell className="space-x-2">
                      {r.status !== "resolved" && (
                        <Button size="sm" variant="outline" onClick={() => resolve(r.id, "resolved")}>Resolved</Button>
                      )}
                      {r.status !== "not_an_error" && (
                        <Button size="sm" variant="outline" onClick={() => resolve(r.id, "not_an_error")}>Not an error</Button>
                      )}
                      {r.status !== "open" && (
                        <Button size="sm" variant="ghost" onClick={() => resolve(r.id, "open")}>Reopen</Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
                {filtered.length === 0 && (
                  <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground p-8">No exceptions match these filters.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
