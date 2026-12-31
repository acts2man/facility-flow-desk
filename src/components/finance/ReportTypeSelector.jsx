import React from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SelectGroup, SelectLabel } from "@/components/ui/select";

export const REPORT_TYPES = [
  // AR / Billing
  { id: "all_invoices",         label: "All Invoices",             group: "AR / Billing" },
  { id: "open_invoices",        label: "Open Invoices",            group: "AR / Billing" },
  { id: "outstanding_by_payer", label: "Outstanding by Payer",     group: "AR / Billing" },
  { id: "overdue_invoices",     label: "Overdue Invoices",         group: "AR / Billing" },
  { id: "ar_aging",             label: "AR Aging",                 group: "AR / Billing" },
  { id: "ar_detail",            label: "AR Detail",                group: "AR / Billing" },
  { id: "bad_debt",             label: "Bad Debt Write-Offs",      group: "AR / Billing" },
  { id: "payment_summary",      label: "Payment Summary",          group: "AR / Billing" },
  { id: "residents_by_payer_type", label: "Residents by Payer Type", group: "AR / Billing" },
  { id: "revenue_at_risk",      label: "Lost Income / Revenue at Risk", group: "AR / Billing" },
  // Collections
  { id: "collections_review",            label: "Collections Review (Meeting)",   group: "Collections" },
  { id: "collections_activity",          label: "Collections Activity",           group: "Collections" },
  { id: "followup_required",             label: "Follow-Up Required",             group: "Collections" },
  { id: "promise_to_pay",                label: "Promise to Pay Tracking",        group: "Collections" },
  { id: "broken_promises",               label: "Broken Promises",                group: "Collections" },
  { id: "residents_by_billing_contact",  label: "Residents by Billing Contact",   group: "Collections" },
  // Financial
  { id: "pl",                   label: "P&L (Income Summary)",     group: "Financial" },
  // Resident Data
  { id: "residents_by_llc",     label: "Residents by LLC",         group: "Resident Data" },
  { id: "residents_pcp_pharmacy", label: "Residents by PCP and Pharmacy", group: "Resident Data" },
  { id: "insurance_policies",   label: "Insurance Policies",       group: "Resident Data" },
  { id: "transportation",       label: "Transportation",           group: "Resident Data" },
  { id: "lic_602_compliance",   label: "602s Compliance",          group: "Resident Data" },
  { id: "lic_603_compliance",   label: "603s Compliance",          group: "Resident Data" },
  { id: "lic_625_compliance",   label: "625s Compliance",          group: "Resident Data" },
];

/**
 * Which report groups each role can see.
 * Full-access roles (null functional role or admin platform role) see everything.
 */
const ROLE_GROUP_ACCESS = {
  // Full access — all groups
  executive_director: ["AR / Billing", "Collections", "Financial", "Resident Data"],
  compliance_manager: ["AR / Billing", "Collections", "Financial", "Resident Data"],
  app_manager:        ["AR / Billing", "Collections", "Financial", "Resident Data"],
  accounting_manager: ["AR / Billing", "Collections", "Financial"],
  // Care home roles — resident compliance data only
  home_admin:         ["Resident Data"],
  home_director:      ["Resident Data"],
  caregiver:          ["Resident Data"],
  // Placement — no financial access
  placement_agent:    [],
};

const ALL_GROUPS = ["AR / Billing", "Collections", "Financial", "Resident Data"];

/**
 * Returns the list of groups visible to the given role.
 * @param {string|null} functionalRole
 * @param {string} platformRole  "admin" | "user"
 */
export function getAllowedGroups(functionalRole, platformRole) {
  // Platform admins with no functional role get full access
  if (!functionalRole && platformRole === "admin") return ALL_GROUPS;
  return ROLE_GROUP_ACCESS[functionalRole] ?? ALL_GROUPS;
}

export default function ReportTypeSelector({ value, onChange, functionalRole, platformRole }) {
  const allowedGroups = getAllowedGroups(functionalRole, platformRole);
  const visibleTypes  = REPORT_TYPES.filter(r => allowedGroups.includes(r.group));
  const selected      = visibleTypes.find(r => r.id === value);

  return (
    <div className="flex items-center gap-3 max-md:w-full max-md:min-w-0">
      <span className="text-sm font-medium text-muted-foreground whitespace-nowrap">Report Type</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className={`w-64 h-9 font-medium border-2 transition-all border-amber-400 bg-amber-50 text-amber-900`}>
          <SelectValue placeholder="Select a Report">{selected?.label || <span className="text-muted-foreground font-normal">Select a Report</span>}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {allowedGroups.map(group => {
            const items = visibleTypes.filter(r => r.group === group);
            if (!items.length) return null;
            return (
              <SelectGroup key={group}>
                <SelectLabel className="text-xs font-bold uppercase tracking-wide text-muted-foreground px-2 py-1.5">
                  {group}
                </SelectLabel>
                {items.map(r => (
                  <SelectItem key={r.id} value={r.id}>{r.label}</SelectItem>
                ))}
              </SelectGroup>
            );
          })}
        </SelectContent>
      </Select>
    </div>
  );
}