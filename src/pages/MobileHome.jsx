import { useCallback, useMemo } from "react";
import { format } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import PullToRefresh from "@/components/mobile/PullToRefresh";
import HomeFAB from "@/components/mobile/home/HomeFAB";
import CaregiverHome from "@/components/mobile/home/CaregiverHome";
import AdministratorHome from "@/components/mobile/home/AdministratorHome";
import PlacementHome from "@/components/mobile/home/PlacementHome";
import AccountingHome from "@/components/mobile/home/AccountingHome";
import ExecutiveHome from "@/components/mobile/home/ExecutiveHome";
import MobileOverseerToday from "@/components/mobile/overseer/MobileOverseerToday";

// Mobile-only home screen rendered at "/".
// Desktop "/" continues to render the existing Dashboard component — see
// App.jsx where the root route uses ResponsiveContainer to pick between
// MobileHome (this file) and Dashboard.
//
// This component picks one of five variants based on the user's primary
// functionalRole. Per the brief, users with additionalRoles use the primary
// role to drive the home screen (no role switcher in Phase 3).
//
// Role mapping (matches the approved Phase 2 + Phase 3 mapping):
//   caregiver                                                       -> CaregiverHome
//   home_admin, home_director, compliance_manager                   -> AdministratorHome
//   home_overseer (Administrator Overseer)                          -> MobileOverseerToday (no FAB)
//   placement_agent, resident_services_coordinator                  -> PlacementHome
//   accounting_manager, office_manager                              -> AccountingHome
//   app_manager, executive_director, it_department                  -> ExecutiveHome
//   null / unrecognized                                             -> AdministratorHome (safe default)

export function pickVariant(functionalRole) {
  switch (functionalRole) {
    case "caregiver":
      return { key: "caregiver", Component: CaregiverHome, fabVariant: "caregiver", label: "Caregiver" };
    case "placement_agent":
    case "resident_services_coordinator":
      return { key: "placement", Component: PlacementHome, fabVariant: "placement", label: "Placement" };
    case "accounting_manager":
    case "office_manager":
      return { key: "accounting", Component: AccountingHome, fabVariant: "accounting", label: "Accounting" };
    case "app_manager":
    case "executive_director":
    case "it_department":
      return { key: "executive", Component: ExecutiveHome, fabVariant: "executive", label: "Executive" };
    // Home Directors and Team Leads run homes, not the books: they get the
    // care-home screen (occupancy, alerts, admissions, hospitalized), not
    // A/R or uncoded charges (2026-12-15).
    case "home_admin":
    case "home_director":
    case "compliance_manager":
      return { key: "administrator", Component: AdministratorHome, fabVariant: "administrator", label: "Administrator" };
    case "home_overseer":
      // No FAB: HomeFAB has no overseer actions and falls back to the Administrator ones, which are pages she cannot open.
      return { key: "overseer", Component: MobileOverseerToday, fabVariant: null, label: "Administrator Overseer" };
    default:
      return { key: "administrator", Component: AdministratorHome, fabVariant: "administrator", label: "Administrator" };
  }
}

function greetingForHour(hour) {
  if (hour < 5) return "Good night";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  if (hour < 21) return "Good evening";
  return "Good night";
}

export default function MobileHome() {
  useMobileTitle("Home");
  const { user, functionalRole } = useAuth();
  const qc = useQueryClient();

  const variant = useMemo(() => pickVariant(functionalRole), [functionalRole]);

  const handleRefresh = useCallback(async () => {
    // Invalidate every active query so each card refetches.
    await qc.invalidateQueries();
  }, [qc]);

  const firstName = user?.first_name || (user?.full_name ? user.full_name.split(" ")[0] : null) || "there";
  const greeting = `${greetingForHour(new Date().getHours())}, ${firstName}`;
  const dateLabel = format(new Date(), "EEEE, MMM d");

  const VariantComponent = variant.Component;

  return (
    <>
      <PullToRefresh onRefresh={handleRefresh}>
        <div className="space-y-3 pb-2">
          {/* Greeting header */}
          <div className="pt-1">
            <h1 className="text-xl font-bold text-foreground leading-tight">{greeting}</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              {dateLabel} · {variant.label}
            </p>
          </div>

          <VariantComponent />
        </div>
      </PullToRefresh>

      {variant.fabVariant && <HomeFAB variant={variant.fabVariant} />}
    </>
  );
}
