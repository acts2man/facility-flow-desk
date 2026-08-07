/**
 * The three at-a-glance licensing chips in the care-home header: open
 * deficiencies, overdue plans of correction, and unpaid civil penalties.
 *
 * A chip is hidden when its value is zero, so a clean home shows nothing at
 * all. Clicking one drops the user into Operations → Licensing.
 */

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ClipboardList, DollarSign } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { getLicensingSummary } from "@/lib/facilityOperationsData";
import { fmtMoney } from "@/components/carehome/operations/opsUi";

export default function FacilityLicensingChips({ facilityId, onOpenLicensing }) {
  const { data } = useQuery({
    queryKey: ["facility-ops", "licensing-summary", facilityId],
    queryFn: () => getLicensingSummary(facilityId, todayLA()),
    enabled: !!facilityId,
    // A quiet failure here must not break the page header; the chips simply
    // stay hidden.
    retry: false,
  });

  if (!data) return null;

  const chips = [
    {
      key: "deficiencies",
      show: data.openDeficiencies > 0,
      icon: ClipboardList,
      label: `${data.openDeficiencies} open deficienc${data.openDeficiencies === 1 ? "y" : "ies"}`,
      className: "border-red-200 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900",
    },
    {
      key: "pocs",
      show: data.overduePocs > 0,
      icon: AlertTriangle,
      label: `${data.overduePocs} overdue POC${data.overduePocs === 1 ? "" : "s"}`,
      className: "border-amber-200 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900",
    },
    {
      key: "penalties",
      show: data.unpaidPenaltyTotal > 0,
      icon: DollarSign,
      label: `${fmtMoney(data.unpaidPenaltyTotal)} unpaid penalties`,
      className: "border-red-200 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900",
    },
  ].filter(c => c.show);

  if (chips.length === 0) return null;

  return (
    <div className="flex items-center gap-2 flex-wrap mt-3">
      {chips.map(chip => {
        const Icon = chip.icon;
        return (
          <button
            key={chip.key}
            type="button"
            onClick={onOpenLicensing}
            className={`inline-flex items-center gap-1.5 text-xs font-medium border rounded-full px-2.5 py-1 transition-opacity hover:opacity-80 ${chip.className}`}
          >
            <Icon className="w-3.5 h-3.5" />
            {chip.label}
          </button>
        );
      })}
    </div>
  );
}
