// @vitest-environment jsdom
// Owner rule 2026-12-29: no company name on any printout (browser header / footer, PDF file name).
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NO_BROWSER_HEADER_CSS, PRINT_CHROME_STYLE_ID, FALLBACK_PRINT_TITLE, printTitleFor, installPrintChrome } from "@/lib/printChrome";

const ROOT = process.cwd();
const read = (p) => readFileSync(join(ROOT, p), "utf8");

describe("the @page rule", () => {
  it("defines every header and footer margin box as empty", () => {
    for (const box of ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"]) {
      expect(NO_BROWSER_HEADER_CSS).toContain(`@${box} { content: "" }`);
    }
    expect(NO_BROWSER_HEADER_CSS).toMatch(/^@page \{/);
    expect(NO_BROWSER_HEADER_CSS).not.toMatch(/margin|size/); // each printout keeps its own size and margins
  });
});

describe("the print title", () => {
  beforeEach(() => { document.body.innerHTML = ""; });
  it("uses data-print-title first, then the first heading, then a plain word", () => {
    document.body.innerHTML = `<h1>Resident face sheet</h1><div data-print-title="Caregiver tasks - #5 Home"></div>`;
    expect(printTitleFor(document, "/care-home")).toBe("Caregiver tasks - #5 Home");
    document.body.innerHTML = `<main><h1>  Collector   report </h1></main>`;
    expect(printTitleFor(document, "/collector-report")).toBe("Collector report");
    document.body.innerHTML = `<p>no heading</p>`;
    expect(printTitleFor(document, "/x")).toBe(FALLBACK_PRINT_TITLE);
  });
  it("never uses a heading that names the company", () => {
    document.body.innerHTML = `<h1>Sacramento Senior Care</h1>`;
    expect(printTitleFor(document, "/x")).toBe(FALLBACK_PRINT_TITLE);
  });
  it("leaves the privacy policy page's title alone", () => {
    expect(printTitleFor(document, "/privacy-policy")).toBeNull();
  });
  it("installs once: one style tag, title swapped while printing and put back after", () => {
    document.title = "Sacramento Senior Care | RCFE CRM";
    document.body.innerHTML = `<div data-print-title="Caregiver tasks"></div>`;
    expect(installPrintChrome(window)).toBe(true);
    expect(installPrintChrome(window)).toBe(false);
    expect(document.querySelectorAll(`#${PRINT_CHROME_STYLE_ID}`).length).toBe(1);
    expect(document.getElementById(PRINT_CHROME_STYLE_ID).textContent).toBe(NO_BROWSER_HEADER_CSS);
    window.dispatchEvent(new Event("beforeprint"));
    expect(document.title).toBe("Caregiver tasks");
    window.dispatchEvent(new Event("afterprint"));
    expect(document.title).toBe("Sacramento Senior Care | RCFE CRM");
  });
});

describe("wired everywhere", () => {
  it("main.jsx installs it", () => {
    expect(read("src/main.jsx")).toMatch(/import \{ installPrintChrome \} from '@\/lib\/printChrome'[\s\S]*installPrintChrome\(\)/);
  });
  it("every document printed in its own window carries the rule", () => {
    for (const f of ["src/components/finance/CollectionsReviewReport.jsx", "src/lib/bedLeaseLedger.js", "src/lib/homeScheduledStaff.js"]) {
      expect(read(f), f).toContain("<style>${NO_BROWSER_HEADER_CSS}");
    }
  });
  it("no other own-window print document exists without it", () => {
    // A new window.open + document.write print path must add NO_BROWSER_HEADER_CSS; update this list when you add one.
    const known = ["CollectionsReviewReport.jsx", "ScheduledStaffCard.jsx", "BedLeaseDetail.jsx"];
    const { execSync } = require("node:child_process");
    const hits = execSync("grep -rl 'document.write(' src --include=*.js --include=*.jsx | grep -v __tests__ || true", { cwd: ROOT }).toString().trim().split("\n").filter(Boolean);
    for (const h of hits) expect(known.some((k) => h.endsWith(k)), h).toBe(true);
  });
  it("the caregiver task sheet prints under its own title", () => {
    expect(read("src/components/overseer/walkthroughWrap/CaregiverPrint.jsx")).toContain("data-print-title={`Caregiver tasks - ");
  });
});
