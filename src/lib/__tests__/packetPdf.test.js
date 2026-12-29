// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { pageSlices, safePdfName, setPageNumbers } from "@/lib/packetPdf";

describe("safePdfName", () => {
  it("makes a plain file name", () => {
    expect(safePdfName("Terri Camba admission packet")).toBe("Terri_Camba_admission_packet");
    expect(safePdfName("A/B:C*?")).toBe("ABC");
    expect(safePdfName("")).toBe("Admission_packet");
  });
});

describe("pageSlices", () => {
  it("keeps a short form on one page", () => {
    expect(pageSlices(500, 900, [])).toEqual([{ from: 0, to: 500 }]);
  });
  it("cuts above a line, row or heading that would be split, and loses nothing", () => {
    const boxes = [{ top: 890, bottom: 910 }, { top: 870, bottom: 895 }];
    const s = pageSlices(2000, 900, boxes);
    expect(s[0]).toEqual({ from: 0, to: 870 });
    expect(s[1].from).toBe(870);
    expect(s.at(-1).to).toBe(2000);
    for (const p of s) expect(p.to - p.from).toBeLessThanOrEqual(901);
  });
  it("cuts through a box taller than a page instead of never ending", () => {
    expect(pageSlices(2000, 900, [{ top: 0, bottom: 2000 }])).toHaveLength(3);
    expect(pageSlices(1800, 900, [{ top: 0, bottom: 901 }, { top: 0.5, bottom: 900.8 }])).toHaveLength(2);
  });
});

describe("setPageNumbers", () => {
  const el = (html) => Object.assign(document.createElement("footer"), { innerHTML: html });
  it("writes the real page number, also when Word split it over several runs, and can be run again", () => {
    const f = el("<span>v1.0 Page </span><span>1</span><span> of </span><span>1</span><span>2</span>");
    setPageNumbers(f, 3, 14);
    expect(f.textContent).toBe("v1.0 Page 3 of 14");
    setPageNumbers(f, 10, 14);
    expect(f.textContent).toBe("v1.0 Page 10 of 14");
  });
  it("leaves other text alone", () => {
    const f = el("House Rules 1 of 2");
    setPageNumbers(f, 3, 4);
    expect(f.textContent).toBe("House Rules 1 of 2");
    setPageNumbers(null, 1, 1);
  });
});
