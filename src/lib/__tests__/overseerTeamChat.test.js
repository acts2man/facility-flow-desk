import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { overseerCanOpen } from "@/lib/overseerRoutes";
import { buildNavGroups } from "@/lib/navConfig";

const flat = (groups) => groups.flatMap((g) => g.items.map((i) => i.path));

describe("overseer Internal Chat (chat only)", () => {
  it("may open /team-chat but never /communications", () => {
    expect(overseerCanOpen("/team-chat")).toBe(true);
    expect(overseerCanOpen("/team-chat?thread=abc")).toBe(true);
    expect(overseerCanOpen("/communications")).toBe(false);
    expect(overseerCanOpen("/communications?tab=conversations")).toBe(false);
  });

  it("shows a Chat item to the overseer and no email item", () => {
    const paths = flat(buildNavGroups("home_overseer", "user", [], []));
    expect(paths).toContain("/team-chat");
    expect(paths.some((p) => p.startsWith("/communications"))).toBe(false);
  });

  it("does not add a second chat item for other seats", () => {
    for (const role of ["executive_director", "app_manager", "accounting_manager", "home_director", "placement_agent"]) {
      expect(flat(buildNavGroups(role, "user", [], []))).not.toContain("/team-chat");
    }
  });

  it("chat-only Communications loads no email lists and filters to chats", () => {
    const src = fs.readFileSync("src/pages/Communications.jsx", "utf8");
    expect(src).toMatch(/isSupervisor = !chatOnly &&/);
    expect(src).toMatch(/enabled: !!user && !isSupervisor && !chatOnly/);
    expect(src).toMatch(/!chatOnly &&\s+!!user &&\s+!isSupervisor &&\s+getWorkforceInboxScope/);
    expect(src).toMatch(/\.filter\(t => !chatOnly \|\| \(\(t\.source_channel === "internal"/);
    expect(src).toMatch(/\{!chatOnly && <div style/);
    const page = fs.readFileSync("src/pages/TeamChat.jsx", "utf8");
    expect(page).toMatch(/<Communications chatOnly \/>/);
  });

  it("a new chat or group opens straight away, on a phone too (message box shows)", () => {
    const src = fs.readFileSync("src/pages/Communications.jsx", "utf8");
    const fn = src.slice(src.indexOf("function handleNewDMCreated"), src.indexOf("function handleSelectThread"));
    expect(fn).toMatch(/setPinnedThread\(thread\)/);
    expect(fn).toMatch(/setMobileView\("thread"\)/);
  });
});
