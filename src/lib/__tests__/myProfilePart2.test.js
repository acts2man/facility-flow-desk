import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { describeProfileError, makeUpSentence, dateRangeLabel, MAKE_UP_DEADLINES, UNAVAILABLE_REASONS } from "@/lib/myProfile";

const SQL = readFileSync("supabase/migrations/20261231162000_my_profile_start_days_off_unavailability_trainings.sql", "utf8");
const body = (name) => {
  const i = SQL.indexOf(`create or replace function public.${name}(`);
  expect(i, name).toBeGreaterThan(-1);
  return SQL.slice(i, SQL.indexOf("$$;", SQL.indexOf("$$", i) + 2));
};

describe("My Profile part 2 rules", () => {
  it("every error code the database returns has a plain sentence", () => {
    const generic = describeProfileError("zzz");
    for (const k of new Set([...SQL.matchAll(/'error', '([a-z_]+)'/g)].map((m) => m[1]))) {
      expect(describeProfileError(k), k).not.toBe(generic);
    }
  });

  it("the make-up rule is a setting: the screen's choices are exactly the database's", () => {
    const allowed = SQL.match(/in \('same_pay_period', 'end_of_next_pay_period'\)/g);
    expect(allowed?.length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(MAKE_UP_DEADLINES).sort()).toEqual(["end_of_next_pay_period", "same_pay_period"]);
    expect(makeUpSentence(null)).toMatch(/not been set yet/);
    expect(makeUpSentence("same_pay_period")).toMatch(/same pay period/);
    expect(SQL).toMatch(/insert into public\.my_profile_setting \(key, value\) values \('make_up_deadline', null\)/);
  });

  it("unavailability reasons match the calendar's own list", () => {
    const cal = readFileSync("supabase/migrations/20261225031500_calendar_groups_and_blocks.sql", "utf8");
    for (const r of UNAVAILABLE_REASONS) expect(cal).toContain(`'${r.value}'`);
    expect(body("my_profile_report_unavailable")).toMatch(/not in \('vacation', 'sick', 'personal', 'other'\)/);
  });

  it("dates read as calendar days, never shifted a day by time zone", () => {
    expect(dateRangeLabel("2026-01-05")).toBe("Jan 5");
    expect(dateRangeLabel("2026-01-05", "2026-01-09")).toBe("Jan 5 to Jan 9");
    expect(dateRangeLabel("2026-01-05", "2026-01-05")).toBe("Jan 5");
  });
});

describe("My Profile part 2 access", () => {
  it("new tables are closed: RLS on and every client role revoked", () => {
    for (const t of ["my_profile_start_date", "my_profile_days_off", "my_profile_setting"]) {
      expect(SQL).toContain(`alter table public.${t} enable row level security;`);
      expect(SQL).toContain(`revoke all on table public.${t} from public, anon, authenticated;`);
    }
    expect(SQL).not.toMatch(/create policy/i);
  });

  it("every definer function keeps pg_temp last and revokes PUBLIC and anon", () => {
    for (const m of SQL.matchAll(/create or replace function public\.([a-z_0-9]+)\(([^)]*)\)/g)) {
      const b = body(m[1]);
      if (/security definer/.test(b)) expect(b, m[1]).toMatch(/set search_path = public, pg_temp/);
      expect(SQL, m[1]).toMatch(new RegExp(`revoke all on function public\\.${m[1]}\\([^)]*\\) from public, anon`));
    }
  });

  it("office writes need an account administrator; the make-up rule needs an executive", () => {
    for (const f of ["my_profile_office_list", "my_profile_confirm_start_date", "my_profile_set_days_off"]) {
      expect(body(f), f).toMatch(/not public\.can_administer_user_accounts\(\)/);
    }
    expect(body("my_profile_set_make_up_deadline")).toMatch(/calendar__is_exec\(auth\.uid\(\)\)/);
    for (const f of ["my_profile_confirm_start_date", "my_profile_set_days_off"]) {
      expect(body(f), f).toMatch(/own_login/);
    }
  });

  it("the scheduler alert names the person and dates only, never the reason or note", () => {
    const b = body("my_profile_report_unavailable");
    const alert = b.slice(b.indexOf("insert into public.system_alert"), b.indexOf("perform public.my_profile__log"));
    expect(alert).not.toMatch(/p_reason|v_note|p_note/);
  });

  it("the caregiver notice carries no reason or note (its triggers copy both into a shared alert and an email)", () => {
    const b = body("my_profile_report_unavailable");
    const ins = b.slice(b.indexOf("insert into public.time_off"), b.indexOf("returning id into v_id", b.indexOf("insert into public.time_off")));
    expect(ins).toMatch(/'range', 'not_available', null, 'requested'/);
    expect(ins).not.toMatch(/p_reason|v_note|p_note/);
    expect(b).toMatch(/too_many_notices/);
  });

  it("no shift, schedule or pay row is written", () => {
    expect(SQL).not.toMatch(/(insert into|update|delete from) public\.(schedule_assignment|timecard|contractor_payment|staff)\b/);
    expect(SQL).not.toMatch(/update public\.time_off set (?!status = 'cancelled')/);
  });

  it("the person's own record only: every person-side function reads my_profile__me()", () => {
    for (const f of ["my_profile_extras", "my_profile_propose_start_date", "my_profile_report_unavailable", "my_profile_cancel_unavailable"]) {
      expect(body(f), f).toMatch(/from public\.my_profile__me\(\)/);
      expect(body(f), f).not.toMatch(/p_user_id|p_vendor_id|p_staff_id/);
    }
  });
});
