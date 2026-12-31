import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { hasSacSeniorCare, looksLikeEmail, correctionFilePath, statementSentence, visitTakesCorrectionEmail } from "@/lib/visitCorrectionEmail";

const MIG = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261230235500_visit_correction_email.sql"), "utf8");
const TRG = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261230235600_visit_correction_reply_trigger.sql"), "utf8");
const API = fs.readFileSync(path.resolve(__dirname, "../visitCorrectionEmailApi.js"), "utf8");

describe("proof-of-correction email rules", () => {
  it("spots Sacramento Senior Care in any spacing, allows Sacramento Senior Living", () => {
    for (const t of ["Sacramento Senior Care", "SACRAMENTO-SENIOR-CARE", "sac senior care", "SacSeniorCare", "sacramento  senior.care llc"]) expect(hasSacSeniorCare(t)).toBe(true);
    for (const t of ["Sacramento Senior Living", "Maple Care LLC", "", null]) expect(hasSacSeniorCare(t)).toBe(false);
  });
  it("the JS check and the SQL check use the same pattern", () => {
    expect(MIG).toContain("~* '(sacramento|sac)[^a-z0-9]*senior[^a-z0-9]*care'");
  });
  it("checks email addresses", () => {
    expect(looksLikeEmail("a.b@dss.ca.gov")).toBe(true);
    for (const t of ["a@b", "a b@c.gov", "<a@b.gov>", "", "a@b.gov,c@d.gov"]) expect(looksLikeEmail(t)).toBe(false);
  });
  it("names uploads so the email attachment reads cleanly (send function drops a leading digits-)", () => {
    const p = correctionFilePath("f1", "My photo (1).jpg", 1700000000000);
    expect(p).toBe("f1/licensing_visit/1700000000000-My_photo_1.jpg");
    const last = p.split("/").pop().replace(/^\d+-/, "");
    expect(last).toBe("My_photo_1.jpg");
  });
  it("fills the statement template", () => {
    expect(statementSentence("I, {name}, have read Title 22 CCR 87411(a) and understand it.", "  Jane   Doe "))
      .toBe("I, Jane Doe, have read Title 22 CCR 87411(a) and understand it.");
    expect(statementSentence(null, "Jane")).toBe("");
  });
  it("offers the email on licensing visits, not ombudsman visits", () => {
    expect(visitTakesCorrectionEmail({ visit_agency: "licensing" })).toBe(true);
    expect(visitTakesCorrectionEmail({ visit_agency: "ombudsman" })).toBe(false);
  });
});

describe("migration safety", () => {
  it("tables are RLS-on with no client grant", () => {
    for (const t of ["facility_visit_correction_email", "facility_visit_correction_file", "facility_visit_correction_statement"]) {
      expect(MIG).toContain(`alter table public.${t} enable row level security;`);
      expect(MIG).toContain(`revoke all on table public.${t} from public, anon, authenticated;`);
    }
  });
  it("every function sets search_path with pg_temp last and is closed to anon", () => {
    const fns = [...MIG.matchAll(/create or replace function public\.(\w+)\(/g)].map(m => m[1]);
    expect(fns.length).toBeGreaterThan(12);
    for (const f of fns) expect(MIG).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon`));
    expect((MIG.match(/set search_path = public, pg_temp/g) || []).length).toBe(fns.length);
  });
  it("busy tables are altered with a short lock timeout and the trigger never blocks inbound mail", () => {
    expect(MIG.startsWith("--") && MIG.includes("set local lock_timeout = '3s';")).toBe(true);
    expect(TRG).toContain("set local lock_timeout = '3s';");
    expect(TRG).toContain("exception when others then");
    expect(TRG).toContain("for each row when (new.direction = 'inbound')");
  });
  it("the send is recorded only against the saved copy, and the browser sends the database's text", () => {
    expect(MIG).toContain("resend_email_id = v_rid");
    expect(API).toContain('rpc("facility_visit_correction_prepare"');
    expect(API).toContain("body_html: prep.body_html");
    expect(API).toContain("from_email: prep.from_email");
    expect(API).toContain("thread_id: prep.thread_id");
  });
});
