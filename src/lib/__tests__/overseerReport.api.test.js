// The report API against the stub, for the answers the screen never asks for itself (a week that is not a Monday).
import { describe, it, expect, afterEach } from "vitest";
import { getWeekOverview, getScorecard, setReportTransport } from "@/lib/overseerReportApi";
import { makeStubTransport, variantOverview } from "@/lib/__fixtures__/reportStub";

afterEach(() => setReportTransport(null));

describe("overseerReportApi against the recorded shapes", () => {
  it("a non-Monday week comes back as the database's own sentence, ok:false, no throw", async () => {
    setReportTransport(makeStubTransport({ overview: variantOverview() }));
    const res = await getWeekOverview("2026-12-02"); // a Wednesday
    expect(res).toEqual({ ok: false, error: "A scorecard week starts on a Monday." });
  });
  it("a Monday gives the homes", async () => {
    setReportTransport(makeStubTransport({ overview: variantOverview() }));
    const res = await getWeekOverview("2026-11-30");
    expect(res.ok).toBe(true);
    expect(res.homes).toHaveLength(4);
  });
  it("scorecard_get for an unreadable scorecard is the no-access sentence", async () => {
    setReportTransport(makeStubTransport({ overview: variantOverview() }));
    expect(await getScorecard("00000000-0000-4000-8000-000000000000")).toEqual({ ok: false, error: "You do not have access to this." });
  });
});
