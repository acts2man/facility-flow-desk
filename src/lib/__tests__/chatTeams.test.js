import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
const store = vi.hoisted(() => ({ threads: [], created: [] }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));
vi.mock("@/components/communications/ChatUnreadBadge", () => ({ default: () => null }));
vi.mock("@/api/base44Client", () => ({ base44: { entities: { CommunicationThread: {
  filter: async () => store.threads, create: async (o) => { store.created.push(o); return { id: "new", ...o }; } } } } }));
import { REACTIONS, activityTitle, avatarColor, dayLabel, filesFrom, initials, linkParts, openDirectChat, personName, phoneZoom, previewLine, seenSummary, shortStamp } from "@/lib/chatTeams";

const SQL = fs.readFileSync("supabase/migrations/20270105211700_chat_teams_style.sql", "utf8");

describe("Chat tab in the phone bottom bar", () => {
  it("sits before More for seats that can open Chat and is absent for caregivers", async () => {
    vi.doMock("@/lib/AuthContext", () => ({ useAuth: () => ({}) }));
    vi.doMock("@/contexts/MobileDrawerContext", () => ({ useMobileDrawer: () => ({}) }));
    const bar = await import("@/components/mobile/MobileBottomTabBar.jsx");
    const { canAccess } = await import("@/lib/permissions");
    const keys = (role, grants = []) => bar.withChatTab(bar.tabsForRole(role), (p) => canAccess(role, "user", p, [], grants)).map((t) => t.key);
    expect(keys("home_overseer")).toEqual(["today", "my-homes", "residents", "tasks", "chat", "more"]);
    expect(keys("executive_director")).toEqual(["home", "tasks", "inbox", "residents", "chat", "more"]);
    expect(keys("placement_agent")).toContain("chat");
    expect(keys("caregiver")).not.toContain("chat");
  });
});

describe("Teams-style chat rules", () => {
  it("reactions match the database CHECK", () => {
    const list = SQL.match(/kind in \(([^)]*)\)/)[1].match(/'(\w+)'/g).map((x) => x.replace(/'/g, ""));
    expect(REACTIONS.map((r) => r.kind).sort()).toEqual(list.sort());
  });
  it("new tables are locked: row security on, nothing granted to logins", () => {
    for (const t of ["chat_reaction", "chat_reply", "chat_favorite", "chat_activity_seen"]) expect(SQL).toMatch(new RegExp(`create table[^;]*${t}`));
    expect(SQL).not.toMatch(/grant (select|insert|update|delete|all)[^;]*to (authenticated|anon)/i);
  });
  it("shows a name, never an email address", () => {
    expect(personName({ first_name: "Ann", last_name: "Lake", email: "ann@x.test" })).toBe("Ann Lake");
    expect(personName({ email: "ann@x.test" })).toBe("No name on file");
    for (const f of ["src/components/communications/NewDirectMessageModal.jsx", "src/components/communications/chat/ChatExtras.jsx", "src/components/chat/ChatSidebar.jsx", "src/components/chat/ConversationView.jsx"])
      expect(fs.readFileSync(f, "utf8")).not.toMatch(/>\s*\{\w+\??\.email\}/);
  });
  it("previews, activity lines and seen line", () => {
    expect(previewLine(null)).toBe("No messages yet");
    expect(previewLine({ last_at: "x", last_mine: true, last_snippet: "a\nb" }, true)).toBe("You: a b");
    expect(previewLine({ last_at: "x", last_from: "Ann Lake", last_snippet: "hi" }, true)).toBe("Ann: hi");
    expect(previewLine({ last_at: "x", last_from: "Ann Lake", last_deleted: true }, false)).toBe("Message deleted");
    expect(activityTitle({ kind: "reaction", reaction: "heart", actor_name: "Ann", others: 0 })).toBe("Ann loved your message");
    expect(activityTitle({ kind: "reaction", reaction: "like", actor_name: "Ann", others: 2 })).toBe("Ann + 2 reacted");
    const at = "2027-01-01T20:00:00Z", late = "2027-01-01T21:00:00Z", early = "2027-01-01T19:00:00Z";
    expect(seenSummary([{ name: "Ann L", last_read_at: late }, { name: "Bob S", last_read_at: early }], at)).toBe("Seen by Ann");
    expect(seenSummary([{ name: "Ann L", last_read_at: late }, { name: "Bob S", last_read_at: late }], at)).toBe("Seen by everyone");
    expect(seenSummary([{ name: "Ann L", last_read_at: early }], at)).toBe("");
  });
  it("dates are Pacific", () => {
    const now = new Date("2027-01-02T03:00:00Z"); // 7 PM Jan 1 in Pacific
    expect(dayLabel("2027-01-01T20:00:00Z", now)).toBe("Today");
    expect(dayLabel("2027-01-01T03:00:00Z", now)).toBe("Yesterday");
    expect(shortStamp("2027-01-01T20:00:00Z", now)).toBe("12:00 PM");
    expect(shortStamp("2026-12-29T20:00:00Z", now)).toBe("12/29");
  });
  it("links, initials, colors and pasted files", () => {
    expect(linkParts("see https://a.test/x ok").map((p) => p.link)).toEqual([false, true, false]);
    expect(linkParts("javascript:alert(1)")[0].link).toBe(false);
    expect(initials("Ann Marie Lake")).toBe("AL");
    expect(avatarColor("Ann")).toBe(avatarColor("Ann"));
    const f = filesFrom({ files: [new File(["x"], "image.png", { type: "image/png" })] })[0];
    expect(f.name).toMatch(/^pasted-.*\.png$/);
  });
  it("enlarges only a phone showing the desktop site", () => {
    expect(phoneZoom({ innerWidth: 980, screenWidth: 412, touch: true })).toBeCloseTo(2.38, 1);
    expect(phoneZoom({ innerWidth: 412, screenWidth: 412, touch: true })).toBe(1);
    expect(phoneZoom({ innerWidth: 1440, screenWidth: 1440, touch: false })).toBe(1);
  });
  it("opens the chat that already exists instead of a second one", async () => {
    const me = { id: "a", first_name: "Ann", last_name: "L" }, bob = { id: "b", first_name: "Bob", last_name: "S", email: "b@x.test" };
    store.threads = [{ id: "g", notes: JSON.stringify({ participant_ids: ["a", "b"], is_group: true }) }, { id: "d", assigned_to: "b", notes: JSON.stringify({ participant_ids: ["b", "a"], is_group: false }) }];
    expect((await openDirectChat(me, bob)).id).toBe("d");
    store.threads = [];
    await openDirectChat(me, bob);
    expect(store.created[0].subject).toBe("Bob S");
    expect(JSON.stringify(store.created[0])).not.toContain("@");
  });
});
