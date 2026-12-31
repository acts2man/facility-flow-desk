// Printouts never show the company name (owner rule 2026-12-29: "must REMOVE SAC SENIOR CARE AT ALL TIMES").
//
// The browser prints its own header and footer in the page margin: date, the tab title ("Sacramento Senior Care | RCFE CRM"
// from index.html), the web address (sacseniorcarecrm.com/...) and the page number. Two things take them off, for every printout:
//   1. NO_BROWSER_HEADER_CSS: an @page rule with empty margin boxes. A page that defines its own margin boxes gets no browser
//      header or footer (Chrome / Edge 131+; checked in headless Chromium 158 with headers and footers turned on). Size and margins
//      still come from each printout's own @page rule, so no layout changes.
//   2. While printing, the tab title is swapped for a plain one (the printout's data-print-title, else its first heading, else
//      "Printout"), so a browser without margin boxes prints no company name and a saved PDF's file name has none either.
//      The privacy policy page keeps its own title (its legal name may be needed there).
// installPrintChrome() runs once from main.jsx. A document printed in its OWN window (window.open + document.write) must put
// NO_BROWSER_HEADER_CSS in its own <style>.

export const NO_BROWSER_HEADER_CSS =
  '@page { @top-left { content: "" } @top-center { content: "" } @top-right { content: "" } ' +
  '@bottom-left { content: "" } @bottom-center { content: "" } @bottom-right { content: "" } }';

// The app's own frame (sidebar with the logo, top bar, phone tab bar, update / install banners) never prints: those elements
// carry data-print-hide (2026-12-30, "the printed page cannot say sac senior care anywhere or in any way"). The page body
// loses the sidebar's left offset so it starts at the paper's edge.
export const APP_FRAME_PRINT_CSS =
  "@media print { [data-print-hide] { display: none !important; } [data-print-main] { margin-left: 0 !important; } }";

export const PRINT_CHROME_STYLE_ID = "crm-no-browser-print-header";
export const FALLBACK_PRINT_TITLE = "Printout";
const KEEP_TITLE_PATHS = [/^\/privacy/i];

/** "Sacramento Senior Care", "Sac Senior Care", "SacSeniorCare" (the web address) in any case or spacing. */
export function hasCompanyName(text) {
  return /sac(ramento)?[\s._-]*senior[\s._-]*care/i.test(String(text || "")) || /sacramento[\s._-]*senior/i.test(String(text || ""));
}

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 120);

/** The plain title to print under. Never the company name. */
export function printTitleFor(doc, pathname = "") {
  if (KEEP_TITLE_PATHS.some((re) => re.test(pathname || ""))) return null;
  const tagged = doc?.querySelector?.("[data-print-title]");
  const fromTag = clean(tagged?.getAttribute?.("data-print-title"));
  if (fromTag && !hasCompanyName(fromTag)) return fromTag;
  const heading = doc?.querySelector?.("main h1, h1");
  const fromHeading = clean(heading?.textContent);
  if (fromHeading && !hasCompanyName(fromHeading)) return fromHeading;
  return FALLBACK_PRINT_TITLE;
}

/** Adds the @page rule once, and swaps the tab title around each print. Safe to call more than once. */
export function installPrintChrome(win = typeof window !== "undefined" ? window : undefined) {
  const doc = win?.document;
  if (!doc || win.__crmPrintChrome) return false;
  win.__crmPrintChrome = true;
  if (!doc.getElementById(PRINT_CHROME_STYLE_ID)) {
    const style = doc.createElement("style");
    style.id = PRINT_CHROME_STYLE_ID;
    style.textContent = NO_BROWSER_HEADER_CSS + "\n" + APP_FRAME_PRINT_CSS;
    (doc.head || doc.documentElement).appendChild(style);
  }
  let saved = null;
  win.addEventListener("beforeprint", () => {
    const title = printTitleFor(doc, win.location?.pathname);
    if (title == null) return;
    saved = doc.title;
    doc.title = title;
  });
  win.addEventListener("afterprint", () => {
    if (saved !== null) { doc.title = saved; saved = null; }
  });
  return true;
}
