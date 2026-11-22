// The Activity Log / Follow-up presentation rules, and the places where the client's vocabulary must match the SQL.
// The rules worth pinning are the honest ones: a day is a Pacific date and must not be shifted, a link is only offered
// when the database stored the reference, a hand-recorded entry says so, and the summary never claims a deployment.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ACTIVITY_KIND_LABEL, FOLLOWUP_STATUS_LABEL, activityLinks, canDispatchFollowup, dayHeading, entryTime,
  followupCounts, isAdministratorRecorded, isFollowupOpen, kindLabel, outcomeTone, sortFollowups, summarySentence,
  whyNotDispatchable,
} from "@/lib/aiDeveloperActivity";

const ROOT = path.resolve(__dirname, "../../..");
const MIGRATION = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261122034532_ai_developer_activity_followups.sql"), "utf8");

describe("the client's vocabulary matches the database's", () => {
  it("every kind the table allows has a label on screen, and no label is invented", () => {
    const check = /kind\s+text not null check \(kind in \(([\s\S]*?)\)\)/.exec(MIGRATION);
    expect(check).not.toBeNull();
    const kinds = [...check[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(kinds.length).toBeGreaterThan(15);
    for (const k of kinds) expect(ACTIVITY_KIND_LABEL[k], `no label for ${k}`).toBeTruthy();
    for (const k of Object.keys(ACTIVITY_KIND_LABEL)) expect(kinds, `${k} is not a kind the database stores`).toContain(k);
  });

  it("every follow-up status the table allows has a label, and no label is invented", () => {
    const check = /status\s+text not null default 'open' check \(status in \(([\s\S]*?)\)\)/.exec(MIGRATION);
    expect(check).not.toBeNull();
    const statuses = [...check[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(statuses).toEqual(expect.arrayContaining(["open", "resolved", "cancelled", "wont_do"]));
    for (const s of statuses) expect(FOLLOWUP_STATUS_LABEL[s], `no label for ${s}`).toBeTruthy();
    for (const s of Object.keys(FOLLOWUP_STATUS_LABEL)) expect(statuses).toContain(s);
  });

  it("an unknown kind degrades to a neutral word instead of throwing", () => {
    expect(kindLabel("something_new_from_a_later_migration")).toBe("Activity");
    expect(outcomeTone("whatever")).toBe("neutral");
  });
});

describe("a day is a Pacific calendar date and is never shifted", () => {
  it("names today and yesterday relative to the Pacific date it is given", () => {
    expect(dayHeading("2026-11-18", "2026-11-18")).toBe("Today");
    expect(dayHeading("2026-11-17", "2026-11-18")).toBe("Yesterday");
    expect(dayHeading("2026-11-15", "2026-11-18")).toMatch(/15 Nov 2026/);
  });

  it("crosses a month and a year boundary without drifting a day", () => {
    expect(dayHeading("2026-10-31", "2026-11-01")).toBe("Yesterday");
    expect(dayHeading("2025-12-31", "2026-01-01")).toBe("Yesterday");
    expect(dayHeading("2026-03-01", "2026-03-01")).toBe("Today");
  });

  it("renders the stored date itself, not the browser's reading of it", () => {
    // A date-only string put through `new Date()` is parsed as UTC midnight and prints as the previous day west of
    // Greenwich. The heading must show the date the database grouped by.
    expect(dayHeading("2026-11-18", "2026-01-01")).toMatch(/18 Nov 2026/);
    expect(dayHeading("", "2026-11-18")).toBe("");
  });

  it("shows the clock time of an entry in Pacific, with or without a zone on the timestamp", () => {
    expect(entryTime("2026-11-18T00:12:11Z")).toBe("4:12 PM");          // 00:12 UTC is the afternoon before, in PT
    expect(entryTime("2026-11-17 16:12:11-08")).toBe("4:12 PM");      // Postgres's two-digit offset
    expect(entryTime("2026-11-17 16:12:11-0800")).toBe("4:12 PM");    // and its four-digit one
    expect(entryTime("2026-11-18T00:12:11+00:00")).toBe("4:12 PM");
    expect(entryTime("2026-11-18 00:12:11")).toBe("4:12 PM");         // no zone at all means UTC
    expect(entryTime(null)).toBe("");
  });
});

describe("links are only offered when the database stored the reference", () => {
  it("builds ticket, issue, pull request, commit and evidence links from refs", () => {
    const links = activityLinks({ refs: {
      ticket_number: "TKT-01067", issue_number: 1061, pr_number: 1060,
      commit: "abcdef1234567890abcdef1234567890abcdef12",
      evidence_url: "https://github.com/acts2man/facility-flow-desk/pull/1060",
    } });
    expect(links.map((l) => l.label)).toEqual(["TKT-01067", "Issue #1061", "PR #1060", "abcdef12", "Evidence"]);
    expect(links[0].internal).toBe(true);
    expect(links[1].href).toBe("https://github.com/acts2man/facility-flow-desk/issues/1061");
    expect(links[3].href).toMatch(/\/commit\/abcdef1234567890abcdef1234567890abcdef12$/);
  });

  it("prefers the URL the database stored over one built from the number", () => {
    const [l] = activityLinks({ refs: { pr_number: 7, pr_url: "https://github.com/acts2man/facility-flow-desk/pull/7" } });
    expect(l.href).toBe("https://github.com/acts2man/facility-flow-desk/pull/7");
  });

  it("offers nothing when there is nothing to point at, and never a half-built URL", () => {
    expect(activityLinks({ refs: {} })).toEqual([]);
    expect(activityLinks({})).toEqual([]);
    expect(activityLinks({ refs: { issue_number: "1061" } })).toEqual([]);   // a string is not an issue number
    expect(activityLinks({ refs: { commit: "not-a-sha" } })).toEqual([]);
    expect(activityLinks({ refs: { evidence_url: "http://insecure.example" } })).toEqual([]);
  });

  it("says when a fact was typed in by an administrator rather than observed", () => {
    expect(isAdministratorRecorded({ source: "manual_admin" })).toBe(true);
    expect(isAdministratorRecorded({ source: "release" })).toBe(false);
  });
});

describe("the daily summary counts and never narrates", () => {
  it("reports a quiet day as quiet", () => {
    expect(summarySentence({ total: 0 })).toBe("Nothing was recorded on this day.");
    expect(summarySentence(null)).toBe("Nothing was recorded on this day.");
  });

  it("mentions a deployment only from the gate's own verified count", () => {
    const s = summarySentence({ total: 4, merged: 1, deployments_verified: 1, failures: 0, blocked: 0 });
    expect(s).toMatch(/1 merged/);
    expect(s).toMatch(/1 deployment verified/);
    // A merge with no verified deployment must not read as a deployment at all.
    const merged = summarySentence({ total: 2, merged: 1, deployments_verified: 0 });
    expect(merged).toMatch(/1 merged/);
    expect(merged).not.toMatch(/deploy/i);
  });

  it("counts failures and work waiting on a person", () => {
    const s = summarySentence({ total: 6, failures: 2, blocked: 1, awaiting_people: 3 });
    expect(s).toMatch(/2 failures/);
    expect(s).toMatch(/1 held for a person/);
    expect(s).toMatch(/3 follow-ups waiting on a person/);
  });

  it("uses singular and plural correctly", () => {
    expect(summarySentence({ total: 1, assignments_sent: 1 })).toMatch(/1 assignment sent/);
    expect(summarySentence({ total: 2, assignments_sent: 2 })).toMatch(/2 assignments sent/);
    expect(summarySentence({ total: 1, awaiting_people: 1 })).toMatch(/1 follow-up waiting/);
  });
});

describe("follow-ups: what the dashboard may offer", () => {
  const open = { status: "open", protected_area: false, acceptance_criteria: ["a"], priority: "medium" };

  it("offers automatic dispatch only for open, unprotected work that has acceptance criteria", () => {
    expect(canDispatchFollowup(open)).toBe(true);
    expect(canDispatchFollowup({ ...open, protected_area: true })).toBe(false);
    expect(canDispatchFollowup({ ...open, acceptance_criteria: [] })).toBe(false);
    expect(canDispatchFollowup({ ...open, status: "dispatched" })).toBe(false);
    expect(canDispatchFollowup({ ...open, status: "resolved" })).toBe(false);
    expect(canDispatchFollowup(null)).toBe(false);
  });

  it("says why protected work needs a person, in the words shown on screen", () => {
    expect(whyNotDispatchable({ ...open, protected_area: true, protected_reason: "it needs a migration" }))
      .toBe("Needs a person: it needs a migration");
    expect(whyNotDispatchable({ ...open, acceptance_criteria: [] })).toMatch(/at least one acceptance criterion/);
    expect(whyNotDispatchable(open)).toBeNull();
  });

  it("treats dispatched and blocked work as still open: only a person closes a follow-up", () => {
    expect(isFollowupOpen({ status: "dispatched" })).toBe(true);
    expect(isFollowupOpen({ status: "in_progress" })).toBe(true);
    expect(isFollowupOpen({ status: "blocked" })).toBe(true);
    expect(isFollowupOpen({ status: "resolved" })).toBe(false);
    expect(isFollowupOpen({ status: "cancelled" })).toBe(false);
    expect(isFollowupOpen({ status: "wont_do" })).toBe(false);
  });

  it("sorts what needs attention first, then by priority, then oldest", () => {
    const rows = [
      { id: "r", status: "resolved", priority: "high", created_at: "2026-01-01" },
      { id: "o-low", status: "open", priority: "low", created_at: "2026-01-01" },
      { id: "o-high", status: "open", priority: "high", created_at: "2026-01-02" },
      { id: "b", status: "blocked", priority: "high", created_at: "2026-01-01" },
      { id: "o-high-older", status: "open", priority: "high", created_at: "2026-01-01" },
    ];
    expect(sortFollowups(rows).map((f) => f.id)).toEqual(["o-high-older", "o-high", "o-low", "b", "r"]);
    expect(sortFollowups(null)).toEqual([]);
  });

  it("counts open, protected-and-open, and closed", () => {
    const c = followupCounts([
      { status: "open", protected_area: true }, { status: "open", protected_area: false },
      { status: "dispatched", protected_area: false }, { status: "resolved", protected_area: true },
    ]);
    expect(c).toEqual({ total: 4, open: 2, protected: 1, waiting: 3, closed: 1 });
  });
});

describe("the guarantees the migration makes are the ones the panels claim", () => {
  it("the activity log is append-only and unwritable by a browser role", () => {
    expect(MIGRATION).toMatch(/the activity log is append-only/);
    expect(MIGRATION).toMatch(/revoke all on table public\.ai_developer_activity from anon, authenticated/);
    expect(MIGRATION).toMatch(/on conflict \(event_key\) do nothing/);
  });

  it("a follow-up cannot be deleted and cannot be resolved without a verification note", () => {
    expect(MIGRATION).toMatch(/a follow-up is never deleted/);
    expect(MIGRATION).toMatch(/a follow-up is resolved only with a note saying what was verified/);
    expect(MIGRATION).toMatch(/protected work is never dispatched automatically/);
  });

  it("a deployment entry comes only from the gate's own deployed phase", () => {
    expect(MIGRATION).toMatch(/when 'deployed' then 'deploy_verified'/);
    // and nothing else in the migration mints that kind
    const mints = [...MIGRATION.matchAll(/'deploy_verified'/g)].length;
    expect(mints).toBeLessThanOrEqual(4);
  });

  it("the panels are on the AI Developer page", () => {
    const page = fs.readFileSync(path.join(ROOT, "src/pages/AIDeveloper.jsx"), "utf8");
    expect(page).toMatch(/<FollowupList \/>/);
    expect(page).toMatch(/<ActivityLog \/>/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Post-deployment corrections (migration 20261122042112): evidence links on every entry, and the PUBLIC/anon EXECUTE
// grants removed. These are regression tests in the strict sense - the grants were world-executable in production once,
// and nothing in CI noticed. If a later migration re-grants them, or drops a function from the hardening list, this
// fails rather than the fact being discovered by another acceptance pass.
describe("activity refs and grant hardening", () => {
  const refsMigration = fs.readFileSync(
    path.join(ROOT, "supabase/migrations/20261122042112_ai_developer_activity_refs_and_grants.sql"), "utf8");

  const BROWSER_CALLABLE = [
    "ai_developer_activity_feed", "ai_developer_activity_summary", "ai_developer_activity_record_historical",
    "ai_developer_followup_list", "ai_developer_followup_create", "ai_developer_followup_resolve",
    "ai_developer_followup_reopen", "ai_developer_followup_cancel", "ai_developer_followup_wont_do",
    "ai_developer_followup_block", "ai_developer_followup_handoff",
  ];

  it("hardens every browser-callable function, naming each one", () => {
    const block = refsMigration.slice(refsMigration.indexOf("v_names text[] := array["));
    for (const fn of BROWSER_CALLABLE) expect(block).toContain(`'${fn}'`);
    expect(BROWSER_CALLABLE).toHaveLength(11);
  });

  it("revokes from PUBLIC and anon while keeping authenticated and service_role", () => {
    expect(refsMigration).toMatch(/revoke all on function %s from public/);
    expect(refsMigration).toMatch(/revoke all on function %s from anon/);
    expect(refsMigration).toMatch(/grant execute on function %s to authenticated/);
    expect(refsMigration).toMatch(/grant execute on function %s to service_role/);
  });

  it("asserts the count, so a renamed function cannot silently stay world-executable", () => {
    expect(refsMigration).toMatch(/expected % browser-callable functions to harden, found %/);
  });

  it("verifies the hardening took effect inside the same transaction", () => {
    expect(refsMigration).toMatch(/has_function_privilege\('anon'/);
    expect(refsMigration).toMatch(/grant hardening did not hold for/);
  });

  it("never re-grants anything to anon anywhere in the migration", () => {
    // Comments are stripped first: the file's own prose explains the anon grants it removes, and matching that would
    // make the test fail on its own documentation.
    const statements = refsMigration.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    const grantsToAnon = statements.match(/\bgrant\b[^;]*\banon\b[^;]*;/gi) || [];
    expect(grantsToAnon).toEqual([]);
  });

  it("keeps the activity log append-only: only refs may move, and only under the flag", () => {
    expect(refsMigration).toContain("app.ai_dev_activity_refs_fill");
    // every other column must be compared, or the flag would be a hole rather than a narrow exception
    for (const col of ["kind", "outcome", "summary", "source", "event_key", "occurred_at", "occurred_on", "verified",
                       "thread_id", "link_id", "assessment_id", "followup_id", "ticket_id", "recorded_by"]) {
      expect(refsMigration).toMatch(new RegExp(`NEW\\.${col} (=|is not distinct from) OLD\\.${col}`));
    }
    expect(refsMigration).toContain("the activity log is append-only");
  });

  it("the backfill cannot add or lose entries", () => {
    expect(refsMigration).toMatch(/the refs backfill changed the number of activity entries/);
  });

  it("never invents a link: a comment URL needs an unambiguous issue", () => {
    expect(refsMigration).toContain("= 1");
    expect(refsMigration).toMatch(/comment_url/);
    // an administrator-recorded fact keeps its own evidence and gains no pipeline links
    expect(refsMigration).toMatch(/if p_source = 'manual_admin' then return '\{\}'::jsonb; end if;/);
  });

  it("renders a comment link only for a repo URL", () => {
    expect(activityLinks({ refs: { comment_url: "https://github.com/acts2man/facility-flow-desk/issues/1#issuecomment-5" } })
      .some((l) => l.label === "Comment")).toBe(true);
    expect(activityLinks({ refs: { comment_url: "https://evil.example.com/x" } })
      .some((l) => l.label === "Comment")).toBe(false);
  });
});
