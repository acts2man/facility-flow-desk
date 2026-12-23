// Pins the PNI completion gate (owner decision 2026-12-23): a NEW resident
// charge for a ride is created only once the ride is marked completed.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";

const DIR = "supabase/migrations";
const FILE = `${DIR}/20261224123500_transport_charge_after_completion.sql`;
const sql = readFileSync(FILE, "utf8");

function body(text) {
  const m = text.match(/create or replace function public\.transport_ride_pni_sync\(\)[\s\S]*?as \$(\w*)\$([\s\S]*?)\$\1\$/i);
  return m && m[2];
}

describe("transport ride charge after completion", () => {
  it("adds exactly the completion gate to the live body", () => {
    const gate = `
  -- (2026-12-23, owner decision) Completion gate: a NEW charge is created only
  -- once the ride is marked completed. A charge that already exists keeps its
  -- old behaviour (follows edits, removed on cancel or payer change).
  if not v_live and coalesce(new.status, 'scheduled') <> 'completed' then
    return new;
  end if;
`;
    const b = body(sql);
    expect(b).toContain(gate);
    const old = b.replace(gate, "");
    expect(createHash("md5").update(old).digest("hex")).toBe("0d6f8438db56c9f05d7ad9bf49dc0625");
  });

  it("keeps the live search_path", () => {
    expect(sql).toMatch(/set search_path to 'public', 'pg_temp'/);
  });

  it("is the newest definition of the function", () => {
    const later = readdirSync(DIR).filter(f => f.slice(0, 14) > "20261224123500" && /transport_ride_pni_sync/.test(readFileSync(`${DIR}/${f}`, "utf8")));
    expect(later).toEqual([]);
  });

  it("guards every data update to the exact rows", () => {
    expect(sql).toMatch(/where id in \('6251bfd8-f938-4136-8748-9a8c5d00191b', '83274020-235b-4c14-9ea7-d047a923d26d'\)/);
    expect(sql).toMatch(/where id = 'd305ee43-410d-4058-a65b-9be0591b96a9'/);
    expect((sql.match(/contractor_payment_id is null/g) || []).length).toBe(2);
    expect(sql).not.toMatch(/\bdelete from\b|\bdrop (table|column)\b|\btruncate\b/i);
  });
});
