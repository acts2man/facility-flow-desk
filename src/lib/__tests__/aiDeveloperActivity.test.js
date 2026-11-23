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
    // The kind list is whatever the LAST migration to touch the CHECK leaves it as - the original CREATE TABLE, plus any
    // later ALTER that widens it. Reading only the first one would make a new kind look invented.
    const created = /kind\s+text not null check \(kind in \(([\s\S]*?)\)\)/.exec(MIGRATION);
    expect(created).not.toBeNull();
    const asCreated = [...created[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    let kinds = asCreated;
    const dir = path.join(ROOT, "supabase/migrations");
    for (const f of fs.readdirSync(dir).sort()) {
      const alter = /add constraint ai_developer_activity_kind_check check \(kind in \(([\s\S]*?)\)\)/
        .exec(fs.readFileSync(path.join(dir, f), "utf8"));
      if (alter) kinds = [...alter[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    }
    expect(kinds.length).toBeGreaterThan(15);
    // a later ALTER may only widen the list: a kind the feed already labels must not silently disappear
    for (const k of asCreated) expect(kinds, `${k} was dropped from the kind CHECK`).toContain(k);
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

// ---------------------------------------------------------------------------------------------------------------------
// Progress on an OPEN follow-up (migration 20261122232135). The gap this closes bit twice in two days: the #1081
// workflow fix and the TKT-01067 conversion fix were both completed with the follow-up unable to record a word of it,
// because the only writable statuses were resolve / cancel / block and `blocked` misrepresents work in flight.
describe("follow-up progress recording", () => {
  const PROGRESS = fs.readFileSync(
    path.join(ROOT, "supabase/migrations/20261122232135_ai_developer_followup_progress.sql"), "utf8");
  const STMTS = PROGRESS.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

  it("records progress into the ONE authoritative log, not a parallel one", () => {
    expect(STMTS).toContain("ai_dev_activity_record(");
    expect(STMTS).toMatch(/'followup_progress'/);
    // a deterministic key is what makes a replay collapse instead of duplicating
    expect(STMTS).toMatch(/'followup_progress:' \|\| v_id/);
    // and no second log table is introduced for activity
    expect(STMTS).not.toMatch(/create table[^;]*ai_developer_activity_/i);
  });

  it("extends the activity kind CHECK so the new kind is storable", () => {
    expect(STMTS).toMatch(/add constraint ai_developer_activity_kind_check/);
    expect(STMTS).toMatch(/'followup_progress'/);
  });

  it("the client label map knows the new kind (the parity the feed depends on)", () => {
    expect(ACTIVITY_KIND_LABEL.followup_progress).toBe("Follow-up progress");
    expect(kindLabel("followup_progress")).toBe("Follow-up progress");
  });

  it("separates work COMPLETED from work VERIFIED IN PRODUCTION", () => {
    expect(STMTS).toMatch(/work_state[^;]*'n_a', 'completed', 'verified_in_production'/);
    expect(STMTS).toMatch(/verified work must carry evidence in refs/);
  });

  it("keeps the history append-only", () => {
    expect(STMTS).toMatch(/the follow-up progress history is append-only/);
    expect(STMTS).toMatch(/before update or delete on public\.ai_developer_followup_progress/);
  });

  it("turns acceptance criteria into rows with their own state and evidence", () => {
    expect(STMTS).toMatch(/create table if not exists public\.ai_developer_followup_criterion/);
    expect(STMTS).toMatch(/'open', 'met_unverified', 'verified_in_production'/);
    expect(STMTS).toMatch(/evidence_url[^;]*~ '\^https:\/\/'/);
  });

  it("REFUSES resolution until every criterion is verified in production", () => {
    const resolve = STMTS.slice(STMTS.indexOf("function public.ai_developer_followup_resolve"));
    expect(resolve).toMatch(/acceptance criteria are not verified in production yet/);
    expect(resolve).toMatch(/state <> 'verified_in_production'/);
    // the old note-only rule is kept as well, not replaced by it
    expect(resolve).toMatch(/say what you verified/);
  });

  it("records blockers and dependencies on the follow-up, so the next cycle sees them", () => {
    expect(STMTS).toMatch(/blocked_reason = left\(btrim\(p_summary\), 500\)/);
    expect(STMTS).toMatch(/dependencies \|\| left\(btrim\(p_summary\), 300\)/);
  });

  it("carries unfinished work forward with its unmet criteria and last progress", () => {
    const openWork = STMTS.slice(STMTS.indexOf("function public.ai_developer_followup_open_work"));
    expect(openWork).toMatch(/criteria_remaining/);
    expect(openWork).toMatch(/last_progress/);
    expect(openWork).toMatch(/status in \('open', 'dispatched', 'in_progress', 'blocked'\)/);
  });

  it("lets a follow-up exist without a support ticket, so the agent can track its own work", () => {
    expect(STMTS).toMatch(/alter column thread_id drop not null/);
    expect(STMTS).toMatch(/where thread_id is null and status in/);
    // the writer must stop rejecting a null thread, or nullable alone changes nothing
    expect(STMTS).toMatch(/if p_thread is not null then/);
  });

  it("writes the follow-up only through the guard's transaction-local flag", () => {
    expect(STMTS).toMatch(/set_config\('app\.ai_dev_followup_rpc', 'on', true\)/);
    expect(STMTS).toMatch(/set_config\('app\.ai_dev_followup_rpc', 'off', true\)/);
  });

  it("is administrator-only and grants nothing to anon", () => {
    expect(STMTS).toMatch(/ai_developer_is_admin\(\)/);
    expect(STMTS).toMatch(/revoke all on function %s from anon/);
    const grantsToAnon = STMTS.match(/\bgrant\b[^;]*\banon\b[^;]*;/gi) || [];
    expect(grantsToAnon).toEqual([]);
  });

  it("touches no resident, lead, billing or payroll object", () => {
    for (const t of ["resident", "lead", "accounting_invoice", "contractor_payment", "check_register", "timecard", "staff"]) {
      expect(STMTS).not.toMatch(new RegExp(`(insert into|update)\\s+public\\.${t}\\b`, "i"));
    }
  });
});

describe("the progress client", () => {
  const API = fs.readFileSync(path.join(ROOT, "src/lib/aiDeveloperActivityApi.js"), "utf8");
  it("names only the RPCs and touches no table", () => {
    for (const fn of ["ai_developer_followup_progress_record", "ai_developer_followup_criterion_set",
                      "ai_developer_followup_progress_list", "ai_developer_followup_open_work"]) {
      expect(API).toContain(fn);
    }
    expect(API).not.toMatch(/\.from\(/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Carrying an open follow-up through the autonomous cycle (migration 20261123002900). Four things were missing, and each
// one was a reason a cycle could not finish work it had started.
describe("an open follow-up in the autonomous cycle", () => {
  const CYCLE = fs.readFileSync(
    path.join(ROOT, "supabase/migrations/20261123002900_ai_developer_followup_autonomous_cycle.sql"), "utf8");
  const STMTS = CYCLE.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

  it("reuses the existing dispatch path instead of adding a second one", () => {
    // The three functions the deployed ai-dev-assess edge function calls, replaced in place.
    expect(STMTS).toMatch(/create or replace function public\.ai_dev_implement_prepare/);
    expect(STMTS).toMatch(/create or replace function public\.ai_dev_followup_next/);
    // and no new dispatcher, queue or agent of its own
    expect(STMTS).not.toMatch(/create table[^;]*(queue|dispatch_job|agent_run)/i);
    expect(STMTS).not.toMatch(/cron\.schedule/);
  });

  it("gives a ticket-less follow-up an ordinary engineering thread, so a cycle can find it", () => {
    expect(STMTS).toMatch(/create or replace function public\.ai_dev_followup_ensure_thread/);
    expect(STMTS).toMatch(/insert into public\.ai_developer_thread[\s\S]{0,200}'direct'/);
    // owned by a real administrator, because /ai-developer is scoped by created_by
    expect(STMTS).toMatch(/ai_dev_assess_owner\(\)/);
    expect(STMTS).toMatch(/if v_owner is null then return null; end if;/);
  });

  it("sends the history with the assignment, so a second run continues instead of restarting", () => {
    expect(STMTS).toMatch(/create or replace function public\.ai_dev_followup_resume_context/);
    expect(STMTS).toMatch(/ALREADY DONE in an earlier run/);
    expect(STMTS).toMatch(/What stopped the last run/);
    expect(STMTS).toMatch(/continue from where it stopped/);
    // only the criteria that are NOT yet verified are sent back
    expect(STMTS).toMatch(/remaining_criteria/);
    expect(STMTS).toMatch(/state <> 'verified_in_production'/);
  });

  it("derives the progress from the run's own records, with one key per fact", () => {
    for (const t of ["ai_developer_github_link", "ai_developer_release_event", "ai_developer_message"]) {
      expect(STMTS).toMatch(new RegExp(`after (insert or update|insert) on public\\.${t}`));
    }
    expect(STMTS).toMatch(/add column if not exists event_key text/);
    expect(STMTS).toMatch(/ai_developer_followup_progress_event_key_uniq/);
    expect(STMTS).toMatch(/when unique_violation then/);
  });

  it("records a merge as COMPLETED and only the gate's deployed phase as VERIFIED", () => {
    const link = STMTS.slice(STMTS.indexOf("ai_dev_followup_progress_from_link"));
    expect(link).toMatch(/'deployment',[\s\S]{0,400}'completed'/);
    expect(link).toMatch(/Merged is not verified/);
    const rel = STMTS.slice(STMTS.indexOf("ai_dev_followup_progress_from_release"));
    expect(rel).toMatch(/NEW\.phase = 'deployed'[\s\S]{0,600}'verified_in_production'/);
  });

  it("escalates protected work instead of retrying it", () => {
    expect(STMTS).toMatch(/NEW\.protected_review_required and \(TG_OP = 'INSERT' or not OLD\.protected_review_required\)/);
    expect(STMTS).toMatch(/set protected_area = true/);
    // protected AND dispatched is refused by the existing guard, so the escalation must also unblock that state
    expect(STMTS).toMatch(/status = case when status in \('open', 'dispatched', 'in_progress'\) then 'blocked'/);
    expect(STMTS).toMatch(/not f\.protected_area/);
  });

  it("lets a FAILED run be picked up again, which stranded the work before", () => {
    const next = STMTS.slice(STMTS.indexOf("function public.ai_dev_followup_next"));
    expect(next).toMatch(/l\.status not in \('failed', 'superseded'\)/);
    expect(next).not.toMatch(/dispatch_link_id is null/);
    expect(next).toMatch(/f\.status = 'open'/);     // a blocked follow-up still waits for a person
  });

  it("changes no switch, so nothing starts dispatching because this merged", () => {
    for (const s of ["implement_enabled", "followup_dispatch_enabled", "implement_release_auto", "report_to_reporter",
                     "assess_enabled"]) {
      expect(STMTS).not.toMatch(new RegExp(`set\\s+${s}\\s*=`, "i"));
    }
    expect(STMTS).not.toMatch(/alter job|cron\.alter_job/i);
  });

  it("keeps every write on the follow-up behind the guard flag, and nothing callable by a browser", () => {
    expect(STMTS).toMatch(/set_config\('app\.ai_dev_followup_rpc', 'on', true\)/);
    for (const fn of ["ai_dev_followup_progress_write", "ai_dev_followup_ensure_thread", "ai_dev_followup_resume_context",
                      "ai_dev_followup_of_link"]) {
      expect(STMTS).toMatch(new RegExp(`revoke all on function public\\.${fn}[^;]*from public, anon, authenticated`));
    }
    const grantsToAnon = STMTS.match(/\bgrant\b[^;]*\banon\b[^;]*;/gi) || [];
    expect(grantsToAnon).toEqual([]);
  });

  it("touches no resident, lead, billing or payroll object", () => {
    for (const t of ["resident", "lead", "accounting_invoice", "contractor_payment", "check_register", "timecard", "staff"]) {
      expect(STMTS).not.toMatch(new RegExp(`(insert into|update)\\s+public\\.${t}\\b`, "i"));
    }
  });

  it("is reachable from the client through the RPC only", () => {
    const api = fs.readFileSync(path.join(ROOT, "src/lib/aiDeveloperActivityApi.js"), "utf8");
    expect(api).toContain("ai_developer_followup_adopt");
    expect(api).not.toMatch(/\.from\(/);
  });
});
