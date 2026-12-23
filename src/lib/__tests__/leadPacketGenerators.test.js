import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { filterOpenLeads, leadDisplayName } from "@/lib/leadPacketPicker";
import { PACKET_DOCUMENT_TYPES } from "@/lib/leadAdmissionPacket";

const read = (p) => fs.readFileSync(path.resolve(process.cwd(), p), "utf8");
const MIG = read("supabase/migrations/20261216073000_lead_packet_generators_gate.sql");
const FN = read("supabase/functions/generate-admission-document/index.ts");

describe("Document Generators lead picker", () => {
  const leads = [
    { id: "1", first_name: "Ann", last_name: "Lee", status: "decision" },
    { id: "2", first_name: "Bo", last_name: "Diaz", status: "placed" },
    { id: "3", first_name: "Cy", last_name: "Ames", status: "closed_lost" },
    { id: "4", first_name: "Di", last_name: "Bell", status: "lead", converted_resident_id: "R" },
    { id: "5", first_name: "Ed", last_name: "Ash", status: "on_hold_recheck" },
  ];
  it("lists only open, unconverted leads, by last name", () => {
    expect(filterOpenLeads(leads, "").map((l) => l.id)).toEqual(["5", "1"]);
  });
  it("matches every typed word", () => {
    expect(filterOpenLeads(leads, "ann lee").map((l) => l.id)).toEqual(["1"]);
    expect(filterOpenLeads(leads, "zzz")).toEqual([]);
  });
  it("names a lead", () => {
    expect(leadDisplayName({ first_name: " Ann ", last_name: "Lee" })).toBe("Ann Lee");
    expect(leadDisplayName({})).toBe("Unnamed lead");
  });
});

describe("lead packet gate (migration + edge function)", () => {
  it("widens the pipeline gate by the Accounting Manager and Home Director only, on the primary role, active logins", () => {
    expect(MIG).toMatch(/select public\.can_access_pipeline\(\)\s+or exists/);
    expect(MIG).toMatch(/normalize_role\(fa\.assigned_role\) in \('accounting_manager', 'home_director'\)/);
    expect(MIG).toMatch(/up\.is_active/);
    const body = MIG.split("$fn$")[1];
    expect(body).not.toMatch(/home_overseer|additional_roles|tab_access/);
    expect(MIG).toMatch(/revoke all on function public\.can_generate_lead_packet\(\) from public, anon/);
  });
  it("opens only the five packet document types on lead_document", () => {
    const m = MIG.match(/document_type in \(([^)]*)\)/);
    const types = m[1].match(/'([a-z_0-9]+)'/g).map((t) => t.slice(1, -1)).sort();
    expect(types).toEqual([...PACKET_DOCUMENT_TYPES].sort());
  });
  it("edge function asks the new gate and falls back to the narrower pipeline gate", () => {
    expect(FN).toMatch(/rpc\("can_generate_lead_packet"\)/);
    expect(FN).toMatch(/if \(!wide\.error\) return wide\.data === true;[\s\S]*rpc\("can_access_pipeline"\)/);
  });
});
