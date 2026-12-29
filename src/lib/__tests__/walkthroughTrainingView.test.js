import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const SQL = readFileSync("supabase/migrations/20261230071500_walkthrough_training_view.sql", "utf8");
const UI = readFileSync("src/components/overseer/TrainingLiveSection.jsx", "utf8");

describe("walkthrough training view (read only)", () => {
  it("writes nothing and revokes public/anon on all three functions", () => {
    expect(SQL).not.toMatch(/\b(insert into|update public|delete from)\b/i);
    for (const f of ["walkthrough_training_can_view(uuid)", "walkthrough_training_can_read_photo(text)", "walkthrough_training_view(uuid)"]) {
      expect(SQL).toContain(`revoke all on function public.${f} from public, anon;`);
    }
    expect(SQL).toMatch(/set local lock_timeout = '3s'/);
  });
  it("gate needs an active, uncancelled, in-window training window for the caller", () => {
    expect(SQL).toMatch(/c\.training and c\.cancelled_at is null/);
    expect(SQL).toMatch(/c\.covering_user_id = auth\.uid\(\)/);
    expect(SQL).toMatch(/overseer__today\(\) between c\.starts_on and c\.ends_on/);
  });
  it("screen only calls the read function and polls every 15s while visible", () => {
    expect(UI).toContain('walkthrough_training_view');
    expect(UI).not.toMatch(/walkthrough_(save|submit|start|stamp)/);
    expect(UI).toMatch(/TRAINING_POLL_MS = 15000/);
    expect(UI).toMatch(/visibilityState === "visible"/);
  });
});

describe("training pair 120-day window", () => {
  const fs = require("fs");
  const sql = fs.readFileSync("supabase/migrations/20261230073500_training_pair_120_days.sql", "utf8");
  it("starts with a lock timeout and keeps 30 days for ordinary cover", () => {
    expect(sql).toMatch(/set local lock_timeout = '3s'/);
    expect(sql).toMatch(/ends_on - starts_on <= 29 or \(training and ends_on - starts_on <= 119\)/);
    expect(sql).toMatch(/elsif p_ends_on - p_starts_on > 29/);
  });
  it("keeps the function private and pg_temp last", () => {
    expect(sql).toMatch(/search_path = public, pg_temp/);
    expect(sql).toMatch(/revoke all on function public\.overseer_cover_set[^;]*from public, anon/);
  });
});
