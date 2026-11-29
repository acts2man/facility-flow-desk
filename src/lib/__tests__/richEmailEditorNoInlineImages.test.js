import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Owner decision 2026-11-28 (storage lockdown stage 6): no inline images in outgoing email. An inline <img> would carry a
// permanent public communication-attachments URL into a sent message, and that bucket is going private.
const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const code = (s) => s.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");

describe("RichEmailEditor has no inline-image path", () => {
  const src = code(read("src/components/communications/RichEmailEditor.jsx"));
  it("the toolbar and the allowed formats do not list 'image'", () => {
    expect(src).not.toMatch(/["']image["']/);
  });
  it("no image upload handler, no insertEmbed, no Storage upload import", () => {
    expect(src).not.toMatch(/imageHandler|insertEmbed|uploadCommunicationAttachment|supabaseStorageClient/);
  });
  it("still passes a toolbar and the format list to Quill", () => {
    expect(src).toMatch(/toolbar:\s*\{\s*container:\s*TOOLBAR_OPTIONS\s*\}/);
    expect(src).toMatch(/formats=\{QUILL_FORMATS\}/);
  });
});

describe("attaching an image as a FILE is untouched", () => {
  it("the three composers still upload attachments through uploadCommunicationAttachment", () => {
    for (const f of [
      "src/components/communications/ComposeEmailModal.jsx",
      "src/components/communications/ThreadView.jsx",
      "src/components/communications/composer/ThreadComposer.jsx",
    ]) {
      expect(read(f)).toMatch(/uploadCommunicationAttachment\(/);
    }
  });
});

describe("nothing else mounts an image-capable rich editor", () => {
  it("no file other than RichEmailEditor itself imports react-quill", () => {
    const hits = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== "__tests__") walk(p); continue; }
        if (!/\.(jsx?|tsx?)$/.test(p)) continue;
        if (/from\s+["']react-quill["']/.test(fs.readFileSync(p, "utf8"))) hits.push(path.relative(ROOT, p));
      }
    };
    walk(path.join(ROOT, "src"));
    expect(hits).toEqual(["src/components/communications/RichEmailEditor.jsx"]);
  });
});
