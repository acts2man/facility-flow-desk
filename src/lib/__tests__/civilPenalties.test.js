import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { CIVIL_PENALTY_ROLES, canPayCivilPenalties, isCivilPenaltiesPath, canAccess } from "@/lib/permissions";
import {
  CITATION_TYPES, isCitationType, citationTypeLabel, findRepeatCitation, repeatWindowMonths, emptyCitation, citationPayload, penaltyPayload, citationTaskDue,
} from "@/lib/facilityVisits";

const root = path.resolve(__dirname, "../../..");
const mig = fs.readFileSync(path.join(root, "supabase/migrations/20261230161500_visit_type_penalty.sql"), "utf8");
const trig = fs.readFileSync(path.join(root, "supabase/migrations/20261230161600_civil_penalty_task_trigger.sql"), "utf8");
const tab = fs.readFileSync(path.join(root, "src/components/carehome/FacilityVisitsTab.jsx"), "utf8");

describe("Civil Penalties access", () => {
  it("JS roles match can_pay_civil_penalties() in the migration (both arrays)", () => {
    const body = mig.slice(mig.indexOf("function public.can_pay_civil_penalties()"));
    const arrays = [...body.slice(0, 1500).matchAll(/array\[([^\]]+)\]/g)].map(m => m[1].match(/'([a-z_]+)'/g).map(x => x.slice(1, -1)).sort());
    expect(arrays).toHaveLength(2);
    for (const a of arrays) expect(a).toEqual([...CIVIL_PENALTY_ROLES].sort());
  });
  it("primary or backup role; caregivers, overseers, Team Leads refused", () => {
    expect(canPayCivilPenalties("accounting_manager")).toBe(true);
    expect(canPayCivilPenalties("caregiver", ["accounting_manager"])).toBe(true);
    for (const r of ["home_overseer", "caregiver", "compliance_manager", "home_director", "placement_agent", "resident_services_coordinator"]) {
      expect(canPayCivilPenalties(r)).toBe(false);
    }
    expect(isCivilPenaltiesPath("/Civil-Penalties/")).toBe(true);
  });
  it("route follows the same rule", () => {
    expect(canAccess("accounting_manager", "user", "/civil-penalties")).toBe(true);
    expect(canAccess("home_overseer", "user", "/civil-penalties")).toBe(false);
  });
});

describe("citation types", () => {
  it("Type A, Type B and Technical violation, in that order", () => {
    expect(CITATION_TYPES.map(t => t.label)).toEqual(["Type A", "Type B", "Technical violation"]);
    expect(isCitationType("technical")).toBe(true);
    expect(isCitationType("other")).toBe(false);
    expect(citationTypeLabel("technical")).toBe("Technical violation");
    expect(mig).toMatch(/check \(deficiency_type in \('type_a', 'type_b', 'technical', 'other'\)\)/);
  });
  it("a technical violation's task is due the day before, like Type B", () => {
    expect(citationTaskDue("technical", "2027-02-10")).toBe("2027-02-09");
    expect(citationTaskDue("type_a", "2027-02-10")).toBe("2027-02-10");
  });
});

describe("repeat citations", () => {
  const earlier = [
    { visit_id: "v1", visit_date: "2026-09-01", violation: "TB test", id: "c1" },
    { visit_id: "v2", visit_date: "2026-05-01", violation: "TB test", id: "c2" },
    { visit_id: "v3", visit_date: "2026-10-01", violation: "Fire clearance", id: "c3" },
  ];
  it("same citation within 6 months, any section, case-insensitive; newest first", () => {
    expect(findRepeatCitation("tb TEST ", "2027-01-15", "new", earlier)?.id).toBe("c1");
  });
  it("not past 6 months, not a different citation, not the same visit", () => {
    expect(findRepeatCitation("TB test", "2027-04-15", "new", earlier)).toBeNull();
    expect(findRepeatCitation("Medications", "2027-01-15", "new", earlier)).toBeNull();
    expect(findRepeatCitation("TB test", "2026-09-01", "v1", earlier)?.id).toBe("c2");
  });
  it("matches the exact violation, not the reason or code (Home Director's rule)", () => {
    const same = [{ visit_id: "a", visit_date: "2026-12-01", regulation_title: "Personnel requirements", violation: "Missing personnel record", id: "p1" }];
    expect(findRepeatCitation("TB test missing", "2027-01-15", "new", same)).toBeNull();
    expect(findRepeatCitation("  missing   PERSONNEL record ", "2027-01-15", "new", same)?.id).toBe("p1");
    expect(findRepeatCitation("", "2027-01-15", "new", same)).toBeNull();
    expect(findRepeatCitation("Missing personnel record", "2027-01-15", "new", [{ ...same[0], violation: "" }])).toBeNull();
  });
  it("the window comes from the rule (12 months finds what 6 does not; a bad value falls back to 6)", () => {
    expect(findRepeatCitation("TB test", "2027-04-15", "new", earlier, 12)?.id).toBe("c1");
    expect(findRepeatCitation("TB test", "2027-04-15", "new", earlier, "x")).toBeNull();
    expect(repeatWindowMonths(0)).toBe(6);
    expect(repeatWindowMonths(37)).toBe(6);
    expect(repeatWindowMonths(12)).toBe(12);
  });
  it("the visit form refuses a citation with no exact violation", () => {
    const base = { ...emptyCitation(), choice: "Personnel requirements (staffing, supervision, qualifications)", deficiency_type: "type_a" };
    expect(citationPayload(base).error).toMatch(/exact violation/);
    expect(citationPayload({ ...base, violation: "  TB   test missing " }).value.violation).toBe("TB test missing");
  });
  it("month-end clamp (Aug 31 looks back to Feb 28)", () => {
    expect(findRepeatCitation("TB test", "2026-08-31", "x", [{ visit_id: "a", visit_date: "2026-02-28", violation: "TB test", id: "z" }])?.id).toBe("z");
    expect(findRepeatCitation("TB test", "2026-08-31", "x", [{ visit_id: "a", visit_date: "2026-02-27", violation: "TB test", id: "z" }])).toBeNull();
  });
});

describe("civil penalty form", () => {
  it("blank, no, yes", () => {
    expect(penaltyPayload({ imposed: "" }, "licensing")).toEqual({ value: undefined });
    expect(penaltyPayload({ imposed: "no" }, "licensing")).toEqual({ value: { imposed: false } });
    expect(penaltyPayload({ imposed: "yes", amount: "$1,250.00", due_date: "2027-02-01" }, "licensing").value)
      .toEqual({ imposed: true, amount: "1250.00", due_date: "2027-02-01", notes: "" });
  });
  it("refusals", () => {
    expect(penaltyPayload({ imposed: "yes", amount: "0", due_date: "2027-02-01" }, "licensing").error).toMatch(/amount/);
    expect(penaltyPayload({ imposed: "yes", amount: "100", due_date: "" }, "licensing").error).toMatch(/due date/);
    expect(penaltyPayload({ imposed: "yes", amount: "100", due_date: "2027-02-01" }, "ombudsman").error).toMatch(/licensing/);
  });
  it("amounts are read as typed: commas only as thousands separators, never rounded", () => {
    const amt = (a) => penaltyPayload({ imposed: "yes", amount: a, due_date: "2027-02-01" }, "licensing");
    expect(amt("12,50").error).toMatch(/amount/);
    expect(amt("1,2500").error).toMatch(/amount/);
    expect(amt("100.005").error).toMatch(/amount/);
    expect(amt("1e3").error).toMatch(/amount/);
    expect(amt("1000000").error).toMatch(/1,000,000/);
    expect(amt("12,500").value.amount).toBe("12500");
    expect(amt("$ 99.9").value.amount).toBe("99.9");
  });
});

describe("screen and database text", () => {
  it("Take photo and Add files both allow several files", () => {
    const inputs = tab.match(/<input type="file"[^>]*>/g) || [];
    const pickers = inputs.filter(i => !/scanReport/.test(i)); // a scan reads one report at a time
    expect(pickers.length).toBeGreaterThanOrEqual(2);
    for (const i of pickers) expect(i).toMatch(/multiple/);
  });
  it("the mail task is due 30 days after the visit and the pay task goes to accounting", () => {
    expect(mig).toMatch(/v_visit, v_today\) \+ 30/);
    expect(mig).toMatch(/'civil_penalty_invoice'/);
    expect(mig).toMatch(/'civil_penalty_payment'/);
    expect(trig).toMatch(/set local lock_timeout = '3s'/);
    expect(trig).toMatch(/when \(new\.task_type = 'civil_penalty_invoice'/i);
    // only the penalty's own mail task moves it on; the pay task never marks it paid
    expect(trig).toMatch(/mail_task_id = new\.id/);
    expect(trig).not.toMatch(/set status = 'paid'/);
  });
  it("civil penalty tasks are guarded and a penalty accounting is handling cannot be deleted", () => {
    const guard = fs.readFileSync(path.join(root, "supabase/migrations/20261230161650_civil_penalty_task_guard.sql"), "utf8");
    expect(guard).toMatch(/set local lock_timeout = '3s'/);
    expect(guard).toMatch(/before insert or update or delete on public\.task/);
    expect(mig).toMatch(/before delete on public\.facility_visit_civil_penalty/);
  });
  it("penalty tables are locked: RLS on, no client grant", () => {
    for (const t of ["facility_visit_civil_penalty", "facility_visit_civil_penalty_file"]) {
      expect(mig).toMatch(new RegExp(`alter table public\\.${t} enable row level security`));
      expect(mig).not.toMatch(new RegExp(`grant (select|insert|update|delete|all)[^;]*on (table )?public\\.${t} to (authenticated|anon)`));
    }
  });
});

describe("exact violation migration (20270103150700)", () => {
  const sql = fs.readFileSync(path.join(root, "supabase/migrations/20270103150700_citation_exact_violation.sql"), "utf8");
  it("stores the violation and matches repeats on it, inside the rule's window", () => {
    expect(sql).toMatch(/add column if not exists violation text/);
    expect(sql).toMatch(/violation = nullif\(btrim\(c ->> 'violation'\), ''\)/);
    expect(sql).toMatch(/d\.violation is not null and d2\.violation is not null/);
    expect(sql).toMatch(/make_interval\(months => public\.citation_repeat_window_months\(\)\)/);
    expect(sql).not.toMatch(/lower\(btrim\(d2\.regulation_title\)\) = lower\(btrim\(d\.regulation_title\)\)/);
  });
  it("seeds the window row without overwriting it, and reads only 1-36", () => {
    expect(sql).toMatch(/'citation_repeat_window_months', '6'::jsonb[\s\S]*on conflict \(key\) do nothing;/);
    expect(sql).toMatch(/between 1 and 36/);
    expect(sql).toMatch(/revoke all on function public\.citation_repeat_window_months\(\) from public, anon;/);
    expect(sql).not.toMatch(/\b(drop table|drop column|truncate)\b/i);
  });
});
