import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { format } from "date-fns";
import { History, ChevronDown, ChevronRight } from "lucide-react";
import { formatFieldChange, buildResidentMap, buildBillingProfileMap } from "@/lib/billingAudit";
import { useAuth } from "@/lib/AuthContext";
import { canReadAuditLog } from "@/lib/permissions";
import RecordAuditHistory from "@/components/audit/RecordAuditHistory";

import { usePersonLabel } from "@/hooks/usePersonLabel";
const ACTION_COLORS = {
  // money in / positive
  created: "bg-emerald-100 text-emerald-700",
  paid: "bg-emerald-100 text-emerald-700",
  payment_posted: "bg-emerald-100 text-emerald-700",
  payment_applied: "bg-emerald-100 text-emerald-700",

  // edits / neutral changes
  edited: "bg-blue-100 text-blue-700",
  payment_edited: "bg-blue-100 text-blue-700",
  payment_amount_edited: "bg-blue-100 text-blue-700",
  adjustment: "bg-blue-100 text-blue-700",

  // destructive / reversals
  voided: "bg-red-100 text-red-600",
  deleted: "bg-red-100 text-red-600",
  payment_voided: "bg-red-100 text-red-600",
  payment_deleted: "bg-red-100 text-red-600",
  payment_unapplied: "bg-red-100 text-red-600",
  delivery_cancelled: "bg-red-100 text-red-600",

  // transfers
  intercompany_transfer_created: "bg-indigo-100 text-indigo-700",
  intercompany_transfer_marked_in_transit: "bg-indigo-100 text-indigo-700",
  intercompany_transfer_confirmed: "bg-indigo-100 text-indigo-700",
  intercompany_transfer_edited: "bg-indigo-100 text-indigo-700",
  intercompany_transfer_canceled: "bg-red-100 text-red-600",

  // resident lifecycle — a discharge stops billing; a reversal restarts it
  discharged: "bg-red-100 text-red-600",
  discharge_reversed: "bg-emerald-100 text-emerald-700",

  // other
  credit_memo: "bg-purple-100 text-purple-700",
  status_change: "bg-amber-100 text-amber-700",
  fee_posted: "bg-amber-100 text-amber-700",
  resent: "bg-slate-100 text-slate-700",
  billing_date_reconcile_observe: "bg-slate-100 text-slate-700",
};

// Raw DB action values are snake_case; the `capitalize` class only touches the
// first letter, so swap underscores for spaces before rendering.
const formatAction = (a) => String(a || "").replace(/_/g, " ");

/**
 * Resident › Billing › Audit.
 *
 * Seats that can read the universal audit_log (the four-role tier or a platform
 * admin — mirrors _can_read_audit_log) get the real change history from
 * audit_log: who, when (Pacific), and every field's old → new value. The older
 * billing_audit_log card stays below it, collapsed, because it carries narrative
 * notes (payment splits, legacy QuickBooks imports) that audit_log does not.
 *
 * billing_audit_log never recorded billing-profile edits made in the profile
 * editor, which is why this card used to show no history for them.
 *
 * Every other seat keeps the billing_audit_log card exactly as before — RLS would
 * return zero audit_log rows for them.
 */
export default function BillingAuditTrail({ residentId }) {
  const { user, functionalRole } = useAuth();
  const canReadUniversal = canReadAuditLog(functionalRole) || user?.role === "admin";
  const [showLegacy, setShowLegacy] = useState(false);

  if (!canReadUniversal) return <LegacyBillingAuditTrail residentId={residentId} />;

  return (
    <div className="space-y-3">
      <RecordAuditHistory residentId={residentId} />
      <button
        type="button"
        onClick={() => setShowLegacy(v => !v)}
        className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
      >
        {showLegacy ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        Billing notes log (older format)
      </button>
      {showLegacy ? <LegacyBillingAuditTrail residentId={residentId} /> : null}
    </div>
  );
}

function LegacyBillingAuditTrail({ residentId }) {
  const who = usePersonLabel();
  const { data: logs = [], isLoading } = useQuery({
    queryKey: ["billing-audit", residentId],
    queryFn: () => base44.entities.BillingAuditLog.filter({ resident_id: residentId }, "-performed_at", 200),
    enabled: !!residentId,
  });

  // Lookup data for resolving raw IDs stored in field_changes blobs to human
  // labels. Historical audit rows store ids in field_changes (billing_profile_id,
  // payer_alias_id, etc.) — we resolve at display time so old rows render
  // readably without rewriting any stored data.
  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 60000,
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
    staleTime: 5 * 60 * 1000,
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", residentId, "for-audit"],
    queryFn: () => base44.entities.Resident.filter({ id: residentId }),
    enabled: !!residentId,
    staleTime: 5 * 60 * 1000,
  });
  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId, "for-audit"],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200),
    enabled: !!residentId,
    staleTime: 60000,
  });

  const lookups = useMemo(() => ({
    residentById: buildResidentMap(residents),
    billingProfileById: buildBillingProfileMap(profiles, payerAliases),
    payerAliasById: Object.fromEntries((payerAliases || []).map(a => [a.id, a.alias || `Payer (${String(a.id).slice(0, 8)})`])),
    invoiceById: Object.fromEntries((invoices || []).map(i => [i.id, i.number || `Invoice (${String(i.id).slice(0, 8)})`])),
  }), [residents, profiles, payerAliases, invoices]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <History className="w-4 h-4" /> Billing Audit Trail
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-6"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
        ) : logs.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">No audit records yet.</p>
        ) : (
          <div className="space-y-2">
            {logs.map(log => (
              <div key={log.id} className="flex items-start gap-3 py-2.5 px-3 rounded-lg border text-sm">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge className={`text-xs border-0 capitalize ${ACTION_COLORS[log.action] || "bg-gray-100 text-gray-700"}`}>
                      {formatAction(log.action)}
                    </Badge>
                    <span className="text-xs text-muted-foreground font-medium uppercase tracking-wide">{log.entity_type}</span>
                  </div>
                  {log.notes && <p className="text-xs text-foreground mt-0.5">{log.notes}</p>}
                  {log.field_changes && (() => {
                    try {
                      const changes = JSON.parse(log.field_changes);
                      const rendered = Object.entries(changes)
                        .map(([k, v]) => formatFieldChange(k, v, lookups))
                        .join(", ");
                      return <p className="text-xs text-muted-foreground mt-0.5">Changed: {rendered}</p>;
                    } catch { return null; }
                  })()}
                </div>
                <div className="text-right text-xs text-muted-foreground shrink-0">
                  <p>{who(log.performed_by) || "—"}</p>
                  {/* The account behind the display name. Names collide and get
                      edited; performed_by_email is what makes a row traceable.
                      Older rows predate the column and simply render without it. */}
                  {log.performed_by_email ? (
                    <p className="text-[11px] text-muted-foreground/70 max-w-[180px] break-all">{log.performed_by_email}</p>
                  ) : null}
                  <p>{log.performed_at ? format(new Date(log.performed_at), "MMM d, yyyy h:mm a") : "—"}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
