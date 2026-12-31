// @vitest-environment jsdom
// Owner rule 2026-12-29: no company name on any printout (browser header / footer, PDF file name).
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NO_BROWSER_HEADER_CSS, APP_FRAME_PRINT_CSS, PRINT_CHROME_STYLE_ID, FALLBACK_PRINT_TITLE, printTitleFor, installPrintChrome, hasCompanyName } from "@/lib/printChrome";
import { scheduleOrgName } from "@/lib/schedulePdf";
import { STRINGS } from "@/lib/workOrderLanguage";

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
    expect(document.getElementById(PRINT_CHROME_STYLE_ID).textContent).toBe(NO_BROWSER_HEADER_CSS + "\n" + APP_FRAME_PRINT_CSS);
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
  it("the app frame never prints: sidebar, top bars, phone tab bar, banners", () => {
    expect(APP_FRAME_PRINT_CSS).toMatch(/@media print \{ \[data-print-hide\] \{ display: none !important; \}/);
    expect(APP_FRAME_PRINT_CSS).toMatch(/\[data-print-main\] \{ margin-left: 0 !important; \}/);
    const layout = read("src/components/Layout.jsx");
    expect(layout).toMatch(/<aside\n\s+data-print-hide=""/);
    expect(layout).toMatch(/<header data-print-hide=""/);
    expect(layout).toMatch(/data-print-main=""/);
    for (const f of ["src/components/mobile/MobileTopBar.jsx", "src/components/mobile/MobileBottomTabBar.jsx",
      "src/components/layout/AppUpdateBar.jsx", "src/components/mobile/MobilePWAInstallPrompt.jsx"]) {
      expect(read(f), f).toContain('data-print-hide=""');
    }
  });
  it("finds the company name in any spelling and never prints under it", () => {
    for (const t of ["Sacramento Senior Care", "SAC SENIOR CARE", "sacseniorcarecrm.com", "Sac-Senior Care", "Sacramento Senior Placement"]) {
      expect(hasCompanyName(t), t).toBe(true);
    }
    expect(hasCompanyName("Villa Natomas LLC")).toBe(false);
    document.body.innerHTML = `<div data-print-title="Sacramento Senior Care report"></div><h1>Weekly roster</h1>`;
    expect(printTitleFor(document, "/x")).toBe("Weekly roster");
  });
  it("schedule PDF names the homes' own LLC only when they share one", () => {
    expect(scheduleOrgName([{ llc_label: "Villa Natomas LLC" }, { llc_label: "Villa Natomas LLC" }])).toBe("Villa Natomas LLC");
    expect(scheduleOrgName([{ llc_label: "A LLC" }, { llc_label: "B LLC" }])).toBeNull();
    expect(scheduleOrgName([{ llc_label: "" }])).toBeNull();
    expect(scheduleOrgName([{ llc_label: "Sacramento Senior Care LLC" }])).toBeNull();
    expect(read("src/lib/schedulePdf.js")).not.toMatch(/"Sacramento Senior Care"/);
  });
  it("vendor work order PDF has no company line", () => {
    expect(STRINGS.en.company).toBeUndefined();
    expect(STRINGS.es.company).toBeUndefined();
    expect(read("src/lib/vendorWorkOrderPdf.js")).not.toContain("T.company");
  });
});
