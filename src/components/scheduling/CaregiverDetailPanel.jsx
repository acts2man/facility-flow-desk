import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Phone, Mail, Home as HomeIcon, ShieldAlert } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import SSNField from "@/components/security/SSNField";
import { useAuth } from "@/lib/AuthContext";
import { canAccessSSN } from "@/lib/permissions";
import { getStaffSsnContext } from "@/lib/schedulingData";
import { staffTaxIdLabel } from "@/lib/staffTaxIdLabel";
import { getStaffColor } from "@/lib/staffColor";
import { staffRoleLabel } from "@/lib/staffRoles";

/**
 * Caregiver detail panel (BUILD 2). Opens from a caregiver name chip in any
 * cell. Shows identity + contact + the homes they are scheduled at this period,
 * and a PIN-gated "Reveal SSN" control.
 *
 * HARD RULE: pay rate is NEVER shown here, for any role.
 *
 * The SSN control reuses the shared SSNField — the reveal is gated by
 * _can_access_ssn (SSNField self-hides for unauthorized roles), requires the
 * user's PIN (verify_ssn_pin / reveal_ssn), auto-masks after 60s, and every
 * reveal is written to ssn_access_log server-side. It is built against the
 * staff-id signature (reveal_ssn(p_staff_id, …)); see PR notes for the audit
 * gap where staff_id is not yet persisted into the log.
 */
export default function CaregiverDetailPanel({
  open,
  onOpenChange,
  staff,
  assignments = [],
  facById = {},
}) {
  const staffId = staff?.id || null;
  const { user, functionalRole } = useAuth();
  const showSensitive = canAccessSSN(functionalRole, user?.role);

  // Homes this caregiver is scheduled at during the visible period.
  const scheduledHomes = useMemo(() => {
    if (!staffId) return [];
    const byFac = {};
    for (const r of assignments) {
      if (r.staff_id !== staffId) continue;
      const fac = facById[r.facility_id];
      if (!fac) continue;
      const cur = byFac[r.facility_id] || (byFac[r.facility_id] = {
        id: fac.id,
        home_number: fac.home_number,
        name: fac.name,
        llc_label: fac.llc_label,
        days: new Set(),
      });
      cur.days.add(r.service_date);
    }
    return Object.values(byFac)
      .map((h) => ({ ...h, dayCount: h.days.size }))
      .sort((a, b) => Number(a.home_number) - Number(b.home_number));
  }, [staffId, assignments, facById]);

  // Sensitive material (encrypted blob + last4) — fetched only while the panel
  // is open, never in the board bootstrap.
  const ssnQ = useQuery({
    queryKey: ["sched-staff-ssn", staffId],
    queryFn: () => getStaffSsnContext(staffId),
    enabled: !!staffId && open,
    staleTime: 60 * 1000,
  });

  const color = getStaffColor(staffId);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            {staffId && (
              <span
                className="inline-block h-3 w-3 shrink-0 rounded-full"
                style={{ backgroundColor: color.swatch }}
                aria-hidden="true"
              />
            )}
            {staff?.name || "Caregiver"}
          </SheetTitle>
          <SheetDescription>
            {staff?.role ? staffRoleLabel(staff.role) : "Staff"}
            {staff?.aka?.length ? ` · aka ${staff.aka.join(", ")}` : ""}
          </SheetDescription>
        </SheetHeader>

        {!staffId ? (
          <div className="mt-6 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
            This cell is an unlinked spreadsheet name with no staff record — link
            it to a staff member to see contact details.
          </div>
        ) : (
          <div className="mt-6 space-y-5">
            {/* Contact */}
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm">
                <Phone className="h-4 w-4 text-muted-foreground" />
                {staff.phone ? (
                  <a href={`tel:${staff.phone}`} className="text-primary hover:underline">{staff.phone}</a>
                ) : (
                  <span className="text-muted-foreground">No mobile on file</span>
                )}
              </div>
              <div className="flex items-center gap-2 text-sm">
                <Mail className="h-4 w-4 text-muted-foreground" />
                {staff.email ? (
                  <a href={`mailto:${staff.email}`} className="text-primary hover:underline break-all">{staff.email}</a>
                ) : (
                  <span className="text-muted-foreground">No email on file</span>
                )}
              </div>
            </div>

            <Separator />

            {/* Scheduled homes this period */}
            <div>
              <div className="mb-2 flex items-center gap-2 text-sm font-medium">
                <HomeIcon className="h-4 w-4 text-muted-foreground" />
                Scheduled this period
              </div>
              {scheduledHomes.length === 0 ? (
                <div className="text-sm text-muted-foreground">Not scheduled at any home this period.</div>
              ) : (
                <ul className="space-y-1.5">
                  {scheduledHomes.map((h) => (
                    <li key={h.id} className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2.5 py-1.5 text-sm">
                      <span>
                        <span className="font-medium">H{h.home_number} — {h.name}</span>
                        <span className="block text-xs text-muted-foreground">{h.llc_label}</span>
                      </span>
                      <span className="shrink-0 rounded bg-background px-1.5 py-0.5 text-xs text-muted-foreground">
                        {h.dayCount} day{h.dayCount === 1 ? "" : "s"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* SSN — PIN-gated, only for roles permitted by _can_access_ssn */}
            {showSensitive && (
              <>
                <Separator />
                <div>
                  <div className="mb-1 flex items-center gap-2 text-sm font-medium">
                    <ShieldAlert className="h-4 w-4 text-muted-foreground" />
                    Sensitive
                  </div>
                  <SSNField
                    encrypted={ssnQ.data?.encrypted}
                    last4={ssnQ.data?.last4}
                    staffId={staffId}
                    label={staffTaxIdLabel(ssnQ.data?.tax_id_type)}
                  />
                  {ssnQ.data && !ssnQ.data.last4 && !ssnQ.data.has_tax_id && (
                    <div className="text-xs text-muted-foreground">No {staffTaxIdLabel(ssnQ.data?.tax_id_type)} on file.</div>
                  )}
                  {ssnQ.data && ssnQ.data.last4_hidden && (
                    <div className="text-xs text-muted-foreground">
                      On file. The last 4 digits are shown to payroll seats only; use Reveal with your PIN to see the number.
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
