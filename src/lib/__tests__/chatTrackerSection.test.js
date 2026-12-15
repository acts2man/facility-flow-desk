import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  CHAT_STATUS_TEXT, ENGAGEMENT_TEXT, ENGAGEMENT_TONE, NOT_WORK,
  cleanReason, rowAction, safeChatUrl, sortRows, stampText,
} from "../chatTracker";

const read = (p) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

describe("one action per row, so the wrong button cannot be pressed", () => {
  it("offers the AI an available chat", () => {
    expect(rowAction({ engagement: "available", chat_status: "working" }).action).toBe("engage");
  });
  it("offers only take-back on an engaged chat", () => {
    const a = rowAction({ engagement: "engaged", chat_status: "working" });
    expect(a.action).toBe("disengage");
    expect(a.label).toBe("Take it back");
  });
  it("offers only hand-back on a chat a person took", () => {
    expect(rowAction({ engagement: "paused_by_owner", chat_status: "working" }).action).toBe("reengage");
  });
  it("offers nothing on a closed chat, and says why", () => {
    const a = rowAction({ engagement: "closed", chat_status: "working" });
    expect(a.action).toBeNull();
    expect(a.why).toMatch(/closed/);
  });
  it("offers nothing on a finished or relocated chat, matching the database", () => {
    for (const st of NOT_WORK) {
      const a = rowAction({ engagement: "available", chat_status: st });
      expect(a.action, st).toBeNull();
      expect(a.why, st).toMatch(/nothing to pick up/);
    }
    // the same two statuses the SQL refuses
    const sql = read("supabase/migrations/20261202110000_chat_tracker_engagement.sql");
    expect(sql).toMatch(/i\.chat_status in \('done', 'moved'\)/);
  });
});

describe("the stamp is reported honestly", () => {
  it("says when the tracker has never been stamped", () => {
    expect(stampText({ stamp_state: null })).toMatch(/Not shown in the tracker yet/);
  });
  it("says when it agrees", () => {
    expect(stampText({ stamp_state: "engaged", stamp_current: true })).toBe("Shown in the tracker");
  });
  it("names the STALE value rather than implying it is current", () => {
    const t = stampText({ stamp_state: "available", stamp_current: false, engagement: "engaged" });
    expect(t).toMatch(/still shows/);
    expect(t).toMatch(/Not picked up/);
  });
});

describe("ordering and safety", () => {
  it("puts what the AI holds first, then what it could take", () => {
    const out = sortRows([
      { source_id: "c", engagement: "closed" },
      { source_id: "p", engagement: "paused_by_owner" },
      { source_id: "a", engagement: "available" },
      { source_id: "e", engagement: "engaged" },
    ]).map((r) => r.source_id);
    expect(out).toEqual(["e", "a", "p", "c"]);
  });
  it("breaks ties by most recently active", () => {
    const out = sortRows([
      { source_id: "old", engagement: "available", last_active: "2026-09-01" },
      { source_id: "new", engagement: "available", last_active: "2026-11-30" },
    ]).map((r) => r.source_id);
    expect(out).toEqual(["new", "old"]);
  });
  it("renders only claude.ai links", () => {
    expect(safeChatUrl("https://claude.ai/chat/abc")).toBe("https://claude.ai/chat/abc");
    for (const bad of ["http://claude.ai/chat/x", "https://evil.example/claude.ai/", "javascript:alert(1)", "", null]) {
      expect(safeChatUrl(bad), String(bad)).toBe("");
    }
  });
  it("a blank reason is nothing, not an empty string", () => {
    expect(cleanReason("   ")).toBeNull();
    expect(cleanReason("")).toBeNull();
    expect(cleanReason(null)).toBeNull();
    expect(cleanReason("  mine  ")).toBe("mine");
    expect(cleanReason("x".repeat(900))).toHaveLength(500);
  });
});

describe("the section and the database agree on vocabulary", () => {
  it("covers every engagement the CHECK allows", () => {
    const sql = read("supabase/migrations/20261202110000_chat_tracker_engagement.sql");
    const m = /check \(engagement = any \(array\[([^\]]*)\]\)\)/.exec(sql);
    const fromSql = m[1].split(",").map((x) => x.trim().replace(/^'|'$/g, "")).sort();
    expect(Object.keys(ENGAGEMENT_TEXT).sort()).toEqual(fromSql);
    expect(Object.keys(ENGAGEMENT_TONE).sort()).toEqual(fromSql);
  });
  it("covers every chat status the intake CHECK allows", () => {
    // from the original intake migration
    const sql = read("supabase/migrations/20261123235000_ai_developer_project_intake.sql");
    const m = /chat_status[\s\S]{0,200}?in \(([^)]*)\)/.exec(sql) || /chat_status = any \(array\[([^\]]*)\]\)/.exec(sql);
    if (m) {
      const fromSql = m[1].split(",").map((x) => x.trim().replace(/^'|'$/g, "")).filter(Boolean).sort();
      expect(Object.keys(CHAT_STATUS_TEXT).sort()).toEqual(fromSql);
    }
  });
});

describe("the component talks to the database the one allowed way", () => {
  const api = read("src/lib/chatTrackerApi.js");
  const cmp = read("src/components/support/ChatTrackerSection.jsx");

  it("every mutator dry-runs before it writes", () => {
    for (const fn of ["ai_dev_chat_engage", "ai_dev_chat_disengage", "ai_dev_chat_reengage"]) {
      expect(api, fn).toContain(`p_dry_run: true`);
      expect(api, fn).toContain(fn);
    }
    expect((api.match(/p_dry_run: true/g) || []).length).toBe(3);
  });

  it("names only the chat-tracker RPCs, so a new door cannot appear by accident", () => {
    const called = [...api.matchAll(/call\("([a-z0-9_]+)"/g)].map((m) => m[1]).sort();
    expect([...new Set(called)]).toEqual([
      "ai_dev_chat_disengage", "ai_dev_chat_engage", "ai_dev_chat_reengage",
      "ai_dev_chat_stamp_pending", "ai_dev_chat_tracker_overview",
    ]);
  });

  it("the component touches no table directly", () => {
    expect(cmp).not.toMatch(/\.from\(/);
    expect(cmp).not.toMatch(/supabase/);
  });

  it("tells the person a take-back is not destructive", () => {
    expect(cmp).toMatch(/Nothing the AI developer already produced is discarded/);
  });

  it("shows the stamp backlog rather than hiding it", () => {
    expect(cmp).toMatch(/not yet shown in the tracker/);
    expect(cmp).toMatch(/stamp_out_of_date/);
  });

  it("says a chat's notes are context, not approval", () => {
    expect(cmp).toMatch(/context, never approval/);
  });

  it("is wired into the page as its own tab", () => {
    const page = read("src/pages/AIDeveloper.jsx");
    expect(page).toMatch(/<TabsTrigger value="chats">Chat Tracker<\/TabsTrigger>/);
    expect(page).toMatch(/<TabsContent value="chats"><ChatTrackerSection \/><\/TabsContent>/);
  });
});
