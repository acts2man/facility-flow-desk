import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// The behaviour is proven against a real PostgreSQL by
// scripts/verify-placement-type-sync-sql.sh (supabase/tests/placement_type_sync),
// which runs every move through the LIVE transfer_resident(). This file pins the
// migration text so the rule, the correction and the untouched parts can't drift.
const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261017040744_placement_type_follows_destination_home.sql";
const sql = read(MIGRATION);
const code = sql.replace(/--[^\n]*/g, "");

const caseBlock = code.match(/placement_type\s*=\s*case([\s\S]*?)end,/);

describe("placement_type follows the destination home (sync_resident_from_assignment)", () => {
  it("reads the destination home's facility_type (NULL treated as a regular home)", () => {
    expect(code).toMatch(/select f\.id, r\.id, f\.llc_id, coalesce\(f\.facility_type, 'main'\)\s+into v_facility_id, v_room_id, v_llc_id, v_facility_type/);
    expect(caseBlock).not.toBeNull();
  });

  it("case 1: into a bed-lease home sets bed_lease", () => {
    expect(caseBlock[1]).toMatch(/when v_facility_type = 'bed_lease'\s+then 'bed_lease'/);
  });

  it("case 2: out of a bed-lease home (value was bed_lease) sets in_house", () => {
    expect(caseBlock[1]).toMatch(/when placement_type = 'bed_lease'\s+then 'in_house'/);
    // order matters: the destination check must come first
    expect(caseBlock[1].indexOf("v_facility_type = 'bed_lease'")).toBeLessThan(caseBlock[1].indexOf("placement_type = 'bed_lease'"));
  });

  it("case 3: any other move leaves the value alone (NULL stays NULL)", () => {
    expect(caseBlock[1]).toMatch(/else placement_type\s*$/);
    const whens = caseBlock[1].match(/\bwhen\b/g) || [];
    expect(whens).toHaveLength(2);
  });

  it("keeps everything else the live function did: same signature, plpgsql, invoker, same synced columns", () => {
    expect(code).toMatch(/CREATE OR REPLACE FUNCTION public\.sync_resident_from_assignment\(p_resident_id text, p_bed_id text\)\s+RETURNS jsonb\s+LANGUAGE plpgsql\s+AS \$function\$/);
    expect(code).not.toMatch(/security definer/i);
    for (const col of ["assigned_facility_id = v_facility_id", "assigned_room_id     = v_room_id", "assigned_bed_id      = p_bed_id::uuid", "llc_id               = v_llc_id"]) {
      expect(code).toContain(col);
    }
    expect(code).not.toMatch(/\b(grant|revoke|drop|alter)\b/i);
  });
});

describe("one-time correction", () => {
  it("Robert Single bed_lease -> in_house, guarded on the current value, one row only", () => {
    expect(code).toMatch(/update public\.resident\s+set placement_type = 'in_house',\s+updated_at\s+= now\(\)\s+where id = '0443cb07-fb93-46d9-af28-71d83ab9f9d0'\s+and placement_type = 'bed_lease';/);
    expect(code.match(/update public\.resident/g)).toHaveLength(2); // the function's own update + the correction
    expect(code).not.toMatch(/resident_stay/);
  });
});

describe("the SQL proof is wired up", () => {
  it("runs in the verify-migrations CI job", () => {
    expect(read(".github/workflows/verify-migrations.yml")).toMatch(/bash scripts\/verify-placement-type-sync-sql\.sh/);
  });
});
