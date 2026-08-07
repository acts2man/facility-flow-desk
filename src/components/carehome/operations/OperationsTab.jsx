/**
 * Operations — the eight-tab facility-operations module on the care-home page.
 *
 * Everything under here is keyed to facility.id (not care_home.id): all eleven
 * tables carry facility_id.
 */

import React from "react";
import {
  BadgeCheck, ClipboardList, FileSignature, Hammer, Plug, ShieldCheck, Users, Wrench,
} from "lucide-react";
import UtilitiesTab from "@/components/carehome/operations/UtilitiesTab";
import LeaseTab from "@/components/carehome/operations/LeaseTab";
import LicensesTab from "@/components/carehome/operations/LicensesTab";
import AssociationsTab from "@/components/carehome/operations/AssociationsTab";
import ServicesTab from "@/components/carehome/operations/ServicesTab";
import MaintenanceLogTab from "@/components/carehome/operations/MaintenanceLogTab";
import InsuranceTab from "@/components/carehome/operations/InsuranceTab";
import LicensingTab from "@/components/carehome/operations/LicensingTab";

export const OPERATIONS_TABS = [
  { id: "utilities",    label: "Utilities",    icon: Plug },
  { id: "lease",        label: "Lease",        icon: FileSignature },
  { id: "licenses",     label: "Licenses",     icon: BadgeCheck },
  { id: "associations", label: "Associations", icon: Users },
  { id: "services",     label: "Services",     icon: Wrench },
  { id: "maintenance",  label: "Maintenance",  icon: Hammer },
  { id: "insurance",    label: "Insurance",    icon: ShieldCheck },
  { id: "licensing",    label: "Licensing",    icon: ClipboardList },
];

export default function OperationsTab({ facilityId, activeTab, onTabChange }) {
  if (!facilityId) {
    return (
      <div className="text-center py-16">
        <p className="text-sm text-muted-foreground">
          This care home is not linked to a facility record yet, so operations data cannot be loaded.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex gap-1 flex-wrap border-b border-border overflow-x-auto">
        {OPERATIONS_TABS.map(t => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => onTabChange(t.id)}
              className={`px-3 py-2 text-sm font-medium whitespace-nowrap border-b-2 transition-colors -mb-px flex items-center gap-1.5 ${
                activeTab === t.id
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {activeTab === "utilities"    && <UtilitiesTab facilityId={facilityId} />}
      {activeTab === "lease"        && <LeaseTab facilityId={facilityId} />}
      {activeTab === "licenses"     && <LicensesTab facilityId={facilityId} />}
      {activeTab === "associations" && <AssociationsTab facilityId={facilityId} />}
      {activeTab === "services"     && <ServicesTab facilityId={facilityId} />}
      {activeTab === "maintenance"  && <MaintenanceLogTab facilityId={facilityId} />}
      {activeTab === "insurance"    && <InsuranceTab facilityId={facilityId} />}
      {activeTab === "licensing"    && <LicensingTab facilityId={facilityId} />}
    </div>
  );
}
