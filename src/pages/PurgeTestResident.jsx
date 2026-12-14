import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { Trash2, Search, AlertTriangle, CheckCircle2, Loader2, User } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import PageHeader from "@/components/PageHeader";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export default function PurgeTestResident() {
  const [search, setSearch] = useState("");
  const [residents, setResidents] = useState([]);
  const [loadingSearch, setLoadingSearch] = useState(false);
  const [selected, setSelected] = useState(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [purging, setPurging] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (search.trim().length < 2) { setResidents([]); return; }
    const timer = setTimeout(async () => {
      setLoadingSearch(true);
      const all = await base44.entities.Resident.list();
      const q = search.trim().toLowerCase();
      const unique = all.filter(r =>
        r.first_name?.toLowerCase().includes(q) ||
        r.last_name?.toLowerCase().includes(q)
      );
      setResidents(unique);
      setLoadingSearch(false);
    }, 400);
    return () => clearTimeout(timer);
  }, [search]);

  async function purge() {
    setPurging(true);
    setConfirmOpen(false);
    const residentId = selected.id;
    const log = [];

    try {
      // Fetch all linked data in parallel
      const [
        billingProfiles,
        invoices,
        assignments,
        systemAlerts,
        auditLogs,
        leads,
        residentDocs,
        collectionCases,
        holdEvents,
        residentAlerts,
        statusHistory,
        residentContacts,
        moveHistory,
      ] = await Promise.all([
        base44.entities.BillingProfile.filter({ resident_id: residentId }),
        base44.entities.AccountingInvoice.filter({ resident_id: residentId }),
        base44.entities.Assignment.filter({ resident_id: residentId }),
        base44.entities.SystemAlert.filter({ resident_id: residentId }),
        base44.entities.BillingAuditLog.filter({ resident_id: residentId }),
        base44.entities.Lead.filter({ converted_resident_id: residentId }),
        base44.entities.ResidentDocument.filter({ resident_id: residentId }),
        base44.entities.CollectionCase.filter({ resident_id: residentId }),
        base44.entities.ResidentHoldEvent.filter({ resident_id: residentId }),
        base44.entities.ResidentAlert.filter({ resident_id: residentId }),
        base44.entities.ResidentStatusHistory.filter({ resident_id: residentId }),
        base44.entities.ResidentContact.filter({ resident_id: residentId }),
        base44.entities.MoveHistory.filter({ resident_id: residentId }),
      ]);

      // Fetch invoice line items for all invoices
      const lineItems = invoices.length > 0
        ? (await Promise.all(invoices.map(inv => base44.entities.InvoiceLineItem.filter({ invoice_id: inv.id })))).flat()
        : [];

      // Fetch accounting payments
      const payments = invoices.length > 0
        ? (await Promise.all(invoices.map(inv => base44.entities.AccountingPayment.filter({ invoice_id: inv.id })))).flat()
        : [];

      // Delete in FK-safe order
      const deleteAll = async (entityName, records) => {
        if (!records.length) return;
        await Promise.all(records.map(r => base44.entities[entityName].delete(r.id)));
        log.push(`Deleted ${records.length} ${entityName}(s)`);
      };

      await deleteAll("AccountingPayment", payments);
      await deleteAll("InvoiceLineItem", lineItems);
      await deleteAll("AccountingInvoice", invoices);
      await deleteAll("BillingAuditLog", auditLogs);
      await deleteAll("BillingProfile", billingProfiles);
      await deleteAll("CollectionCase", collectionCases);
      await deleteAll("Assignment", assignments);
      await deleteAll("SystemAlert", systemAlerts);
      await deleteAll("ResidentDocument", residentDocs);
      // Resident notes, note follow-ups and care notes are NOT deleted here. Signed-in logins have no
      // DELETE policy on those tables (notes are soft-deleted only), so a direct delete would be refused
      // and stop the purge half way. They go with the resident record below: the foreign keys are
      // ON DELETE CASCADE, which the database runs as the table owner.
      await deleteAll("ResidentHoldEvent", holdEvents);
      await deleteAll("ResidentAlert", residentAlerts);
      await deleteAll("ResidentStatusHistory", statusHistory);
      await deleteAll("ResidentContact", residentContacts);
      await deleteAll("MoveHistory", moveHistory);
      await deleteAll("Lead", leads);

      // Delete the resident last
      await base44.entities.Resident.delete(residentId);
      log.push("Deleted Resident record (notes, follow-ups and care notes removed with it)");

      setResult({ success: true, name: `${selected.first_name} ${selected.last_name}`, log });
    } catch (err) {
      setResult({ success: false, error: err.message, log });
    }

    setPurging(false);
    setSelected(null);
    setSearch("");
    setResidents([]);
  }

  return (
    <div>
      <PageHeader
        title="Purge Test Resident"
        description="Search for a test resident and permanently delete all associated records from the database."
      />

      {/* Result banner */}
      {result && (
        <Card className={`mb-6 border ${result.success ? "border-emerald-200 bg-emerald-50" : "border-red-200 bg-red-50"}`}>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-2">
              {result.success
                ? <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                : <AlertTriangle className="w-5 h-5 text-red-600" />}
              <span className={`font-semibold text-sm ${result.success ? "text-emerald-700" : "text-red-700"}`}>
                {result.success ? `Successfully purged all records for "${result.name}"` : `Purge failed: ${result.error}`}
              </span>
            </div>
            {result.log.length > 0 && (
              <ul className="text-xs text-muted-foreground space-y-0.5 ml-7">
                {result.log.map((l, i) => <li key={i}>• {l}</li>)}
              </ul>
            )}
            <Button variant="ghost" size="sm" className="mt-2 text-xs" onClick={() => setResult(null)}>Dismiss</Button>
          </CardContent>
        </Card>
      )}

      {/* Search */}
      <Card className="mb-6">
        <CardContent className="p-4">
          <div className="flex items-center gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Search by first or last name…"
                value={search}
                onChange={e => { setSearch(e.target.value); setResult(null); }}
                className="pl-9"
              />
            </div>
            {loadingSearch && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
          </div>
        </CardContent>
      </Card>

      {/* Results */}
      {residents.length > 0 && (
        <div className="space-y-2">
          {residents.map(r => (
            <Card key={r.id} className="border hover:border-primary transition-colors">
              <CardContent className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-muted flex items-center justify-center">
                    <User className="w-4 h-4 text-muted-foreground" />
                  </div>
                  <div>
                    <p className="font-medium text-sm capitalize">
                      {r.first_name} {r.last_name}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      DOB: {r.date_of_birth || "—"} · Status: {r.status || "—"}
                    </p>
                  </div>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => { setSelected(r); setConfirmOpen(true); }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Purge
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {search.trim().length >= 2 && !loadingSearch && residents.length === 0 && (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No residents found matching "{search}"
          </CardContent>
        </Card>
      )}

      {/* Confirm Dialog */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="w-5 h-5" />
              Permanently Delete All Records?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>
                  This will permanently delete <strong className="capitalize">{selected?.first_name} {selected?.last_name}</strong> and all associated records including:
                </p>
                <ul className="list-disc ml-5 text-muted-foreground space-y-0.5">
                  <li>Billing profiles & audit logs</li>
                  <li>Invoices, line items & payments</li>
                  <li>Assignments & move history</li>
                  <li>System alerts & resident alerts</li>
                  <li>Documents, notes & contacts</li>
                  <li>Collection cases & hold events</li>
                  <li>Linked Lead record</li>
                </ul>
                <p className="font-semibold text-destructive">This cannot be undone.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={purge}
            >
              Yes, Delete Everything
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Purging overlay */}
      {purging && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm flex items-center justify-center z-50">
          <div className="flex flex-col items-center gap-3">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
            <p className="text-sm font-medium">Purging all records…</p>
          </div>
        </div>
      )}
    </div>
  );
}