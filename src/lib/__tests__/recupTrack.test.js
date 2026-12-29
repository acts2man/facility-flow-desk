import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  isRecupLead, canUseRecupTrack, HOME_KINDS, AUTH_KINDS, AUTH_STATUSES, DISCHARGE_KINDS, HOME_DOC_KINDS,
  EVENT_LABELS, RECORD_KINDS, DUE_KINDS, CAP_LIMIT_DAYS, MAX_AUTH_DAYS, RECUP_HOME_BUCKET, HOME_PATH_KINDS,
  HOME_PATH_RE, dueTone, capTone, authFormError, homeDocPath,
} from "@/lib/recupTrack";
import { MC_LT_TRACK_ROLES } from "@/lib/mcLongTermTrack";
import { PAYER_CANONICAL } from "@/lib/payerCanonical";

const SQL = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261229153500_anthem_recup_track.sql"), "utf8");
const inList = (re) => {
  const m = re.exec(SQL);
  if (!m) throw new Error(`not found: ${re}`);
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
};
const keys = (o) => Object.keys(o).sort();

describe("Recuperative Care track mirrors its migration", () => {
  it("payer canonical", () => {
    expect(PAYER_CANONICAL.ANTHEM_RECUP).toBe("anthem_recuperative");
    expect(SQL).toMatch(/canonical = 'anthem_recuperative'/);
  });
  it("the payer is added with automation off and a manual schedule (no billing in phases 1-3)", () => {
    const ins = /insert into public\.payer_alias[\s\S]*?where not exists/.exec(SQL)[0];
    expect(ins).toMatch(/'manual', 'reverse', 'daily_rate_by_days', true, false/);
  });
  it("CHECK lists", () => {
    expect(inList(/recup_track_home_kind_check check \(home_kind is null or home_kind in \(([^)]*)\)/)).toEqual(keys(HOME_KINDS));
    expect(inList(/recup_auth_kind_check check \(kind in \(([^)]*)\)/)).toEqual(keys(AUTH_KINDS));
    expect(inList(/recup_auth_status_check check \(status in \(([^)]*)\)/)).toEqual(keys(AUTH_STATUSES));
    expect(inList(/recup_home_document_kind_check check \(kind in \(([^)]*)\)/)).toEqual(keys(HOME_DOC_KINDS));
    expect(inList(/recup_track_event_type_check check \(event_type in \(([\s\S]*?)\)\)/)).toEqual(keys(EVENT_LABELS));
    expect(inList(/p_kind not in \(([^)]*)\)/)).toEqual([...RECORD_KINDS].sort());
  });
  it("discharge kinds", () => {
    expect(inList(/discharge_date is not null and discharge_kind in \(([^)]*)\)/)).toEqual(keys(DISCHARGE_KINDS));
  });
  it("due kinds are the ones recup_due_items produces", () => {
    const block = /create or replace function public.recup_due_items[\s\S]*?\$\$;/.exec(SQL)[0];
    for (const k of keys(DUE_KINDS)) expect(block).toContain(`'${k}'`);
  });
  it("limits, bucket and path rule", () => {
    expect(SQL).toMatch(new RegExp(`'cap_limit', ${CAP_LIMIT_DAYS}`));
    expect(SQL).toMatch(new RegExp(`end_date - start_date \\+ 1 <= ${MAX_AUTH_DAYS}`));
    expect(SQL).toContain(`'${RECUP_HOME_BUCKET}'`);
    expect(SQL).toContain(`/(${HOME_PATH_KINDS.join("|")})/`);
  });
  it("access is the MasterCare Long-Term seat list, by delegation", () => {
    expect(SQL).toMatch(/can_use_recup_track\(\)[\s\S]*?select public\.can_use_mc_lt_track\(\)/);
    for (const r of MC_LT_TRACK_ROLES) expect(canUseRecupTrack(r)).toBe(true);
    for (const r of ["caregiver", "home_overseer", "accounting_manager", "compliance_manager", "home_director", null])
      expect(canUseRecupTrack(r)).toBe(false);
  });
  it("tables are closed to clients", () => {
    for (const t of ["recup_home", "recup_home_document", "recup_home_inspection", "recup_home_corrective_action",
      "recup_track", "recup_authorization", "recup_track_event"]) {
      expect(SQL).toContain(`alter table public.${t} enable row level security`);
      expect(SQL).toMatch(new RegExp(`revoke all on table public\\.${t} from public, anon, authenticated`));
    }
  });
});

describe("rules", () => {
  const aliases = [{ id: "a", canonical: "anthem_recuperative" }, { id: "b", canonical: "mastercare_recuperative" }];
  it("gate by canonical, never MasterCare Recuperative", () => {
    expect(isRecupLead({ payer_alias_id: "a" }, aliases)).toBe(true);
    expect(isRecupLead({ payer_alias_id: "b" }, aliases)).toBe(false);
    expect(isRecupLead({}, aliases)).toBe(false);
  });
  it("due tone", () => {
    expect(dueTone("2026-12-28", "2026-12-29")).toBe("overdue");
    expect(dueTone("2026-12-29", "2026-12-29")).toBe("today");
    expect(dueTone("2027-01-01", "2026-12-29")).toBe("soon");
    expect(dueTone("2027-01-10", "2026-12-29")).toBe("later");
  });
  it("authorization span", () => {
    expect(authFormError({ start_date: "2027-01-01", end_date: "2027-04-01" })).toBeNull(); // 91 days
    expect(authFormError({ start_date: "2027-01-01", end_date: "2027-04-02" })).toMatch(/at most 91/);
    expect(authFormError({ start_date: "2027-01-02", end_date: "2027-01-01" })).toMatch(/before/);
  });
  it("cap tone", () => {
    expect(capTone(100)).toBe("ok");
    expect(capTone(160)).toBe("near");
    expect(capTone(183)).toBe("over");
  });
  it("upload path passes the database rule", () => {
    const id = "11111111-2222-3333-4444-555555555555";
    expect(HOME_PATH_RE.test(homeDocPath(id, "mou", id, "pdf"))).toBe(true);
    expect(HOME_PATH_RE.test(`x/mou/${id}.pdf`)).toBe(false);
  });
});
