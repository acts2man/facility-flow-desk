import React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Search, PlayCircle, RotateCcw } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";

export default function ReportFilters({ filters, setFilters, onRun, onReset, residents, facilities, llcs, payerAliases = [], isLoading }) {
  const set = (k, v) => setFilters(f => ({ ...f, [k]: v }));

  // Payer options come from PayerAlias records (the same entity the row payer is
  // resolved to via resident → active billing profile → payer alias). Option
  // value = PayerAlias.id, which is exactly the key the results filter compares
  // against — no id-vs-name/code mismatch. Sorted by display name.
  const payerOptions = [...payerAliases]
    .filter(a => a && a.id)
    .sort((a, b) => (a.alias || "").localeCompare(b.alias || ""));

  return (
    <Card className="mb-5">
      <CardContent className="pt-4 pb-4">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 mb-3">

          {/* Resident */}
          <div>
            <Label className="text-xs mb-1 block">Resident</Label>
            <Select value={filters.resident_id} onValueChange={v => set("resident_id", v)}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="All Residents" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Residents</SelectItem>
                {residents.map(r => (
                  <SelectItem key={r.id} value={r.id}>{r.first_name} {r.last_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Payer (resolved via resident → active billing profile → payer alias) */}
          <div>
            <Label className="text-xs mb-1 block">Payer</Label>
            <Select value={filters.payer_alias_id} onValueChange={v => set("payer_alias_id", v)}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="All Payers" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Payers</SelectItem>
                {payerOptions.map(a => (
                  <SelectItem key={a.id} value={a.id}>{a.alias}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Facility */}
          <div>
            <Label className="text-xs mb-1 block">Facility / Home</Label>
            <Select value={filters.facility_id} onValueChange={v => set("facility_id", v)}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="All Facilities" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Facilities</SelectItem>
                {facilities.map(f => (
                  <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* LLC */}
          <div>
            <Label className="text-xs mb-1 block">LLC / Entity</Label>
            <Select value={filters.llc_id} onValueChange={v => set("llc_id", v)}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="All LLCs" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All LLCs</SelectItem>
                {sortLlcsByLabel(llcs).map(l => (
                  <SelectItem key={l.id} value={l.llc_id || l.id}>{llcShortName(l)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Transaction Type */}
          <div>
            <Label className="text-xs mb-1 block">Transaction Type</Label>
            <Select value={filters.tx_type} onValueChange={v => set("tx_type", v)}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="invoices">Invoices</SelectItem>
                <SelectItem value="payments">Payments</SelectItem>
                <SelectItem value="credit_memos">Credit Memos</SelectItem>
                <SelectItem value="voids">Voids</SelectItem>
                <SelectItem value="deletions">Deleted (Audit)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Scope */}
          <div>
            <Label className="text-xs mb-1 block">Scope</Label>
            <Select value={filters.scope} onValueChange={v => set("scope", v)}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="company">Company-Wide</SelectItem>
                <SelectItem value="llc">By LLC</SelectItem>
                <SelectItem value="facility">By Facility</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Date From */}
          <div>
            <Label className="text-xs mb-1 block">Date From</Label>
            <Input type="date" className="h-8 text-xs" value={filters.date_from} onChange={e => set("date_from", e.target.value)} />
          </div>

          {/* Date To */}
          <div>
            <Label className="text-xs mb-1 block">Date To</Label>
            <Input type="date" className="h-8 text-xs" value={filters.date_to} onChange={e => set("date_to", e.target.value)} />
          </div>
        </div>

        {/* Reference search */}
        <div className="flex flex-col sm:flex-row gap-3 items-end max-sm:items-stretch">
          <div className="flex-1">
            <Label className="text-xs mb-1 block">Reference / Search</Label>
            <div className="relative">
              <Search className="absolute left-2.5 top-2 w-3.5 h-3.5 text-muted-foreground" />
              <Input
                placeholder="Invoice #, resident name, payer..."
                className="pl-8 h-8 text-xs"
                value={filters.search}
                onChange={e => set("search", e.target.value)}
              />
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="h-8" onClick={onReset}>
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" />Reset
            </Button>
            <Button size="sm" className="h-8 px-5" onClick={onRun} disabled={isLoading}>
              <PlayCircle className="w-3.5 h-3.5 mr-1.5" />
              {isLoading ? "Running..." : "Run Report"}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}