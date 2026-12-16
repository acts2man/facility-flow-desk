import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ABANDONABLE, LIVE } from "../aiDeveloperGithub";

const read = (p) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

describe("the abandon button offers every status the RPC accepts", () => {
  it("matches public.ai_developer_github_abandon's own list", () => {
    const sql = read("supabase/migrations/20261109214500_ai_developer_github_handoff.sql");
    // the status list inside the abandon function
    const m = /ai_developer_github_abandon[\s\S]*?status in \(([^)]*)\)/.exec(sql);
    expect(m, "abandon function status list not found").toBeTruthy();
    const fromSql = m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, "")).sort();
    expect([...ABANDONABLE].sort()).toEqual(fromSql);
  });

  it("includes the statuses a stuck run actually sits at", () => {
    // The three tickets stranded on 2026-12-02 were all at plan_proposed.
    for (const s of ["plan_proposed", "needs_info", "pr_ready"]) {
      expect(ABANDONABLE).toContain(s);
    }
  });

  it("is the same list as LIVE, not a second copy that can drift", () => {
    expect(ABANDONABLE).toBe(LIVE);
  });

  it("the panel renders the button from the shared list, not a literal", () => {
    const panel = read("src/components/support/GithubHandoffPanel.jsx");
    expect(panel).toContain("ABANDONABLE.includes(l.status)");
    // the old short literal must be gone
    expect(panel).not.toMatch(/\["reserved", "sent", "accepted", "investigating", "in_progress"\]\.includes\(l\.status\)/);
    expect(panel).toContain("ABANDONABLE } from \"@/lib/aiDeveloperGithub\"");
  });
});
