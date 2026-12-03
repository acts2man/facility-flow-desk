// Proof (a): a home_overseer sees "Place on Hold" on a resident in HER home, and no hold control anywhere else.
// Renders the real OverseerResidentView (server render, stubbed data layer) with the real overseerResident rules.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";

vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win; win.top = win; globalThis.window = win;
});

const S = vi.hoisted(() => ({ byKey: {}, role: "home_overseer", allowed: ["home-16"] }));
const DIALOG = vi.hoisted(() => ({ props: null }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }) => ({ data: S.byKey[queryKey[0]], isLoading: false }),
  useMutation: () => ({ mutate() {}, isPending: false }),
  useQueryClient: () => ({ invalidateQueries() {} }),
}));
vi.mock("react-router-dom", () => ({ useParams: () => ({ id: "res-1" }), useNavigate: () => () => {}, useSearchParams: () => [new URLSearchParams("")] }));
vi.mock("@/api/base44Client", () => ({ base44: { entities: {} } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ actualUser: { id: "u1", role: "user" }, user: { role: "user" }, actualFunctionalRole: S.role, functionalRole: S.role }) }));
vi.mock("@/lib/facilityAccess", () => ({ useFacilityAccess: () => ({ allowedFacilityIds: S.allowed, isReady: true }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast() {} }) }));
// Tab bodies are not under test here.
vi.mock("@/components/notes/ResidentNotesTab", () => ({ default: () => null }));
vi.mock("@/components/care/MARTab", () => ({ default: () => null }));
vi.mock("@/components/care/AssessmentsTab", () => ({ default: () => null }));
vi.mock("@/components/residents/ResidentAlertsTab", () => ({ default: () => null }));
vi.mock("@/components/residents/ResidentTasksTab", () => ({ default: () => null }));
vi.mock("@/components/residents/ResidentOverviewCard", () => ({ default: () => null }));
vi.mock("@/components/residents/AssignmentHistory", () => ({ default: () => null }));
vi.mock("@/components/overseer/resident/OverseerComplianceTab", () => ({ default: () => null }));
vi.mock("@/components/overseer/resident/OverseerDocumentsTab", () => ({ default: () => null }));
vi.mock("@/components/overseer/resident/OverseerContactsTab", () => ({ default: () => null }));
vi.mock("@/components/overseer/resident/OverseerTransportTab", () => ({ default: () => null }));
vi.mock("@/components/residents/TransportationTab", () => ({ default: () => null }));
// The real dialog is mounted closed; record that it is mounted and with which props.
vi.mock("@/components/billing/HoldEventDialog.jsx", () => ({ default: (p) => { DIALOG.props = p; return null; } }));

import OverseerResidentView from "@/components/residents/OverseerResidentView";

function render({ status = "active", home = "home-16", hold = null, role = "home_overseer" } = {}) {
  S.role = role;
  DIALOG.props = null;
  S.byKey = {
    residents: { id: "res-1", first_name: "Test", last_name: "Resident", status },
    "resident-assignments": [{ id: "a1", resident_id: "res-1", status: "active", bed_id: "b1" }],
    "all-beds": [{ id: "b1", room_id: "r1" }],
    "all-rooms": [{ id: "r1", facility_id: home }],
    facilities: [{ id: home, name: "Home" }],
    "hold-events": hold ? [hold] : [],
  };
  return renderToString(<OverseerResidentView />);
}

describe("overseer resident page: hold controls", () => {
  it("her home, current resident, no hold: Place on Hold, and the shared HoldEventDialog mounted with no billing profiles", () => {
    const html = render();
    expect(html).toMatch(/<\/svg>Place on Hold/);
    expect(html).not.toContain("Mark Returned");
    expect(html).not.toContain("Update Hold");
    expect(DIALOG.props).toBeTruthy();
    expect(DIALOG.props.mode).toBe("place");
    expect(DIALOG.props.billingProfiles).toEqual([]);
    expect(DIALOG.props.resident.id).toBe("res-1");
  });
  it("her home, active hold: Update Hold and Mark Returned, and not Place on Hold", () => {
    const html = render({ hold: { id: "h1", status: "active", resident_id: "res-1" } });
    expect(html).toMatch(/<\/svg>Update Hold/);
    expect(html).toMatch(/<\/svg>Mark Returned/);
    expect(html).not.toContain("Place on Hold");
    expect(DIALOG.props.activeHoldEvent.id).toBe("h1");
  });
  it("a resident in ANOTHER home: the page is refused and no hold control or dialog is mounted", () => {
    const html = render({ home: "home-99" });
    expect(html).toContain("This resident is not at one of your homes.");
    expect(html).not.toContain("Place on Hold");
    expect(html).not.toContain("Update Hold");
    expect(DIALOG.props).toBe(null);
  });
  it("a role other than home_overseer sees no hold control on this view", () => {
    const html = render({ role: "caregiver", hold: { id: "h1", status: "active", resident_id: "res-1" } });
    expect(html).not.toContain("Place on Hold");
    expect(html).not.toContain("Update Hold");
    expect(html).not.toContain("Mark Returned");
    expect(DIALOG.props).toBe(null);
  });
  it("Update Hold opens the SAME dialog in the staff page's own 'update' mode (reused, not copied)", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("src/components/residents/OverseerResidentView.jsx", "utf8");
    expect(src).toMatch(/setHoldDialogMode\("update"\); setHoldDialogOpen\(true\);[\s\S]{0,120}Update Hold/);
    expect(src).toContain('import HoldEventDialog from "@/components/billing/HoldEventDialog.jsx"');
    expect(src).not.toMatch(/ResidentHoldEvent\.(update|create)/);
  });
});
