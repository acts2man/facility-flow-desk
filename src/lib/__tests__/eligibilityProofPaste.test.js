import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { imagesFromClipboard } from "@/lib/clipboardImages";

const src = readFileSync("src/components/leads/MasterCareEligibilityBlock.jsx", "utf8");
const migration = readFileSync("supabase/migrations/20261228224100_mc_lt_eligibility_proof_required.sql", "utf8");

describe("Availity screenshot can be pasted", () => {
  it("the eligibility block has a paste box that saves through the same upload", () => {
    expect(src).toMatch(/onPaste=\{onPaste\}/);
    expect(src).toMatch(/imagesFromClipboard\(e\.clipboardData\)/);
    expect(src).toMatch(/save\(images\[0\]\)/);
    expect(src).toMatch(/document_type: ELIGIBILITY_PROOF_DOC_TYPE/);
  });

  it("a pasted file name passes the database folder check", () => {
    const blob = new Blob(["x"], { type: "image/png" });
    const [file] = imagesFromClipboard({ items: [{ kind: "file", type: "image/png", getAsFile: () => blob }] }, 1798500000000);
    expect(file.name).toBe("screenshot-1798500000000.png");
    // the CHECK only allows [a-z0-9][a-z0-9._-]* after the lead folder (storage adds a timestamp prefix too)
    expect(migration).toMatch(/\[a-z0-9\]\[a-z0-9\._-\]\*/);
    expect(`1798500000001-${file.name}`).toMatch(/^[a-z0-9][a-z0-9._-]*$/i);
  });

  it("text in the clipboard is ignored", () => {
    expect(imagesFromClipboard({ items: [{ kind: "string", type: "text/plain" }] })).toEqual([]);
  });
});
