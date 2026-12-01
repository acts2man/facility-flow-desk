import { describe, it, expect } from "vitest";
import { laDateOf } from "../dateLA.js";

describe("laDateOf", () => {
  it("returns the previous Pacific day for a UTC midnight in winter (PST, UTC-8)", () => {
    expect(laDateOf("2026-01-02T00:00:00Z")).toBe("2026-01-01");
  });

  it("returns the previous Pacific day for a UTC midnight in summer (PDT, UTC-7)", () => {
    expect(laDateOf("2026-07-02T00:00:00Z")).toBe("2026-07-01");
  });
});
