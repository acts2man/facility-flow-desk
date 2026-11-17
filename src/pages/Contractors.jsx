import { filterAll } from "@/lib/paginatedFetch";
import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Briefcase } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import SSNField from "@/components/security/SSNField";

// Contractors = the filtered view of public.vendor where staff_id IS NOT NULL —
// the ~151 people paid for labour (vs. ~84 businesses/suppliers where staff_id
// IS NULL, which stay on the Vendors page). This is a READ-ONLY projection: it
// creates no table, duplicates no record, and never writes to vendor. Bank
// reconciliation and expense coding read vendor directly and are unaffected.
//
// Whole page is pay-rate-tier gated (PayrollAccessGuard) — it surfaces contractor
// pay and payee/banking identifiers, so only canViewPayRates roles reach it.

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const prettyType = (t) =>
  t ? t.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "—";

// Format a pay rate + its type (e.g. "$220.00 / daily"), or "—" when unset.
function payRateLabel(rate, type) {
  if (rate == null || rate === "") return "—";
  return `${money(rate)}${type ? ` / ${type}` : ""}`;
}

export default function Contractors() {
  return (
    <PayrollAccessGuard>
      <ContractorsContent />
    </PayrollAccessGuard>
  );
}

function ContractorsContent() {
  // vendor WHERE staff_id IS NOT NULL — the labour contractors.
  const { data: contractors = [], isLoading } = useQuery({
    queryKey: ["contractors-vendor-view"],
    queryFn: () => filterAll("Vendor", { staff_id: { $exists: true } }, "display_name"),
  });

  // Staff (for the linked person's name) + role assignments (for pay rate).
  const { data: staffList = [] } = useQuery({
    queryKey: ["staff"],
    queryFn: () => base44.entities.Staff.list(),
  });
  const { data: roleAssignments = [] } = useQuery({
    queryKey: ["staff-role-assignments"],
    queryFn: () => base44.entities.StaffRoleAssignment.list(),
  });

  const staffById = useMemo(
    () => Object.fromEntries(staffList.map((s) => [s.id, s])),
    [staffList],
  );

  // The rate shown per person: the DEFAULT (staff.pay_rate, applies at every
  // home) wins; with no default, the primary home's own rate, else the first
  // home row with a rate. Display only — paying reads payout_rate_at_home().
  const payByStaff = useMemo(() => {
    const byStaff = {};
    for (const ra of roleAssignments) {
      if (ra.pay_rate == null || ra.pay_rate === "") continue;
      const cur = byStaff[ra.staff_id];
      if (!cur || ra.is_primary) {
        byStaff[ra.staff_id] = { pay_rate: ra.pay_rate, pay_rate_type: ra.pay_rate_type };
      }
    }
    return byStaff;
  }, [roleAssignments]);

  const rows = useMemo(() => {
    return [...contractors]
      .map((v) => {
        const staff = staffById[v.staff_id] || null;
        const staffName = staff
          ? `${staff.first_name || ""} ${staff.last_name || ""}`.trim()
          : "";
        const pay = (staff && staff.pay_rate != null && staff.pay_rate !== ""
          ? { pay_rate: staff.pay_rate, pay_rate_type: staff.pay_rate_type }
          : null) || payByStaff[v.staff_id] || null;
        return {
          vendor: v,
          staff,
          staffName,
          displayName: v.display_name || v.legal_name || v.name || staffName || "—",
          pay,
        };
      })
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [contractors, staffById, payByStaff]);

  return (
    <div>
      <PageHeader
        title="Contractors"
        description="People paid for labour (a filtered view of vendors linked to a staff record)."
      />

      {isLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : rows.length === 0 ? (
        <EmptyState icon={Briefcase} title="No contractors" description="No vendor records are linked to a staff member yet." />
      ) : (
        <>
          <p className="text-sm text-muted-foreground mb-3">
            {rows.length} contractor{rows.length === 1 ? "" : "s"}
          </p>
          <div className="rounded-lg border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Linked Staff</TableHead>
                  <TableHead>Payee Type</TableHead>
                  <TableHead>Tax ID</TableHead>
                  <TableHead>ACH (last 4)</TableHead>
                  <TableHead>Pay Rate</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ vendor: v, staff, staffName, displayName, pay }) => {
                  const achTails = Array.isArray(v.ach_account_last4) ? v.ach_account_last4 : [];
                  return (
                    <TableRow key={v.id}>
                      <TableCell className="font-medium">{displayName}</TableCell>
                      <TableCell className="text-sm">
                        {staff ? (
                          <Link to={`/staff/${staff.id}`} className="hover:underline text-foreground">
                            {staffName || "—"}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-xs">{prettyType(v.payee_type)}</Badge>
                      </TableCell>
                      <TableCell>
                        {v.tax_id_last4 || v.tax_id_encrypted ? (
                          // PIN-gated reveal only — the plaintext tax_id is never
                          // selected or shown. SSNField masks to ●●●-●●-last4.
                          <SSNField
                            encrypted={v.tax_id_encrypted}
                            last4={v.tax_id_last4}
                            staffId={v.staff_id}
                            label="Tax ID"
                            compact
                          />
                        ) : (
                          <span className="text-sm text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-sm font-mono">
                        {achTails.length
                          ? achTails.map((t) => `••••${t}`).join(", ")
                          : <span className="font-sans text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="text-sm">
                        {payRateLabel(pay?.pay_rate, pay?.pay_rate_type)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </div>
  );
}
