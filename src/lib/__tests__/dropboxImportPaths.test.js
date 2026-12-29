import { describe, it, expect } from "vitest";
import { dropboxImportKey, dropboxImportMeta } from "../dropboxImportPaths";

describe("dropbox import paths", () => {
  it("is deterministic, ASCII-safe and keeps the folder path", () => {
    const rel = "Home 17/CLIENTS/Resident One/LIC 602/scan (1).pdf";
    const k = dropboxImportKey(rel);
    expect(k).toBe(dropboxImportKey(rel));
    expect(k).toMatch(/^inbox\/Home_17\/CLIENTS\/Resident_One\/LIC_602\/scan_1-[0-9a-f]{6}\.pdf$/);
  });
  it("does not collide when names differ only in punctuation", () => {
    expect(dropboxImportKey("A/a b.pdf")).not.toBe(dropboxImportKey("A/a_b.pdf"));
  });
  it("builds a readable title and folder fields", () => {
    expect(dropboxImportMeta("Home 17/CLIENTS/X/f.pdf")).toEqual({
      file_name: "f.pdf", dropbox_folder: "Home 17", dropbox_path: "CLIENTS / X",
      title: "f.pdf - Home 17 / CLIENTS / X (Dropbox import)",
    });
    expect(dropboxImportMeta("f.pdf").title).toBe("f.pdf - no folder (Dropbox import)");
  });
});
