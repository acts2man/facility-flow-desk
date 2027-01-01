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

  it("other seats get Chat once, in Communications, directly under Emails", () => {
    for (const role of ["executive_director", "app_manager", "accounting_manager", "home_director", "placement_agent"]) {
      // Emails itself needs the Communications group for seats that are not full-nav, so Chat follows the same grant.
      const groups = buildNavGroups(role, "user", [], ["Communications"]);
      expect(flat(groups).filter(p => p === "/team-chat")).toHaveLength(1);
      const comm = groups.find(g => g.label === "Communications");
      const paths = comm.items.map(i => i.path);
      expect(paths[paths.indexOf("/communications?tab=conversations") + 1]).toBe("/team-chat");
      expect(groups.find(g => g.label === null)?.items.some(i => i.path === "/team-chat") ?? false).toBe(false);
    }
  });

  it("the overseer keeps one top-level Chat item and no Communications group", () => {
    const groups = buildNavGroups("home_overseer", "user", [], []);
    expect(flat(groups).filter(p => p === "/team-chat")).toHaveLength(1);
    expect(groups.find(g => g.label === "Communications")).toBeUndefined();
  });

  it("Chat is not a folder in the email list, and chat links and pushes open the Chat page", () => {
    const rail = fs.readFileSync("src/components/communications/workspace/FolderRail.jsx", "utf8");
    expect(rail).not.toMatch(/label="Internal Chat"/);
    const comm = fs.readFileSync("src/pages/Communications.jsx", "utf8");
    expect(comm).toMatch(/navigate\(`\/team-chat\?thread=/);
    const rules = fs.readFileSync("supabase/functions/calendar-push/rules.ts", "utf8");
    expect(rules).toMatch(/url: "\/team-chat", tag: `chat-/);
  });

  it("chat-only Communications loads no email lists and filters to chats", () => {
    const src = fs.readFileSync("src/pages/Communications.jsx", "utf8");
    expect(src).toMatch(/isSupervisor = !chatOnly &&/);
    expect(src).toMatch(/enabled: !!user && !isSupervisor && !chatOnly/);
    expect(src).toMatch(/!chatOnly &&\s+!!user &&\s+!isSupervisor &&\s+getWorkforceInboxScope/);
    expect(src).toMatch(/\.filter\(t => !chatOnly \|\| \(\(t\.source_channel === "internal"/);
    expect(src).toMatch(/\{!chatOnly && <div style/);
    const page = fs.readFileSync("src/pages/TeamChat.jsx", "utf8");
    // The Chat page (2027-01-01) is its own screen: no email screen or email list is imported or read there.
    expect(page).not.toMatch(/Communications"|GHLInboxPanel|FolderRail|EmailCompose/);
    expect(page).toMatch(/isInternalParticipant/);
    for (const f of fs.readdirSync("src/components/chat")) expect(fs.readFileSync(`src/components/chat/${f}`, "utf8")).not.toMatch(/GHLInboxPanel|FolderRail|department_key: "(?!internal)/);
  });

  it("a new chat or group opens straight away, on a phone too (message box shows)", () => {
    const src = fs.readFileSync("src/pages/Communications.jsx", "utf8");
    const fn = src.slice(src.indexOf("function handleNewDMCreated"), src.indexOf("function handleSelectThread"));
    expect(fn).toMatch(/setPinnedThread\(thread\)/);
    expect(fn).toMatch(/setMobileView\("thread"\)/);
  });
});
