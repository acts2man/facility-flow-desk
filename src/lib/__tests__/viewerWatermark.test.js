import { describe, it, expect } from "vitest";
import { shouldWatermark, viewerLabel, watermarkSvgUrl } from "../viewerWatermark";

describe("viewer watermark", () => {
  it("applies to overseers only", () => {
    expect(shouldWatermark("home_overseer")).toBe(true);
    expect(shouldWatermark("executive_director")).toBe(false);
    expect(shouldWatermark(undefined)).toBe(false);
  });
  it("labels with the viewer's name and escapes it", () => {
    expect(viewerLabel({ first_name: "Ann", last_name: "Lee" })).toBe("Ann Lee");
    expect(viewerLabel(null)).toBe("Signed-in user");
    expect(decodeURIComponent(watermarkSvgUrl("A<b>"))).toContain("A&lt;b&gt;");
  });
});
