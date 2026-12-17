/**
 * Operations — the eight-tab facility-operations module on the care-home page.
 *
 * Everything under here is keyed to facility.id (not care_home.id): all eleven
 * tables carry facility_id.
 *
 * Fire Extinguishers is a ninth sub-tab with its OWN role rule (canViewFireExtinguishers, the twin of the database's
 * can_use_fire_extinguisher_records()), so it is kept out of OPERATIONS_TABS and appended after the role filter.
 */

import React from "react";
import {
  BadgeCheck, ClipboardList, FileSignature, Flame, Hammer, Plug, ShieldCheck, Users, Wrench,
} from "lucide-react";
import UtilitiesTab from "@/components/carehome/operations/UtilitiesTab";
import LeaseTab from "@/components/carehome/operations/LeaseTab";
import LicensesTab from "@/components/carehome/operations/LicensesTab";
import AssociationsTab from "@/components/carehome/operations/AssociationsTab";
import ServicesTab from "@/components/carehome/operations/ServicesTab";
import MaintenanceLogTab from "@/components/carehome/operations/MaintenanceLogTab";
import InsuranceTab from "@/components/carehome/operations/InsuranceTab";
import LicensingTab from "@/components/carehome/operations/LicensingTab";
import FireExtinguishersTab from "@/components/carehome/operations/FireExtinguishersTab";
import { useAuth } from "@/lib/AuthContext";
import { canViewOperationsTab } from "@/lib/permissions";
import { canViewFireExtinguishers } from "@/lib/fireExtinguisher";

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

export const FIRE_EXTINGUISHERS_TAB = { id: "fire_extinguishers", label: "Fire Extinguishers", icon: Flame };

/**
 * @param {object} p
 * @param {string} p.facilityId
 * @param {string} p.activeTab      which sub-tab is showing
 * @param {Function} p.onTabChange
 * @param {string|null} [p.focusId] a record id a cross-tab link (Documents →
 *   source tab) asked this sub-tab to open and scroll to.
 */
export default function OperationsTab({ facilityId, activeTab: requestedTab, onTabChange, focusId = null }) {
  // Licenses and Licensing are shown by role only (canViewOperationsTab); a
  // seat without them never gets the buttons, and a request for a hidden tab
  // (e.g. a Documents-tab link) falls back to the first visible one.
  const { functionalRole, user } = useAuth();
  const tabs = OPERATIONS_TABS.filter(t => canViewOperationsTab(t.id, functionalRole));
  if (canViewFireExtinguishers(functionalRole, user?.role)) tabs.push(FIRE_EXTINGUISHERS_TAB);
  if (tabs.length === 0) {
    return (
      <div className="text-center py-16">
        <p className="text-sm text-muted-foreground">Operations records are not available for your role.</p>
      </div>
    );
  }
  const activeTab = tabs.some(t => t.id === requestedTab) ? requestedTab : tabs[0].id;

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
        {tabs.map(t => {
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
      {activeTab === "lease"        && <LeaseTab facilityId={facilityId} focusId={focusId} />}
      {activeTab === "licenses"     && <LicensesTab facilityId={facilityId} focusId={focusId} />}
      {activeTab === "associations" && <AssociationsTab facilityId={facilityId} focusId={focusId} />}
      {activeTab === "services"     && <ServicesTab facilityId={facilityId} focusId={focusId} />}
      {activeTab === "maintenance"  && <MaintenanceLogTab facilityId={facilityId} focusId={focusId} />}
      {activeTab === "insurance"    && <InsuranceTab facilityId={facilityId} focusId={focusId} />}
      {activeTab === "licensing"    && <LicensingTab facilityId={facilityId} focusId={focusId} />}
      {activeTab === "fire_extinguishers" && <FireExtinguishersTab facilityId={facilityId} focusId={focusId} />}
    </div>
  );
}
