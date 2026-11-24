import { describe, expect, it } from "vitest";
import { supervisorStatus } from "../aiDeveloperSupervisorStatus";
const now = Date.parse("2026-11-24T22:00:00Z");
const row = (time, status="investigating") => ({
  link: { status, last_event_at: new Date(now-time*60000).toISOString() },
});
const checked = (time, errors=0) => ({
  last_checked_at: new Date(now-time*60000).toISOString(), consecutive_errors: errors,
});
describe("server-side AI Developer supervisor", () => {
  it("distinguishes a healthy check from actual agent progress", () => {
    expect(supervisorStatus(row(2),checked(1),now)).toMatchObject({kind:"checked"});
    expect(supervisorStatus(row(33),checked(1),now)).toMatchObject({kind:"no_new_event"});
  });
  it("shows the difference between an offline observer and a silent agent", () => {
    expect(supervisorStatus(row(35),checked(16),now).kind).toBe("supervisor_stale");
    expect(supervisorStatus(row(35),undefined,now).kind).toBe("not_checked");
  });
  it("reports repeated GitHub errors without claiming a completed run", () => {
    expect(supervisorStatus(row(35),checked(2,2),now).kind).toBe("error");
    expect(supervisorStatus(row(40,"assessed"),checked(2,2),now)).toMatchObject({kind:"finished",text:null});
  });
  it("does not invent a duration or estimate remaining completion", () => {
    const result = supervisorStatus(row(29),checked(1),now);
    expect(result.text).not.toMatch(/\d+%|minute[s]? remaining|complete/i);
  });
});
