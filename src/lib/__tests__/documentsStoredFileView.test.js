import { describe, it, expect } from "vitest";
import fs from "fs";

// 2026-12-28: a generated MasterCare ECM Referral record keeps its PDF link as `content` with type
// "mc_ecm_referral"; View showed the link as text and Download saved a .txt of it. A stored link must open the file.
describe("Documents page opens stored files", () => {
  const src = fs.readFileSync("src/pages/Documents.jsx", "utf8");
  it("view and download both use isStoredFile, not type === uploaded", () => {
    expect(src).toMatch(/const isStoredFile = \(doc\) =>/);
    expect(src).toMatch(/if \(isStoredFile\(doc\)\) \{\s*openStorageFile/);
    expect(src).toMatch(/\{isStoredFile\(viewingDocument\) \? \(/);
    expect(src).not.toMatch(/type === "uploaded" && (doc|viewingDocument)\.content\?\.startsWith\("http"\)/);
  });
});
