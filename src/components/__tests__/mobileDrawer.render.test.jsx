/**
 * @vitest-environment jsdom
 *
 * The phone "More" drawer must render for every role, with a home and without.
 *
 * WHY THIS TEST EXISTS. Commit 3a868fc (overseer portal PR A) made the helper
 * DrawerNavGroups pass `practice={practiceHome}` to the My Homes accordion, but
 * `practiceHome` is a local of MobileDrawer, not of DrawerNavGroups. The name
 * was therefore undefined in that scope, and the drawer threw
 * "ReferenceError: practiceHome is not defined" the moment the My Homes group
 * was drawn - i.e. tapping More on a phone crashed to the error screen for
 * home_director, home_admin, compliance_manager and home_overseer whenever the
 * login had at least one home. A pure-function test of myHomesNav.js could not
 * see it; only drawing the component does.
 *
 * So this file draws the REAL MobileDrawer (open) into a DOM with createRoot,
 * for six roles x {one home, no home}, and asserts that it rendered without an
 * error and that "My Homes" appears exactly for the roles and cases that
 * shouldShowMyHomes() says. The hooks and badges around it are stubbed: they
 * fetch, and the drawer's own rendering is what is under test.
 *
 * `@vitest-environment jsdom` gives a DOM to THIS FILE ONLY.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const state = vi.hoisted(() => ({ role: null, facilities: [], overseerAccess: null }));

vi.mock("@/lib/AuthContext", () => ({
  useAuth: () => ({
    functionalRole: state.role,
    additionalRoles: [],
    user: { id: "u-test", email: "test@example.invalid", role: "user", full_name: "Test Login" },
    actualUser: { id: "u-test", email: "test@example.invalid", role: "user", full_name: "Test Login" },
    allowedFacilityIds: state.facilities.map((f) => f.id),
    isImpersonating: false,
    tabAccess: [],
  }),
}));
vi.mock("@/lib/FacilityContext", () => ({
  useFacility: () => ({
    myFacilities: state.facilities,
    activeFacilityId: null,
    setActiveFacility: () => {},
  }),
}));
// The light/dark switch moved into the phone menu footer (2026-12-15); it
// reads ThemeContext, which this harness does not mount.
vi.mock("@/components/ThemeToggle", () => ({ default: () => null }));
vi.mock("@/contexts/MobileDrawerContext", () => ({
  useMobileDrawer: () => ({ open: true, closeDrawer: () => {} }),
}));
vi.mock("@/contexts/PWAInstallContext", () => ({
  usePWAInstall: () => ({ canInstall: false, isStandalone: true, isIOS: false, install: () => {} }),
}));
vi.mock("@/hooks/useOverseerAccess", () => ({
  useOverseerAccess: () => ({ loading: false, access: state.overseerAccess, error: null, refetch: () => {} }),
}));
vi.mock("@/hooks/useSecurityPolicyAccess", () => ({
  useSecurityPolicyAccess: () => ({ showMenu: false }),
}));
vi.mock("@/hooks/useCalendarOpen", () => ({ useCalendarOpen: () => ({ open: false, loading: false }) }));
vi.mock("@/hooks/useWeeklyInsuranceCheckVisibility", () => ({
  useWeeklyInsuranceCheckVisibility: () => ({ visible: false }),
}));
vi.mock("@/api/base44Client", () => ({ base44: { auth: { logout: () => Promise.resolve() } } }));
vi.mock("@/components/AlertBadge", () => ({ default: () => null }));
vi.mock("@/components/DeliveryQueueBadge", () => ({ default: () => null }));
vi.mock("@/components/TasksNavBadge", () => ({ default: () => null }));
vi.mock("@/components/communications/ChatUnreadBadge", () => ({ default: () => null }));
vi.mock("@/components/AttendanceAlertsBadge", () => ({ default: () => null }));
vi.mock("@/components/ui/SignedImage", () => ({ default: () => null }));
vi.mock("@/components/support/SupportNotificationsProvider", () => ({ SupportNavBadge: () => null }));
vi.mock("@/components/support/SupportAdminNotificationsProvider", () => ({ SupportAdminNavBadge: () => null }));

// The repo's vitest has no React plugin, so JSX here and in the drawer uses the
// classic transform and needs a global React.
globalThis.React = React;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { default: MobileDrawer } = await import("@/components/mobile/MobileDrawer.jsx");

class Boundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { this.props.onError(error); }
  render() { return this.state.error ? null : this.props.children; }
}

const HOME = { id: "fac-1", name: "#1 Test Home", home_number: 1 };

let container;
let root;
let consoleError;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  // React logs a caught render error to console.error; keep the output readable.
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  consoleError.mockRestore();
});

function renderDrawer({ role, withHome, overseerAccess = null }) {
  state.role = role;
  state.facilities = withHome ? [HOME] : [];
  state.overseerAccess = overseerAccess;
  let caught = null;
  act(() => {
    root.render(
      <MemoryRouter initialEntries={["/"]}>
        <Boundary onError={(e) => { caught = e; }}>
          <MobileDrawer />
        </Boundary>
      </MemoryRouter>,
    );
  });
  // The drawer is a Radix Sheet, so its content is portalled into document.body.
  return { error: caught, text: document.body.textContent || "" };
}

const MY_HOMES_ROLES = ["home_overseer", "home_director", "home_admin", "compliance_manager"];
const OTHER_ROLES = ["executive_director", "caregiver"];

describe("MobileDrawer renders for every role (regression: practiceHome ReferenceError)", () => {
  for (const role of [...MY_HOMES_ROLES, ...OTHER_ROLES]) {
    for (const withHome of [true, false]) {
      const expectMyHomes = withHome && MY_HOMES_ROLES.includes(role);
      it(`${role}, ${withHome ? "one home" : "no home"}: renders, My Homes ${expectMyHomes ? "shown" : "absent"}`, () => {
        const { error, text } = renderDrawer({ role, withHome });
        expect(error ? `${error.name}: ${error.message}` : null).toBeNull();
        expect(text).toContain("Log out");
        expect(text.includes("My Homes")).toBe(expectMyHomes);
      });
    }
  }

  it("home_overseer with no home but Practice Home access: renders, My Homes shown with Practice Home", () => {
    const { error, text } = renderDrawer({
      role: "home_overseer",
      withHome: false,
      overseerAccess: { ok: true, practice_access: true },
    });
    expect(error ? `${error.name}: ${error.message}` : null).toBeNull();
    expect(text).toContain("My Homes");
  });
});
