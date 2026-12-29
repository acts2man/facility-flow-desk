// Staff Association tab: people scheduled at the home in the last 4 weeks, and the printable LIC 500 style roster (owner 2026-12-29).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { scheduledWindow, summarizeScheduledStaff, buildRosterHtml, minusDays } from "@/lib/homeScheduledStaff";

describe("window", () => {
  it("is the 28 days ending today, across a month and year edge", () => {
    expect(scheduledWindow("2026-12-29")).toEqual({ start: "2026-12-02", end: "2026-12-29" });
    expect(minusDays("2027-01-03", 27)).toBe("2026-12-07");
  });
});

describe("summary", () => {
  const staff = { a: { first_name: "Ana", last_name: "Lee", role: "caregiver" }, b: { first_name: "Ben", last_name: "Ray", role: "caregiver" } };
  const rows = [
    { staff_id: "a", service_date: "2026-12-21", shift_start: "2026-12-21T16:00:00+00:00", shift_end: "2026-12-22T04:00:00+00:00", status: "scheduled" },
    { staff_id: "a", service_date: "2026-12-22", shift_start: "2026-12-22T16:00:00+00:00", shift_end: "2026-12-23T04:00:00+00:00" },
    { staff_id: "a", service_date: "2026-12-22", shift_start: "2026-12-22T16:00:00+00:00", shift_end: "2026-12-23T04:00:00+00:00" },
    { staff_id: "b", service_date: "2026-12-26", status: "cancelled" },
    { staff_id: null, service_date: "2026-12-26" },
    { staff_id: "c", service_date: "2026-12-27" },
  ];
  const out = summarizeScheduledStaff(rows, staff, { a: "2026-06-01" });
  it("leaves out cancelled shifts and unnamed slots, counts days once", () => {
    expect(out.map((p) => p.staff_id)).toEqual(["a", "c"]);
    const a = out.find((p) => p.staff_id === "a");
    expect(a).toMatchObject({ name: "Ana Lee", shifts: 2, days: "Mon, Tue", lastDate: "2026-12-22", firstShift: "2026-06-01" });
    expect(a.hours).toBe("8:00 AM - 8:00 PM");
  });
  it("still lists a person whose name the seat cannot read", () => {
    expect(out.find((p) => p.staff_id === "c").name).toBe("Name not available");
  });
});

describe("roster", () => {
  it("escapes names and carries the LIC 500 header and signature line", () => {
    const html = buildRosterHtml({ homeName: "Test <Home>", licenseNumber: "347000001", preparedBy: "X", todayISO: "2026-12-29", window: { start: "2026-12-02", end: "2026-12-29" }, people: [{ name: "<b>Ana</b>", role: "caregiver", days: "Mon", hours: "" }] });
    expect(html).toContain("&lt;b&gt;Ana&lt;/b&gt;");
    expect(html).not.toContain("<b>Ana</b>");
    expect(html).toContain("Facility number:</b> 347000001");
    expect(html).toContain("Signature of licensee or administrator");
    expect(html).toContain("12/02/2026 to 12/29/2026");
  });
  it("says so when nobody was scheduled", () => {
    expect(buildRosterHtml({ people: [], window: {} })).toContain("Nobody was scheduled");
  });
});

describe("wiring", () => {
  const api = fs.readFileSync("src/lib/homeScheduledStaffApi.js", "utf8");
  const sched = fs.readFileSync("src/pages/Scheduling.jsx", "utf8");
  it("an overseer reads the narrow view, never the table", () => {
    expect(api).toContain('overseer ? "schedule_assignment_overseer" : "schedule_assignment"');
    expect(api).toContain('readTableFor("staff")');
    expect(api).not.toMatch(/\.(insert|update|delete|upsert)\(/);
  });
  it("the board opens on the home named in the link for every seat", () => {
    expect(sched).toContain('useState(() => searchParams.get("home") || "all")');
  });
});
