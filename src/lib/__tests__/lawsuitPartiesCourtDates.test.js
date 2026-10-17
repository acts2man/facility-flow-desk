import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  PARTY_SIDES, DEFAULT_STATUSES, COURT_DATE_STATUSES, DEFAULT_ALERT_STATUSES, HEARING_WINDOW_DAYS,
  isHearingDue, attorneyLabel, isDefaultAlert, sortCourtDates, formatCourtTime, safeHttpUrl, filterCases,
  NO_ATTORNEY_LABEL,
} from "@/lib/legalCases";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261012012549_lawsuit_parties_court_dates.sql";
const LICENSING_MIGRATION = "supabase/migrations/20261009042645_licensing.sql";

describe("hearing due (mirrors the lawsuit block of review_due_items)", () => {
  const today = "2026-10-11";
  it("is due within 14 days, today, or past; not after 14 days", () => {
    expect(HEARING_WINDOW_DAYS).toBe(14);
    expect(isHearingDue("2026-10-21", today)).toBe(true);  // +10
    expect(isHearingDue("2026-10-25", today)).toBe(true);  // +14
    expect(isHearingDue("2026-10-26", today)).toBe(false); // +15
    expect(isHearingDue("2026-11-10", today)).toBe(false); // +30
    expect(isHearingDue("2026-10-11", today)).toBe(true);
    expect(isHearingDue("2026-10-08", today)).toBe(true);  // past, still scheduled
    expect(isHearingDue(null, today)).toBe(false);
  });
  it("crosses a year boundary", () => {
    expect(isHearingDue("2027-01-05", "2026-12-25")).toBe(true);
  });
  it("the Due filter includes hearing-due cases, not resolved ones", () => {
    const rows = [
      { id: "a", stage: "served", next_review_date: "2026-10-12", earliest_scheduled_court_date: "2026-10-21" },
      { id: "b", stage: "served", next_review_date: "2026-10-12", earliest_scheduled_court_date: "2026-11-10" },
      { id: "c", stage: "served", next_review_date: "2026-10-12", earliest_scheduled_court_date: null },
      { id: "d", stage: "served", next_review_date: "2026-10-11", earliest_scheduled_court_date: null },
      { id: "e", stage: "resolved", next_review_date: null, earliest_scheduled_court_date: "2026-10-12" },
    ];
    expect(filterCases(rows, { dueOnly: true, today: "2026-10-11" }).map((r) => r.id)).toEqual(["a", "d"]);
  });
});

describe("parties", () => {
  it("a party with no attorney says so plainly", () => {
    expect(attorneyLabel({})).toBe(NO_ATTORNEY_LABEL);
    expect(attorneyLabel({ attorney_name: "  ", attorney_firm: null })).toBe("No attorney listed");
    expect(attorneyLabel({ attorney_name: "A. Lawyer" })).toBe("A. Lawyer");
    expect(attorneyLabel({ attorney_name: "A. Lawyer", attorney_firm: "Firm LLP" })).toBe("A. Lawyer, Firm LLP");
  });
  it("only default_entered and default_judgment_requested raise the badge", () => {
    expect(DEFAULT_ALERT_STATUSES).toEqual(["default_entered", "default_judgment_requested"]);
    for (const s of DEFAULT_STATUSES.map((o) => o.value)) {
      expect(isDefaultAlert({ default_status: s })).toBe(DEFAULT_ALERT_STATUSES.includes(s));
    }
  });
});

describe("court dates", () => {
  it("sort by date, then time (no time last)", () => {
    const rows = [
      { id: 3, event_date: "2026-11-04", event_time: null },
      { id: 2, event_date: "2026-11-04", event_time: "13:30:00" },
      { id: 1, event_date: "2026-10-21", event_time: "08:30:00" },
    ];
    expect(sortCourtDates(rows).map((r) => r.id)).toEqual([1, 2, 3]);
    expect(rows[0].id).toBe(3); // not mutated
  });
  it("formats times", () => {
    expect(formatCourtTime("08:30:00")).toBe("8:30 AM");
    expect(formatCourtTime("13:05")).toBe("1:05 PM");
    expect(formatCourtTime("00:15:00")).toBe("12:15 AM");
    expect(formatCourtTime(null)).toBe("");
  });
  it("only http(s) court links render as links", () => {
    expect(safeHttpUrl("https://www.saccourt.ca.gov/case")).toBe("https://www.saccourt.ca.gov/case");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,x")).toBeNull();
    expect(safeHttpUrl("www.example.com")).toBeNull();
    expect(safeHttpUrl("")).toBeNull();
  });
});

describe("migration", () => {
  const sql = read(MIGRATION);
  const code = sql.replace(/^\s*--.*$/gm, "");
  const checkList = (column) => {
    const m = new RegExp(`${column}\\s+text not null[^\\n]*check \\(${column} in\\s*\\(([^)]*)\\)`).exec(code);
    return m ? [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]) : null;
  };
  const rdi = (s) => /create or replace function public\.review_due_items\(\)[\s\S]*?\n\$\$;/.exec(s)[0];
  const block = (s, label) => new RegExp(`-- Source: ${label}[\\s\\S]*?end if;`).exec(rdi(s))?.[0];

  it("option lists match the CHECK constraints", () => {
    expect(checkList("side")).toEqual(PARTY_SIDES.map((o) => o.value));
    expect(checkList("default_status")).toEqual(DEFAULT_STATUSES.map((o) => o.value));
    expect(checkList("status")).toEqual(COURT_DATE_STATUSES.map((o) => o.value));
  });
  it("every policy on the new tables keys on is_legal_exec() and nothing else", () => {
    const policies = code.match(/create policy[\s\S]*?;/g) || [];
    expect(policies.length).toBe(2);
    for (const p of policies) {
      expect(p).toMatch(/on public\.legal_(party|court_date)\b/);
      expect(p.match(/public\.\w+\(\)/g)).toEqual(["public.is_legal_exec()", "public.is_legal_exec()"]);
    }
  });
  it("no anon grant, no delete grant, RLS on both tables", () => {
    expect(code).not.toMatch(/grant[^;]*\bto\s+anon\b/i);
    expect(code).not.toMatch(/grant[^;]*\bdelete\b/i);
    expect(code).toMatch(/alter table public\.legal_party\s+enable row level security/);
    expect(code).toMatch(/alter table public\.legal_court_date\s+enable row level security/);
    expect(code).toMatch(/revoke all on public\.legal_party, public\.legal_court_date from public, anon, authenticated/);
  });
  it("every write RPC checks is_legal_exec() (directly or via legal_child_open_case)", () => {
    const fns = [...code.matchAll(/create or replace function public\.(legal_(?:party|court_date)_\w+)\([\s\S]*?\$\$([\s\S]*?)\$\$/g)];
    expect(fns.map((m) => m[1]).sort()).toEqual([
      "legal_court_date_add", "legal_court_date_remove", "legal_court_date_update",
      "legal_party_add", "legal_party_remove", "legal_party_update",
    ]);
    for (const [, name, body] of fns) {
      expect(/if not public\.is_legal_exec\(\) then|perform public\.legal_child_open_case\(/.test(body), name).toBe(true);
      expect(body, name).toMatch(/set_config\('app\.legal_case_rpc', 'on', true\)/);
      expect(body, name).toMatch(/set_config\('app\.legal_case_rpc', 'off', true\)/);
    }
    expect(/function public\.legal_child_open_case[\s\S]*?if not public\.is_legal_exec\(\) then/.test(code)).toBe(true);
  });
  it("does not redefine any access predicate or widen access", () => {
    expect(code).not.toMatch(/create or replace function public\.(is_legal_exec|is_exec_projects_access|is_licensing_access|is_licensing_admin|is_legal_task)\b/);
    expect(code).not.toMatch(/home_director|compliance_manager|office_manager/);
  });
  it("review_due_items keeps the permit and licensing blocks word for word", () => {
    const prev = read(LICENSING_MIGRATION);
    for (const label of ["permits & projects", "licensing"]) {
      expect(block(sql, label), label).toBeTruthy();
      expect(block(sql, label), label).toBe(block(prev, label));
    }
    const lawsuit = block(sql, "lawsuits");
    expect(lawsuit).toMatch(/if public\.is_legal_exec\(\) then/);
    expect(lawsuit).toMatch(/earliest_scheduled_court_date <= v_today \+ 14/);
    expect(lawsuit).toMatch(/'Review \+ hearing '/);
  });
  it("calendar dates are Pacific, never UTC", () => {
    expect(code).not.toMatch(/\bcurrent_date\b|now\(\)::date|current_timestamp::date/i);
    expect(code).toMatch(/\(now\(\) at time zone 'America\/Los_Angeles'\)::date/);
  });
  it("the new tables store user ids, never names or emails", () => {
    const defs = code.match(/create table public\.legal_[a-z_]+ \([\s\S]*?\n\);/g) || [];
    expect(defs.length).toBe(2);
    for (const d of defs) expect(/\b(first_name|last_name|display_name|email)\b/.test(d)).toBe(false);
  });
});
