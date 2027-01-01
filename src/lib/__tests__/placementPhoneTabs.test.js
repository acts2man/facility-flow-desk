import { describe, it, expect, vi } from "vitest";

vi.mock("@/components/communications/ChatUnreadBadge", () => ({ default: () => null }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({}) }));
vi.mock("@/contexts/MobileDrawerContext", () => ({ useMobileDrawer: () => ({}) }));

import { TAB_SETS, visibleTabs } from "@/components/mobile/MobileBottomTabBar.jsx";
import { canAccess } from "@/lib/permissions";

describe("placement agent phone tabs", () => {
  it("are Home, Leads, Inbox, Tasks, More", () => {
    expect(TAB_SETS.placement.map((t) => t.key)).toEqual(["home", "leads", "inbox", "tasks", "more"]);
  });
  it("the Inbox tab is drawn for a placement agent (the role can open /communications)", () => {
    const canOpen = (path) => canAccess("placement_agent", "user", path);
    expect(visibleTabs("placement_agent", canOpen).map((t) => t.key)).toContain("inbox");
  });
});
