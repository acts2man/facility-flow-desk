import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { uploaderNameMap, uploaderLabel } from "@/lib/uploaderName";

const root = join(__dirname, "..", "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");

const names = uploaderNameMap([
  { email: "ninaj1984@gmail.com", first_name: "Nina", last_name: "Johnson" },
  { email: "NoName@Example.com", first_name: "", last_name: "" },
  { email: null, first_name: "Ghost", last_name: "User" },
]);

describe("uploader shown as a name", () => {
  it("shows the person's name for their email (any letter case)", () => {
    expect(uploaderLabel("ninaj1984@gmail.com", names)).toBe("Nina Johnson");
    expect(uploaderLabel("NinaJ1984@Gmail.com", names)).toBe("Nina Johnson");
  });

  it("falls back to the stored email only when there is no name for it", () => {
    expect(uploaderLabel("noname@example.com", names)).toBe("noname@example.com");
    expect(uploaderLabel("stranger@example.com", names)).toBe("stranger@example.com");
    expect(uploaderLabel("ninaj1984@gmail.com", new Map())).toBe("ninaj1984@gmail.com");
  });

  it("leaves stored names and placeholders as they are", () => {
    expect(uploaderLabel("Nina Johnson", names)).toBe("Nina Johnson");
    expect(uploaderLabel("staff", names)).toBe("staff");
    expect(uploaderLabel("", names)).toBe("");
    expect(uploaderLabel(null, names)).toBe("");
  });

  it("every screen that shows a resident document's uploader uses the label", () => {
    for (const f of [
      "src/components/compliance/DocumentsSection.jsx",
      "src/components/alerts/RevisedSbaResolveDialog.jsx",
    ]) {
      const src = read(f);
      expect(src).toContain("uploaderLabel(doc.uploaded_by, uploaderNames)");
      expect(src).not.toMatch(/\$\{doc\.uploaded_by\}/);
    }
  });
});
