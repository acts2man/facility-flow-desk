import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { incidentResidentIds, incidentIsAbout, incidentsForResident, otherResidentNames, scanFilesOf } from "@/lib/incidentReports";

describe("incident reports on a resident's record", () => {
  const a = { id: "1", client_profile_id: "R1", involved_resident_ids: ["R2", "R1", ""], reported_at: "2026-12-01T00:00:00Z" };
  const b = { id: "2", client_profile_id: "R3", involved_resident_ids: ["R1"], reported_at: "2026-12-05T00:00:00Z" };
  const c = { id: "3", client_profile_id: null, involved_resident_ids: null, reported_at: "2026-12-09T00:00:00Z" };
  it("lists main resident first, no blanks or repeats", () => expect(incidentResidentIds(a)).toEqual(["R1", "R2"]));
  it("matches main or involved residents", () => {
    expect(incidentIsAbout(a, "R2")).toBe(true);
    expect(incidentIsAbout(b, "R1")).toBe(true);
    expect(incidentIsAbout(c, "R1")).toBe(false);
  });
  it("returns this resident's reports newest first", () => expect(incidentsForResident([a, b, c], "R1").map(i => i.id)).toEqual(["2", "1"]));
  it("names the other residents only", () =>
    expect(otherResidentNames(a, "R1", [{ id: "R2", first_name: "Ann", last_name: "Lee" }])).toEqual(["Ann Lee"]));
  it("reads scan files safely", () => expect(scanFilesOf({ scan_files: [{ file_url: "x" }, null, {}] })).toHaveLength(1));
  it("migration is additive and touches no policy", () => {
    const sql = readFileSync("supabase/migrations/20270102220000_incident_report_residents_and_scans.sql", "utf8").replace(/^--.*$/gm, "");
    expect(sql).toMatch(/lock_timeout/);
    expect(sql).not.toMatch(/\bdrop\b|\bpolicy\b|\bgrant\b|\bdelete\b/i);
  });
});

describe("paper incident report links", () => {
  it("link migration only sets an empty link, skips already-copied docs, needs exactly one match, deletes nothing", () => {
    const sql = readFileSync("supabase/migrations/20270102223000_facility_document_resident_link.sql", "utf8").replace(/^--.*$/gm, "");
    expect(sql).toMatch(/lock_timeout/);
    expect(sql).toMatch(/linked_resident_id is null/);
    expect(sql).toMatch(/not ilike '%copied to the resident%'/);
    expect(sql).toMatch(/array_length\(m\.ids, 1\) = 1/);
    expect(sql).not.toMatch(/\bdelete\b|\bdrop\b|\bpolicy\b|\bgrant\b/i);
  });
});
