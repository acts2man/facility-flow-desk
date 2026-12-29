import { listAll } from "@/lib/paginatedFetch";
import { isCollectibleInvoice } from "@/lib/collectionsPredicate";
import React, { useState, useMemo } from "react";
import { useTableSort } from "@/lib/tableSort";
import SortableHead from "@/components/finance/SortableHead";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download, ChevronDown, ChevronRight, Mail } from "lucide-react";
import { formatCurrency } from "@/lib/financeUtils";
import { format } from "date-fns";

// TKT-01044: label/bucket for active billing profiles that have no billing contact.
const NO_CONTACT_LABEL = "No billing contact";

const CONTACT_TYPE_LABELS = {
  payee_service: "Payee Service",
  fiduciary: "Fiduciary",
  family: "Family",
  resident: "Resident",
  other: "Other",
  none: "No billing contact",
};

const CONTACT_TYPE_COLORS = {
  payee_service: "bg-blue-50 text-blue-700 border-blue-200",
  fiduciary: "bg-purple-50 text-purple-700 border-purple-200",
  family: "bg-emerald-50 text-emerald-700 border-emerald-200",
  resident: "bg-amber-50 text-amber-700 border-amber-200",
  other: "bg-gray-100 text-gray-700 border-gray-200",
  none: "bg-amber-100 text-amber-800 border-amber-300",
};

function exportToCSV(rows, filename) {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const csv = [keys.join(","), ...rows.map(r => keys.map(k => `"${(r[k] ?? "").toString().replace(/"/g, '""')}"`).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

export default function ResidentsByBillingContact({ scopeLLCIds }) {
  const [contactFilter, setContactFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [payerFilter, setPayerFilter] = useState("all");
  const [expandedGroups, setExpandedGroups] = useState(new Set());

  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["billing-profiles-all"],
    queryFn: () => base44.entities.BillingProfile.filter({ status: "active" }),
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });

  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "all"],
    queryFn: () => listAll("AccountingInvoice", "-date"),
  });

  // Build maps
  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);

  // Build outstanding balance map per billing profile
  const balanceByProfile = useMemo(() => {
    const m = {};
    for (const inv of invoices) {
      // Held invoices (intercompany transfer in transit) are not collectible.
      if (!isCollectibleInvoice(inv)) continue;
      if (!inv.billing_profile_id) continue;
      m[inv.billing_profile_id] = (m[inv.billing_profile_id] || 0) + (inv.balance || 0);
    }
    return m;
  }, [invoices]);

  // Last invoice date per billing profile
  const lastInvoiceDateByProfile = useMemo(() => {
    const m = {};
    for (const inv of invoices) {
      if (!inv.billing_profile_id || !inv.date) continue;
      if (!m[inv.billing_profile_id] || inv.date > m[inv.billing_profile_id]) {
        m[inv.billing_profile_id] = inv.date;
      }
    }
    return m;
  }, [invoices]);

  // Flatten profiles into rows
  const rows = useMemo(() => {
    // TKT-01044: do NOT drop profiles that have no billing contact. Collections
    // must show every account with a balance; contactless profiles are surfaced
    // under a "No billing contact" bucket so staff can action them.
    return billingProfiles
      .map(p => {
        const resident = residentMap[p.resident_id];
        if (!resident) return null;
        const facility = facilityMap[resident.assigned_facility_id];
        const alias = aliasMap[p.payer_alias_id];
        const hasContact = !!(p.billing_contact_name || p.billing_contact_id);
        return {
          profileId: p.id,
          residentId: p.resident_id,
          residentName: `${resident.first_name} ${resident.last_name}`,
          facilityId: resident.assigned_facility_id,
          facilityName: facility?.name || "—",
          llcId: facility?.llc_id,
          payerName: alias?.alias || p.payer_name || "—",
          payerAliasId: p.payer_alias_id,
          hasContact,
          contactName: p.billing_contact_name || (hasContact ? "—" : NO_CONTACT_LABEL),
          contactType: hasContact ? (p.billing_contact_type || "other") : "none",
          contactEmail: p.billing_contact_email || "",
          balance: balanceByProfile[p.id] || 0,
          lastInvoiceDate: lastInvoiceDateByProfile[p.id] || null,
        };
      })
      .filter(Boolean);
  }, [billingProfiles, residentMap, facilityMap, aliasMap, balanceByProfile, lastInvoiceDateByProfile]);

  // Apply filters
  const filtered = useMemo(() => {
    return rows.filter(r => {
      if (scopeLLCIds?.length && r.llcId && !scopeLLCIds.includes(r.llcId)) return false;
      if (contactFilter && !r.contactName.toLowerCase().includes(contactFilter.toLowerCase())) return false;
      if (typeFilter !== "all" && r.contactType !== typeFilter) return false;
      if (facilityFilter !== "all" && r.facilityId !== facilityFilter) return false;
      if (payerFilter !== "all" && r.payerAliasId !== payerFilter) return false;
      return true;
    });
  }, [rows, scopeLLCIds, contactFilter, typeFilter, facilityFilter, payerFilter]);

  // Group by contact name
  const baseGroups = useMemo(() => {
    const g = {};
    for (const r of filtered) {
      const key = r.contactName;
      if (!g[key]) g[key] = { contactName: r.contactName, contactType: r.contactType, contactEmail: r.contactEmail, noContact: !r.hasContact, rows: [] };
      g[key].rows.push(r);
    }
    return Object.values(g).sort((a, b) => {
      const totalA = a.rows.reduce((s, r) => s + r.balance, 0);
      const totalB = b.rows.reduce((s, r) => s + r.balance, 0);
      return totalB - totalA;
    });
  }, [filtered]);

  // Column sort / filter act on the contact groups (default order: largest balance first).
  const groupCols = useMemo(() => ({
    contact: { get: g => g.contactName },
    type: { get: g => CONTACT_TYPE_LABELS[g.contactType] || g.contactType },
    email: { get: g => g.contactEmail },
    residents: { get: g => g.rows.length, filter: false },
    total: { get: g => g.rows.reduce((s, r) => s + r.balance, 0), filter: false },
  }), []);
  const tbl = useTableSort(baseGroups, groupCols);
  const groups = tbl.sorted;

  const toggleGroup = (name) => {
    setExpandedGroups(prev => {
      const s = new Set(prev);
      s.has(name) ? s.delete(name) : s.add(name);
      return s;
    });
  };

  const expandAll = () => setExpandedGroups(new Set(groups.map(g => g.contactName)));
  const collapseAll = () => setExpandedGroups(new Set());

  const shownRows = groups.flatMap(g => g.rows);
  const grandTotal = shownRows.reduce((s, r) => s + r.balance, 0);
  const uniqueContacts = groups.length;

  const handleExport = () => {
    exportToCSV(shownRows.map(r => ({
      contact_name: r.contactName,
      contact_type: CONTACT_TYPE_LABELS[r.contactType] || r.contactType,
      contact_email: r.contactEmail,
      resident: r.residentName,
      facility: r.facilityName,
      payer: r.payerName,
      outstanding_balance: r.balance.toFixed(2),
      last_invoice_date: r.lastInvoiceDate || "",
    })), "residents_by_billing_contact.csv");
  };

  return (
    <div className="p-4 space-y-4">
      {/* Summary KPIs */}
      <div className="grid grid-cols-3 gap-3">
        <div className="border rounded-lg p-3 bg-card">
          <p className="text-xs text-muted-foreground">Total Outstanding</p>
          <p className="text-xl font-bold text-red-600">{formatCurrency(grandTotal)}</p>
        </div>
        <div className="border rounded-lg p-3 bg-card">
          <p className="text-xs text-muted-foreground">Billing Contacts</p>
          <p className="text-xl font-bold">{uniqueContacts}</p>
        </div>
        <div className="border rounded-lg p-3 bg-card">
          <p className="text-xs text-muted-foreground">Residents</p>
          <p className="text-xl font-bold">{filtered.length}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 items-end">
        <div className="min-w-48">
          <Label className="text-xs mb-1 block">Billing Contact Name</Label>
          <Input
            placeholder="Search CEPS, John Smith..."
            value={contactFilter}
            onChange={e => setContactFilter(e.target.value)}
            className="h-9"
          />
        </div>
        <div className="min-w-44">
          <Label className="text-xs mb-1 block">Contact Type</Label>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              {Object.entries(CONTACT_TYPE_LABELS).map(([v, l]) => (
                <SelectItem key={v} value={v}>{l}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-44">
          <Label className="text-xs mb-1 block">Facility</Label>
          <Select value={facilityFilter} onValueChange={setFacilityFilter}>
            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Facilities</SelectItem>
              {facilities.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-44">
          <Label className="text-xs mb-1 block">Payer</Label>
          <Select value={payerFilter} onValueChange={setPayerFilter}>
            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Payers</SelectItem>
              {payerAliases.map(a => <SelectItem key={a.id} value={a.id}>{a.alias}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex gap-2 ml-auto">
          <Button size="sm" variant="outline" onClick={expandAll} className="h-9 text-xs">Expand All</Button>
          <Button size="sm" variant="outline" onClick={collapseAll} className="h-9 text-xs">Collapse All</Button>
          <Button size="sm" variant="outline" onClick={handleExport} className="h-9">
            <Download className="w-3.5 h-3.5 mr-1" />CSV
          </Button>
        </div>
      </div>

      {/* Grouped table */}
      {groups.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground text-sm">
          No residents found matching the current filters.
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/50">
                <TableHead className="w-8" />
                <SortableHead id="contact" {...tbl}>Billing Contact</SortableHead>
                <SortableHead id="type" {...tbl}>Type</SortableHead>
                <SortableHead id="email" {...tbl}>Email</SortableHead>
                <SortableHead id="residents" {...tbl}>Residents</SortableHead>
                <SortableHead id="total" {...tbl} className="text-right">Total Outstanding</SortableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map(group => {
                const isExpanded = expandedGroups.has(group.contactName);
                const groupTotal = group.rows.reduce((s, r) => s + r.balance, 0);
                return (
                  <React.Fragment key={group.contactName}>
                    {/* Group header row */}
                    <TableRow
                      className="cursor-pointer hover:bg-muted/30 bg-muted/10 font-medium"
                      onClick={() => toggleGroup(group.contactName)}
                    >
                      <TableCell className="w-8">
                        {isExpanded
                          ? <ChevronDown className="w-4 h-4 text-muted-foreground" />
                          : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
                      </TableCell>
                      <TableCell className={`font-semibold text-sm ${group.noContact ? "text-amber-700 italic" : ""}`}>{group.contactName}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className={`text-xs ${CONTACT_TYPE_COLORS[group.contactType] || ""}`}>
                          {CONTACT_TYPE_LABELS[group.contactType] || group.contactType}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs">
                        {group.contactEmail
                          ? <a href={`mailto:${group.contactEmail}`} onClick={e => e.stopPropagation()} className="flex items-center gap-1 text-primary hover:underline">
                              <Mail className="w-3 h-3" />{group.contactEmail}
                            </a>
                          : <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="text-sm">{group.rows.length}</TableCell>
                      <TableCell className="text-right font-mono font-bold text-sm">
                        <span className={groupTotal > 0 ? "text-red-600" : "text-muted-foreground"}>
                          {formatCurrency(groupTotal)}
                        </span>
                      </TableCell>
                    </TableRow>

                    {/* Expanded resident rows */}
                    {isExpanded && group.rows.map(r => (
                      <TableRow key={r.profileId} className="bg-background hover:bg-muted/20">
                        <TableCell />
                        <TableCell className="pl-8">
                          <a href={`/residents/${r.residentId}`} className="text-primary hover:underline text-sm font-medium">
                            {r.residentName}
                          </a>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{r.facilityName}</TableCell>
                        <TableCell className="text-xs">{r.payerName}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {r.lastInvoiceDate
                            ? format(new Date(r.lastInvoiceDate), "MMM d, yyyy")
                            : "—"}
                        </TableCell>
                        <TableCell className="text-right font-mono text-sm">
                          <span className={r.balance > 0 ? "text-red-600 font-semibold" : "text-muted-foreground"}>
                            {formatCurrency(r.balance)}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </React.Fragment>
                );
              })}

              {/* Grand total */}
              <TableRow className="bg-foreground text-background font-bold">
                <TableCell colSpan={5} className="text-sm pl-4">Grand Total — {shownRows.length} residents across {uniqueContacts} contacts</TableCell>
                <TableCell className="text-right font-mono text-sm">{formatCurrency(grandTotal)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}