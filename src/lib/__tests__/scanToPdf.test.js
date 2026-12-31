import { describe, it, expect } from "vitest";
import { fitImageToPage, shrunkSize, scanFileName, SCAN_MAX_EDGE_PX } from "@/lib/scanToPdf";

describe("scanToPdf rules", () => {
  it("fits a tall photo inside the page margin, centred", () => {
    const b = fitImageToPage(3000, 4000);
    expect(b.w).toBeLessThanOrEqual(612 - 36);
    expect(b.h).toBeLessThanOrEqual(792 - 36);
    expect(b.x).toBeCloseTo((612 - b.w) / 2);
    expect(b.w / b.h).toBeCloseTo(0.75);
  });
  it("refuses an empty image", () => {
    expect(fitImageToPage(0, 100)).toBeNull();
  });
  it("shrinks only when over the limit", () => {
    expect(shrunkSize(1000, 800)).toEqual({ w: 1000, h: 800 });
    const s = shrunkSize(4000, 3000);
    expect(Math.max(s.w, s.h)).toBe(SCAN_MAX_EDGE_PX);
  });
  it("builds a safe file name", () => {
    expect(scanFileName("LIC 602/../x", "2026-12-31")).toBe("LIC 602..x scan 2026-12-31.pdf");
    expect(scanFileName("", "2026-12-31")).toBe("Scanned document scan 2026-12-31.pdf");
  });
});
