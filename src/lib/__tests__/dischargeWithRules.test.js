// One Discharge pop-up and one database door for every seat (owner decision 2026-12-31, migration 20270103181700).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  overseerCanDischarge, overseerDischargeBlocker, overseerDischargeMinDate, OVERSEER_DISCHARGE_MAX_DAYS_BACK,
  OVERSEER_DISCHARGE_REASON_VALUES,
} from "@/lib/overseerResident";
import {
  DISCHARGE_TYPE_VALUES, DISCHARGE_REASON_VALUES, dischargeBlocker, dischargeMinDate, moveOutFormsForStay,
} from "@/lib/dischargeTypes";
import { canTransferOrDischargeResident } from "@/lib/permissions";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIG = read("supabase/migrations/20270103181700_discharge_resident_with_rules.sql");

describe("overseer discharge: who sees the button", () => {
  const ok = { ok: true };
  const res = { id: "r", status: "active" };
  const asg = { status: "active", start_date: "2026-11-01" };
  it("shows for an overseer, active resident in her home, with a placement", () => {
    expect(overseerCanDischarge({ functionalRole: "home_overseer", access: ok, resident: res, activeAssignment: asg })).toBe(true);
  });
  it("hides for other roles, other homes, inactive residents, no placement", () => {
    expect(overseerCanDischarge({ functionalRole: "caregiver", access: ok, resident: res, activeAssignment: asg })).toBe(false);
    expect(overseerCanDischarge({ functionalRole: "home_overseer", access: { ok: false }, resident: res, activeAssignment: asg })).toBe(false);
    expect(overseerCanDischarge({ functionalRole: "home_overseer", access: ok, resident: { status: "discharged" }, activeAssignment: asg })).toBe(false);
    expect(overseerCanDischarge({ functionalRole: "home_overseer", access: ok, resident: res, activeAssignment: null })).toBe(false);
  });
  it("leaves the staff discharge rule untouched (the overseer still gets no staff Discharge button)", () => {
    expect(canTransferOrDischargeResident("home_overseer")).toBe(false);
  });
});

describe("the shared pop-up: one rule set, plus the overseer's 31 days", () => {
  const today = "2026-12-30";
  const good = { date: "2026-12-29", type: "hospital", reason: "Went to the hospital" };
  it("the same reason list for everyone, and it keeps every older office type", () => {
    expect(OVERSEER_DISCHARGE_REASON_VALUES).toEqual(DISCHARGE_REASON_VALUES);
    for (const t of DISCHARGE_TYPE_VALUES) expect(DISCHARGE_REASON_VALUES).toContain(t);
  });
  it("accepts a valid form for both", () => {
    expect(dischargeBlocker(good, today, "2026-11-01")).toBeNull();
    expect(overseerDischargeBlocker(good, today, "2026-11-01")).toBeNull();
  });
  it("refuses future, before placement, bad reason and a short note for everyone", () => {
    for (const isOverseer of [false, true]) {
      const b = (f, start = null) => dischargeBlocker(f, today, start, { isOverseer });
      expect(b({ ...good, date: "" })).toMatch(/date/);
      expect(b({ ...good, date: "2026-12-31" })).toMatch(/future/);
      expect(b({ ...good, date: "2026-12-10" }, "2026-12-15")).toMatch(/before/);
      expect(b({ ...good, type: "x" })).toMatch(/reason/);
      expect(b({ ...good, type: "" })).toMatch(/reason/);
      expect(b({ ...good, reason: " ab " })).toMatch(/note/);
    }
  });
  it("only the overseer is limited to 31 days back", () => {
    expect(overseerDischargeBlocker({ ...good, date: "2026-11-28" }, today, null)).toMatch(/31 days/);
    expect(overseerDischargeBlocker({ ...good, date: "2026-11-29" }, today, null)).toBeNull();
    expect(dischargeBlocker({ ...good, date: "2026-06-01" }, today, null)).toBeNull();
  });
  it("self-discharge needs the signed form; left without signing needs a 20-character note (everyone)", () => {
    for (const isOverseer of [false, true]) {
      const b = (f) => dischargeBlocker(f, today, null, { isOverseer });
      const sd = { ...good, type: "self_discharge" };
      expect(b(sd)).toMatch(/move-out form/);
      expect(b({ ...sd, formDocId: "d1" })).toBeNull();
      expect(b({ ...sd, formFile: { name: "f.pdf" } })).toBeNull();
      const lw = { ...good, type: "left_without_signing", reason: "left at night" };
      expect(b(lw)).toMatch(/20 characters/);
      expect(b({ ...lw, reason: "Left at 9 pm with family, refused to sign" })).toBeNull();
    }
  });
  it("only offers move-out forms from this stay", () => {
    const docs = [
      { id: "a", document_type: "move_out_form", file_url: "u", created_at: "2026-10-01T10:00:00Z" },
      { id: "b", document_type: "move_out_form", file_url: "u", created_at: "2026-12-20T10:00:00Z" },
      { id: "c", document_type: "lic_601", file_url: "u", created_at: "2026-12-21T10:00:00Z" },
    ];
    expect(moveOutFormsForStay(docs, "2026-11-01").map(d => d.id)).toEqual(["b"]);
  });
  it("min date: the overseer's is the later of 31 days back and the placement start; the office's is the placement start", () => {
    expect(overseerDischargeMinDate(today, null)).toBe("2026-11-29");
    expect(overseerDischargeMinDate(today, "2026-12-15")).toBe("2026-12-15");
    expect(dischargeMinDate(today, "2026-03-01")).toBe("2026-03-01");
    expect(dischargeMinDate(today, null)).toBeUndefined();
  });
});

describe("the screen rules match the database function", () => {
  it("same 31-day limit (overseer only), note lengths and reason list", () => {
    expect(MIG).toMatch(new RegExp(`if v_ovs and p_discharge_date < v_today - ${OVERSEER_DISCHARGE_MAX_DAYS_BACK} then`));
    expect(MIG).toContain("length(v_reason) < 5");
    expect(MIG).toContain("v_type = 'left_without_signing' and length(v_reason) < 20");
    const m = MIG.match(/v_type not in \(([^)]*)\)/);
    const sqlTypes = m[1].split(",").map(s => s.trim().replace(/'/g, "")).sort();
    expect(sqlTypes).toEqual([...DISCHARGE_REASON_VALUES].sort());
  });
  it("self-discharge checks the form belongs to this resident and this stay; left without signing becomes self_discharge", () => {
    expect(MIG).toContain("v_doc.document_type is distinct from 'move_out_form'");
    expect(MIG).toContain("v_doc.resident_id is distinct from p_resident_id");
    expect(MIG).toMatch(/v_type\s+:= 'self_discharge'/);
  });
  it("is SECURITY DEFINER with pg_temp last, and anon / PUBLIC are revoked", () => {
    expect(MIG).toMatch(/security definer\s+set search_path = public, pg_temp/);
    expect(MIG).toMatch(/revoke all on function public\.discharge_resident_with_rules\(uuid, date, text, text, uuid\) from public, anon/);
  });
  it("checks who is asking first: an overseer (her current or cover homes) or an office seat that may change resident records", () => {
    const body = MIG.slice(MIG.indexOf("\nbegin"));
    const who = body.indexOf("overseer__is_overseer()");
    const office = body.indexOf("can_change_resident_records()");
    const homes = body.indexOf("overseer__current_homes()");
    const call = body.indexOf("public.discharge_resident(");
    expect(who).toBeGreaterThan(0);
    expect(office).toBeGreaterThan(who);
    expect(homes).toBeGreaterThan(office);
    expect(call).toBeGreaterThan(homes);
    expect(body).not.toContain("overseer__my_homes()");
  });
  it("always bills through the discharge date, and writes the billing log in the database", () => {
    expect(MIG).toContain("public.discharge_resident(p_resident_id, p_discharge_date, v_type, p_discharge_date, v_reason)");
    expect((MIG.match(/insert into public\.billing_audit_log/g) || []).length).toBe(3);
    expect(MIG).toContain("public.effective_actor_uuid(auth.uid())");
  });
  it("creates no table or policy, and drops only the earlier overseer-only function", () => {
    expect(MIG).not.toMatch(/create (table|policy)|alter table/i);
    const drops = MIG.split("\n").filter(l => /^\s*drop /i.test(l));
    expect(drops).toEqual(["drop function if exists public.overseer_discharge_resident(uuid, date, text, text, uuid);"]);
  });
});

describe("every screen discharges through the one door", () => {
  it("only src/lib/dischargeApi.js calls the function, and only the shared pop-up uses it", () => {
    const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === "__tests__" ? [] : walk(rel);
      return /\.(jsx?|tsx?)$/.test(e.name) ? [rel] : [];
    });
    const files = walk("src");
    expect(files.filter(f => /\.rpc\(\s*["']discharge_resident_with_rules["']/.test(read(f))).map(f => f.replace(/\\/g, "/")))
      .toEqual(["src/lib/dischargeApi.js"]);
    expect(files.filter(f => /from "@\/lib\/dischargeApi"/.test(read(f))).map(f => f.replace(/\\/g, "/")))
      .toEqual(["src/components/residents/DischargeDialog.jsx"]);
    expect(files.filter(f => /from "@\/components\/residents\/DischargeDialog"/.test(read(f))).map(f => f.replace(/\\/g, "/")).sort())
      .toEqual(["src/components/residents/OverseerResidentView.jsx", "src/pages/ResidentDetail.jsx"]);
  });
  it("no screen calls discharge_resident() directly any more", () => {
    const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === "__tests__" ? [] : walk(rel);
      return /\.(jsx?|tsx?)$/.test(e.name) ? [rel] : [];
    });
    const direct = /\.rpc\(\s*['"]discharge_resident['"]|invoke\(\s*['"]dischargeResident['"]/;
    expect(walk("src").filter(f => direct.test(read(f)))).toEqual([]);
  });
});

describe("a form's date is read in Pacific time, like the database", () => {
  it("a form uploaded the evening before the placement start (UTC already the next day) is from the earlier stay", async () => {
    const { moveOutFormsForStay } = await import("@/lib/dischargeTypes");
    const docs = [{ id: "a", document_type: "move_out_form", file_url: "x", created_at: "2027-01-01T03:00:00Z" }];
    expect(moveOutFormsForStay(docs, "2027-01-01")).toHaveLength(0);
    expect(moveOutFormsForStay(docs, "2026-12-31")).toHaveLength(1);
  });
  it("the migration only puts the old door behind the wrapper", () => {
    const sql = fs.readFileSync(path.resolve("supabase/migrations/20270103181700_discharge_resident_with_rules.sql"), "utf8");
    expect(sql).toMatch(/revoke execute on function public\.discharge_resident\(uuid, date, text, date, text\) from public, anon, authenticated;/);
    expect(sql).toMatch(/and ai\.resident_id = p_resident_id/);
  });
});
