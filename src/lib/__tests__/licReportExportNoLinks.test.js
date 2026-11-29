import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { documentCell, FILE_ON_RECORD, NO_FILE } from "@/lib/licReportExport";

// Owner decision 2026-11-28: the LIC 602 / 603 / 625 CSV exports say "File on record" instead of carrying the file's link.
const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("documentCell", () => {
  it("says a file is on record when there is a stored link, whatever the link looks like", () => {
    for (const url of [
      "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/resident-documents/r1/1700-a.pdf",
      "https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/public/resident-documents/r/f.pdf",
      "https://example.com/x.pdf",
    ]) {
      expect(documentCell({ document_url: url })).toBe(FILE_ON_RECORD);
    }
    expect(FILE_ON_RECORD).toBe("File on record");
  });
  it("shows a dash when there is none, and never the address", () => {
    for (const rec of [null, undefined, {}, { document_url: "" }, { document_url: null }]) expect(documentCell(rec)).toBe(NO_FILE);
    expect(documentCell({ document_url: "https://x.test/secret.pdf" })).not.toContain("http");
  });
});

describe.each(["602", "603", "625"])("LIC %sReport export", (n) => {
  const src = read(`src/components/finance/LIC${n}Report.jsx`);
  const exportBlock = src.slice(src.indexOf("const handleExport"), src.indexOf("return (", src.indexOf("const handleExport")));
  it("builds its Document column with documentCell and no longer exports document_url", () => {
    expect(exportBlock).toMatch(/document:\s*documentCell\(rec\)/);
    expect(exportBlock).not.toMatch(/document_url/);
    expect(src).toMatch(/import \{ documentCell \} from "@\/lib\/licReportExport"/);
  });
  it("the on-screen View link is untouched (still a StorageLink on the stored link)", () => {
    expect(src).toMatch(/<StorageLink value=\{rec\.document_url\}/);
  });
});
