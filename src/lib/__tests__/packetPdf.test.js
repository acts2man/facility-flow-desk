// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { planPages, safePdfName, setPageNumbers } from "@/lib/packetPdf";

describe("safePdfName", () => {
  it("makes a plain file name", () => {
    expect(safePdfName("Terri Camba admission packet")).toBe("Terri_Camba_admission_packet");
    expect(safePdfName("A/B:C*?")).toBe("ABC");
    expect(safePdfName("")).toBe("Admission_packet");
  });
});

describe("planPages", () => {
  const stack = (list) => {
    let y = 0;
    return list.map(({ h, ...u }) => ({ top: y, bottom: (y += h), keep: false, blank: false, ...u }));
  };
  it("keeps a short form on one page", () => {
    expect(planPages(stack([{ h: 300 }, { h: 200 }]), 900)).toEqual([[0, 1]]);
    expect(planPages([], 900)).toEqual([]);
  });
  it("moves the piece that does not fit to the next page whole", () => {
    expect(planPages(stack([{ h: 500 }, { h: 390 }, { h: 20 }, { h: 100 }]), 900)).toEqual([[0, 1], [2, 3]]);
  });
  it("moves a heading, and a whole signing block, along with what follows", () => {
    expect(planPages(stack([{ h: 850 }, { h: 30, keep: true }, { h: 100 }]), 900)).toEqual([[0], [1, 2]]);
    expect(planPages(stack([{ h: 700 }, { h: 80, keep: true }, { h: 80, keep: true }, { h: 80 }]), 900)).toEqual([[0], [1, 2, 3]]);
  });
  it("drops blank spacers at the edge of a page and at the end, and keeps them inside a page", () => {
    expect(planPages(stack([{ h: 890 }, { h: 20, blank: true }, { h: 100 }, { h: 20, blank: true }, { h: 50 }, { h: 20, blank: true }]), 900))
      .toEqual([[0], [2, 3, 4]]);
  });
  it("still ends, and loses nothing, when one piece or one kept block is taller than a page", () => {
    expect(planPages(stack([{ h: 100 }, { h: 2000 }, { h: 100 }]), 900)).toEqual([[0], [1], [2]]);
    expect(planPages(stack(Array.from({ length: 30 }, () => ({ h: 50, keep: true }))), 900).flat()).toHaveLength(30);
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
