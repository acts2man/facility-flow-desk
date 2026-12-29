import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { lapsePauseWarning } from "@/lib/lapsePauseWarning";

describe("lapse pause confirm warning", () => {
  it("says billing stops as of today and asks to confirm", () => {
    const w = lapsePauseWarning(2, "2026-12-26");
    expect(w.title).toBe("Pause billing?");
    expect(w.body).toContain("MasterCare billing will stop as of today, December 26, 2026");
    expect(w.body).toContain("on 2 profile(s)");
    expect(w.body).toContain("Are you sure you want to pause billing?");
  });
  it("the real pause runs only from the confirm dialog", () => {
    const src = readFileSync(new URL("../LapsePausePanel.jsx", import.meta.url), "utf8");
    const realCalls = src.match(/run\(false\)/g) || [];
    expect(realCalls.length).toBe(1);
    expect(src).toMatch(/<AlertDialogAction[\s\S]{0,120}run\(false\)/);
  });
});
