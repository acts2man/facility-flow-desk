import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

describe("Collections worklist loads every case", () => {
  const src = readFileSync("src/hooks/useCollectionsWorklist.js", "utf8");
  it("reads cases through the paginated helper, not a 500-row limit", () => {
    expect(src).toMatch(/filterAll\("CollectionCase"/);
    expect(src).not.toMatch(/CollectionCase\.filter\(\{\}, "-last_activity_at", 500\)/);
  });
});
