import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import { parseDocLinks, trainingDueLabel } from "@/lib/trainingAssignments";
import {
  TRAINING_FUNCTIONS, setTrainingTransport, launchTraining, completeMyTraining,
} from "@/lib/trainingAssignmentsApi";

const sql = fs.readFileSync("supabase/migrations/20261230170000_citation_awol_trainings.sql", "utf8");
const lower = sql.toLowerCase();

describe("citation / AWOL trainings: migration", () => {
  it("locks both tables and grants nothing to clients", () => {
    for (const t of ["training_assignment", "training_assignment_person"]) {
      expect(lower).toContain(`alter table public.${t} enable row level security`);
      expect(lower).toContain(`revoke all on table public.${t} from public, anon, authenticated`);
    }
    expect(lower).not.toMatch(/create policy/);
  });
  it("every definer function sets search_path with pg_temp last and revokes public/anon", () => {
    const fns = [...sql.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1]);
    expect(fns.length).toBeGreaterThan(10);
    for (const f of fns) {
      expect(lower).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon`));
    }
    expect((sql.match(/set search_path = public, pg_temp/g) || []).length).toBe(fns.length);
  });
  it("token functions are service role only", () => {
    for (const f of ["training_by_token", "training_signoff_by_token", "training_email_pending", "training_email_mark"]) {
      expect(lower).toMatch(new RegExp(`grant execute on function public\\.${f}\\([^)]*\\) to service_role`));
      expect(lower).not.toMatch(new RegExp(`grant execute on function public\\.${f}\\([^)]*\\) to authenticated`));
    }
  });
  it("only AWOL / elopement holds trigger, and the topic never carries a resident", () => {
    expect(sql).toContain("new.hold_reason = 'awol_elopement'");
    expect(lower).not.toMatch(/first_name[^;]*resident|resident_name|deficiency_text/);
    // the citation topic uses only the regulation title or section
    expect(sql).toContain("new.regulation_title");
    expect(sql).toContain("new.section_cited");
    expect(sql).not.toContain("new.deficiency_text");
  });
  it("3 business days to launch, 7 to complete, both counted in work days", () => {
    expect(sql).toContain("add_work_days((now() at time zone 'America/Los_Angeles')::date, 3)");
    expect(sql).toContain("add_work_days(v_today, 7)");
  });
  it("a fault never stops a citation or a hold from saving", () => {
    expect((sql.match(/exception when others then/g) || []).length).toBeGreaterThanOrEqual(2);
  });
  it("the emailed token is 64 hex characters, matching the edge function", () => {
    expect(sql).toContain("replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')");
    const fn = fs.readFileSync("supabase/functions/training-signoff/index.ts", "utf8");
    expect(fn).toContain("/^[a-f0-9]{64}$/");
  });
});

describe("citation / AWOL trainings: edge functions and config", () => {
  const cfg = fs.readFileSync("supabase/config.toml", "utf8");
  it("notify is JWT-protected, sign-off is public and listed as reviewed", () => {
    expect(cfg).toMatch(/\[functions\.training-notify\]\s*\nverify_jwt = true/);
    expect(cfg).toMatch(/\[functions\.training-signoff\]\s*\nverify_jwt = false/);
    expect(fs.readFileSync(".github/public-edge-functions.txt", "utf8")).toContain("training-signoff:");
  });
  it("the email names no resident and the page names no resident", () => {
    const n = fs.readFileSync("supabase/functions/training-notify/index.ts", "utf8");
    expect(n.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n")).not.toMatch(/resident/i);
  });
});

describe("citation / AWOL trainings: client", () => {
  let calls;
  beforeEach(() => {
    calls = [];
    setTrainingTransport((name, args) => { calls.push([name, args]); return Promise.resolve({ data: { ok: 1 }, error: null }); });
  });
  it("names only the six database functions", () => {
    expect(TRAINING_FUNCTIONS).toHaveLength(6);
    for (const f of TRAINING_FUNCTIONS) expect(sql).toContain(`function public.${f}`);
  });
  it("launch sends only what the chosen delivery needs", async () => {
    await launchTraining("a", { delivery: "video", videoUrl: "https://x.test/v", docUrls: ["https://d"], sessionDate: "2027-01-02", instructions: "", staff: ["s1"] });
    expect(calls[0][1]).toMatchObject({ p_delivery: "video", p_video_url: "https://x.test/v", p_doc_urls: [], p_session_date: null, p_staff: ["s1"] });
  });
  it("turns a refusal into { ok:false, error } and never throws", async () => {
    setTrainingTransport(() => Promise.resolve({ data: null, error: { message: "Not allowed." } }));
    expect(await completeMyTraining("p", "Sam Lee")).toEqual({ ok: false, error: "Not allowed." });
    setTrainingTransport(() => { throw new Error("boom"); });
    expect((await completeMyTraining("p", "Sam Lee")).ok).toBe(false);
  });
  it("parses links and labels dates", () => {
    expect(parseDocLinks("https://a\nhttp://b, https://c")).toEqual(["https://a", "https://c"]);
    expect(trainingDueLabel("2027-01-08")).toBe("Due Jan 8");
    expect(trainingDueLabel(null)).toBe("");
  });
});
