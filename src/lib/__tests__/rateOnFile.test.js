import { describe, expect, it } from "vitest";
import { rateOnFile } from "@/lib/rateOnFile";

const ALIASES = [
  { id: "a1", canonical: "private_pay_full_private_pay", alias: "Private Pay (Full)" },
  { id: "a2", canonical: "private_pay", alias: "Private Pay (Resident's Portion)" },
  { id: "a3", canonical: "mastercare_long_term", alias: "MasterCare Long-Term" },
];
const P = (o) => ({ status: "active", is_soft_deleted: false, rate_type: "monthly", ...o });

describe("rateOnFile", () => {
  it("private pay: resident portion and total from the active profile", () => {
    const r = rateOnFile([P({ payer_alias_id: "a1", rate_amount: "5200.00" })], ALIASES, "private_pay");
    expect(r.available).toBe(true);
    expect(r.block).toMatchObject({ resident_amount: "5200.00", resident_per: "month", total: "5200.00" });
  });
  it("program funded: private part is the resident's, program part and funding source from the program payer", () => {
    const r = rateOnFile(
      [P({ payer_alias_id: "a2", rate_amount: 1200 }), P({ payer_alias_id: "a3", rate_amount: 3400.5 })],
      ALIASES,
      "program_funded",
    );
    expect(r.block).toMatchObject({ resident_amount: "1200.00", program_amount: "3400.50", funding_source: "MasterCare Long-Term", total: "" });
  });
  it("ignores inactive, soft-deleted and zero-rate profiles", () => {
    const r = rateOnFile(
      [P({ payer_alias_id: "a1", rate_amount: 100, status: "ended" }), P({ payer_alias_id: "a1", rate_amount: 100, is_soft_deleted: true }), P({ payer_alias_id: "a1", rate_amount: 0 })],
      ALIASES,
      "private_pay",
    );
    expect(r.available).toBe(false);
    expect(r.block.resident_amount).toBe("");
  });
  it("a daily rate stays per day and leaves the total to be typed", () => {
    const r = rateOnFile([P({ payer_alias_id: "a1", rate_amount: 150, rate_type: "daily" })], ALIASES, "private_pay");
    expect(r.block).toMatchObject({ resident_per: "day", total: "" });
  });
});
