import { describe, it, expect } from "vitest";
import { lineCharge, invoiceTotal, suggestInvoiceNumber, invoiceProblems, emptyLine } from "@/lib/calaimInvoice";

const base = {
  tin: "1", email: "a@b.c", org: "Home LLC", address: "1 Main", city: "Sac", state: "CA", zip: "95608", phone: "555",
  last: "Doe", first: "Jane", dob: "1940-01-01", rcfeAddress: "1 Main", rcfeCity: "Sac", rcfeZip: "95608", mcp: "Anthem",
  invoiceDate: "2026-03-30", invoiceNumber: "JD-02232026", authorizedBy: "X",
  lines: [{ ...emptyLine(), start: "2026-02-23", end: "2026-03-24", service: "Housing", count: "180", cost: "32" }],
};

describe("calaim invoice", () => {
  it("charge = count x cost", () => {
    expect(lineCharge(base.lines[0])).toBe(5760);
    expect(invoiceTotal([...base.lines, { ...emptyLine(), count: "-1", cost: "100" }])).toBe(5660);
  });
  it("suggests initials + period start", () => {
    expect(suggestInvoiceNumber("Jane", "Doe", "2026-02-23")).toBe("JD-02232026");
  });
  it("accepts a complete past invoice", () => {
    expect(invoiceProblems(base, "2026-03-30")).toEqual([]);
  });
  it("flags future period, mixed periods and missing fields", () => {
    expect(invoiceProblems(base, "2026-03-01").join(" ")).toMatch(/future/);
    const two = { ...base, lines: [...base.lines, { ...base.lines[0], start: "2026-03-25", end: "2026-04-24" }] };
    expect(invoiceProblems(two, "2026-12-01").join(" ")).toMatch(/one billing period/);
    expect(invoiceProblems({ ...base, tin: "" }, "2026-12-01").join(" ")).toMatch(/Tax ID/);
  });
});
