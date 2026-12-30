import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { build837, validate837, REQUIRED_SETTINGS, amount, clean, chunkLines, missingSettings } from "../recupClaims.js";
import { canUseRecupClaims, RECUP_CLAIMS_PATH, isRecupClaimsPath, CHECK_DEPOSIT_ROLES } from "../permissions.js";

const MIG = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261231181500_recup_claim_batches.sql"), "utf8");

// Made-up people only. No real member, NPI or tax ID appears in this repository.
const SETTINGS = {
  usage: "T", submitter_name: "TEST SUBMITTER", submitter_id: "TESTSUB01", receiver_name: "AVAILITY",
  receiver_id: "TESTRCV01", payer_name: "TEST PAYER", payer_id: "00000", billing_name: "TEST PROVIDER LLC",
  billing_npi: "1234567893", billing_tin: "000000000", billing_address1: "1 TEST ST", billing_city: "SACRAMENTO",
  billing_state: "CA", billing_zip: "958140000", contact_name: "TEST CONTACT", contact_phone: "9165550100",
  place_of_service: "99", procedure_code: "T2033", procedure_modifier: "U6", daily_rate: "213.37",
  billing_taxonomy: "385H00000X", claim_filing_code: "MC",
};
const days = (start, n) => Array.from({ length: n }, (_, i) => {
  const d = new Date(`${start}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + i);
  return { date: d.toISOString().slice(0, 10), amount: 213.37, units: 1 };
});
const DATA = {
  batch: { batch_no: 7, usage: "T", interchange_control: 42 },
  settings: SETTINGS,
  claims: [
    { track_id: "11111111-aaaa-4aaa-8aaa-111111111111", first_name: "Pat", last_name: "Sample", date_of_birth: "1958-03-04",
      gender: "female", member_id: "90000001A", diagnosis_codes: ["Z5901", "I10"], auth_number: "AUTH-1", lines: days("2027-01-01", 3) },
    { track_id: "11111111-aaaa-4aaa-8aaa-111111111111", first_name: "Pat", last_name: "Sample", date_of_birth: "1958-03-04",
      gender: "female", member_id: "90000001A", diagnosis_codes: ["Z5901"], auth_number: "AUTH-2", lines: days("2027-01-04", 2) },
    { track_id: "22222222-bbbb-4bbb-8bbb-222222222222", first_name: "José", last_name: "O*Test~", date_of_birth: "1960-12-01",
      gender: null, member_id: "90000002B", diagnosis_codes: ["R69"], auth_number: "AUTH-3", lines: days("2027-01-01", 63) },
  ],
};

describe("837P builder", () => {
  const out = build837(DATA, new Date("2027-01-05T18:30:00Z"));
  it("passes the structural check", () => {
    expect(validate837(out.text)).toEqual([]);
  });
  it("keeps the ISA at 106 characters and the control numbers matched", () => {
    expect(out.text.indexOf("~")).toBe(105);
    expect(out.text).toContain("*000000042*0*T*:~");
    expect(out.text).toMatch(/IEA\*1\*000000042~/);
    expect(out.text).toMatch(/GE\*1\*42~/);
  });
  it("one line per day, 50 lines per claim at most, totals add up", () => {
    expect(out.lineCount).toBe(68);
    expect(out.claimCount).toBe(4); // 3 + 2 lines, then 63 lines split 50 + 13
    expect(out.total).toBe(Math.round(68 * 213.37 * 100) / 100);
    expect(out.text).toContain("SV1*HC:T2033:U6*213.37*UN*1***1~");
    expect(out.text).toContain("DTP*472*D8*20270101~");
    expect(out.text).toContain("REF*G1*AUTH-2~");
  });
  it("one subscriber loop per member, under the billing provider", () => {
    expect((out.text.match(/HL\*\d+\*1\*22\*0~/g) || []).length).toBe(2);
    expect(out.text).toContain("HL*1**20*1~");
  });
  it("strips delimiters and accents from names", () => {
    expect(out.text).toContain("NM1*IL*1*O TEST*JOSE****MI*90000002B~");
    expect(out.text).toContain("DMG*D8*19601201*U~");
  });
  it("is always a test file while a setting is missing, even if the batch says P", () => {
    const o = build837({ ...DATA, batch: { ...DATA.batch, usage: "P" }, settings: { ...SETTINGS, payer_id: "" } });
    expect(o.usage).toBe("T");
    expect(build837({ ...DATA, batch: { ...DATA.batch, usage: "P" } }).usage).toBe("P");
  });
  it("catches a wrong claim total and a missing diagnosis", () => {
    const bad = out.text.replace(/CLM\*([^*]+)\*640\.11/, "CLM*$1*640.12");
    expect(validate837(bad).join(" ")).toMatch(/does not equal/);
    const nodx = build837({ ...DATA, claims: [{ ...DATA.claims[0], diagnosis_codes: [] }] });
    expect(validate837(nodx.text).join(" ")).toMatch(/no diagnosis/);
  });
  it("helpers", () => {
    expect(amount(1000)).toBe("1000");
    expect(amount(426.7)).toBe("426.7");
    expect(clean("a*b~c:d^e")).toBe("A B C D E");
    expect(chunkLines(days("2027-01-01", 101)).map((c) => c.length)).toEqual([50, 50, 1]);
    expect(missingSettings({})).toEqual(REQUIRED_SETTINGS);
  });
});

describe("matches the migration", () => {
  it("required settings list matches recup_claim_required_keys()", () => {
    const m = MIG.match(/recup_claim_required_keys\(\)[\s\S]*?array\[([\s\S]*?)\]/);
    const sql = m[1].match(/'([a-z_0-9]+)'/g).map((x) => x.replace(/'/g, ""));
    expect(sql).toEqual(REQUIRED_SETTINGS);
  });
  it("ships switched off and as test", () => {
    expect(MIG).toMatch(/\('enabled', 'false'\), \('usage', 'T'\)/);
    expect(MIG).toMatch(/on conflict \(key\) do nothing/);
  });
  it("seat is the Check Deposits seats", () => {
    expect(MIG).toMatch(/can_use_recup_claims\(\)[\s\S]*?select public\.can_use_check_deposits\(\)/);
    for (const r of CHECK_DEPOSIT_ROLES) expect(canUseRecupClaims(r)).toBe(true);
    for (const r of ["placement_agent", "caregiver", "home_director", "resident_services_coordinator", "home_overseer"]) {
      expect(canUseRecupClaims(r)).toBe(false);
    }
    expect(canUseRecupClaims("caregiver", ["accounting_manager"])).toBe(true);
    expect(isRecupClaimsPath(`${RECUP_CLAIMS_PATH}/`)).toBe(true);
  });
  it("no billing table is written", () => {
    expect(MIG).not.toMatch(/(insert into|update|delete from)\s+public\.(accounting_invoice|accounting_payment|billing_profile|payer_alias|invoice_line_item)/i);
  });
  it("same member and day only once, reviewer is another person", () => {
    expect(MIG).toMatch(/unique index if not exists uq_recup_claim_line_day_once[\s\S]*?\(track_id, service_date\) where status = 'active'/);
    expect(MIG).toMatch(/reviewed_by_login <> created_by_login/);
  });
  it("no client grant on any claim table", () => {
    for (const t of ["recup_claim_setting", "recup_claim_member", "recup_claim_batch", "recup_claim_line", "recup_claim_access_log"]) {
      expect(MIG).toContain(`alter table public.${t} enable row level security;`);
      expect(MIG).toContain(`revoke all on table public.${t} from public, anon, authenticated;`);
    }
  });
});
