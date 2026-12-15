// Phone-width screenshot audit. Serves a built `dist/` (vite preview on :4173
// must already be running) against a FAKE Supabase backend, signs in as a fake
// user with the given functional role, and screenshots each route at 390x844.
//
//   node scripts/mobile-audit/shoot.mjs --role app_manager --out /tmp/shots /pipeline /tasks
//   node scripts/mobile-audit/shoot.mjs --role app_manager --width 1280 --out /tmp/desk /tasks
//
// Prints, per route, whether the page scrolls sideways (document wider than
// the viewport) — the first thing that makes a phone page feel broken.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import fs from "node:fs";
import path from "node:path";
import { installFakeBackend } from "./fakeBackend.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v; };
const role = opt("role", "app_manager");
const out = opt("out", "/tmp/mobile-shots");
const width = Number(opt("width", "390"));
const height = Number(opt("height", width < 700 ? "844" : "900"));
const base = opt("base", "http://127.0.0.1:4173");
const full = opt("full", "0") === "1";
const scale = Number(opt("scale", "1"));
const routes = args.length ? args : ["/"];
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, isMobile: width < 700, hasTouch: width < 700 });
const results = [];
const concurrency = Number(opt("jobs", "4"));
async function shoot(r) {
  const page = await context.newPage();
  await installFakeBackend(page, role);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 160)));
  try {
    await page.goto(base + r, { waitUntil: "networkidle", timeout: 30000 });
  } catch { /* screenshot anyway */ }
  await page.waitForTimeout(1200);
  // The phone shell scrolls inside <main>, so measure that as well as the page.
  const m = await page.evaluate(() => {
    const doc = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const main = document.querySelector("main");
    const inner = main ? main.scrollWidth - main.clientWidth : 0;
    return Math.max(doc, inner);
  });
  const file = path.join(out, `${role}${r.replace(/[^a-z0-9]+/gi, "_")}.png`);
  await page.screenshot({ path: file, fullPage: full });
  results.push({ route: r, overflowX: m, errors: errors.slice(0, 2), file });
  await page.close();
}
const queue = [...routes];
await Promise.all(Array.from({ length: concurrency }, async () => { while (queue.length) await shoot(queue.shift()); }));
await browser.close();
results.sort((a, b) => b.overflowX - a.overflowX);
for (const x of results) console.log(`${x.overflowX > 2 ? "WIDE" : "ok  "} +${x.overflowX}px ${x.route}${x.errors.length ? "  ERR " + x.errors.join(" | ") : ""}`);
