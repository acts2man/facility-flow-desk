// The in-app assistant's knowledge file is GENERATED from the app's own rules, so it cannot drift:
//   * which screens each role can open  <- canAccess() in permissions.js, run for every role x every sidebar screen
//   * what the screens are called       <- navConfig.js
//   * how-to steps                      <- docs/assistant/HOW_TO_GUIDES.md
//   * how the CRM works                 <- docs/CRM_MAP.md (sections 4, 5, 6, 8), each piece tagged with the screen whose access
//                                          is needed to be told it (CRM_MAP_GATES below; anything unlisted is leadership-only)
// Output: supabase/functions/_shared/helpKnowledge.generated.ts (committed, imported by the ai-help-assistant edge function).
// This test fails when the committed file is out of date. Regenerate with:
//   UPDATE_HELP_KNOWLEDGE=1 npx vitest run src/lib/__tests__/helpAssistantKnowledge.test.js
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ROLE_PERMISSIONS, ROLE_LABELS, canAccess, hasFullNavAccess,
} from "@/lib/permissions";
import {
  ALL_NAV_ITEMS, SECURITY_NAV_ITEMS, IT_COMMUNICATIONS_NAV_ITEMS,
} from "@/lib/navConfig";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "supabase/functions/_shared/helpKnowledge.generated.ts");

const ADMIN_NO_ROLE = "__admin_no_role";
const NO_ROLE = "__no_role";
const EXEC = "exec";
const ANY = "any";

// section / table-row heading -> the screen whose access is needed. First match wins. Anything unmatched = leadership only (EXEC).
const CRM_MAP_GATES = [
  [/^6\.1a?\b/, "/pipeline"],
  [/^6\.2\b/, "/billing-profiles"],
  [/^6\.3\b/, "/billing-profiles"],
  [/^6\.4\b/, "/transactions"],
  [/^6\.5\b/, "/payout-runs"],
  [/^6\.6\b/, ANY],
  [/^6\.7\b/, "/communications"],
  [/^6\.8\b/, "/ai-developer"],
  [/^6\.9\b/, "/facilities"],
  [/^6\.10\b/, "/security-policies"],
];

// Database function and table names (snake_case) mean nothing to staff and would make repo-wide "who calls this function" scans of
// supabase/functions match this generated file, so they are written as plain words.
const plainWords = (s) => s.replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, (m) => m.replace(/_/g, " "));
const noTroy = (s) => s.replace(/Troy Johnson|Troy's|Troy/g, (m) => (m === "Troy's" ? "Leadership's" : "Leadership"));

function screens() {
  const seen = new Map();
  const add = (label, group, p) => {
    const clean = String(p).split("?")[0];
    if (!clean.startsWith("/")) return;
    if (!seen.has(clean)) seen.set(clean, { path: clean, label, group: group || "Top" });
  };
  for (const i of [...ALL_NAV_ITEMS, ...SECURITY_NAV_ITEMS, ...IT_COMMUNICATIONS_NAV_ITEMS]) add(i.label, i.group, i.path);
  add("My Homes (care home page)", "Facilities", "/care-home");
  // shown by Layout.jsx outside the nav lists
  add("Security Policies", "Security", "/security-policies");
  add("Access Reviews", "Security", "/access-reviews");
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function parseGuides(md) {
  const parts = md.split(/\n## /).slice(1);
  return parts.map((blk) => {
    const lines = blk.split("\n");
    const title = lines[0].trim();
    const gate = (lines.find((l) => l.startsWith("Gate:")) || "Gate: any").replace("Gate:", "").trim();
    const kw = (lines.find((l) => l.startsWith("Keywords:")) || "").replace("Keywords:", "").trim();
    const body = lines.filter((l) => !l.startsWith("Gate:") && !l.startsWith("Keywords:")).slice(1).join("\n").trim();
    return { id: "g:" + title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), title, gate, keywords: kw, body, source: "how-to" };
  });
}

function sectionOf(md, startRe, endRe) {
  const lines = md.split("\n");
  const s = lines.findIndex((l) => startRe.test(l));
  let e = lines.findIndex((l, i) => i > s && endRe.test(l));
  if (e < 0) e = lines.length;
  return lines.slice(s, e);
}

const MAXCHUNK = 4500;
function pushChunks(out, title, gate, text, keywords = "") {
  const paras = text.split(/\n\s*\n/);
  let cur = "", n = 0;
  const flush = () => {
    if (!cur.trim()) return;
    n += 1;
    out.push({ id: `m:${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}:${n}`, title: n > 1 ? `${title} (part ${n})` : title, gate, keywords, body: cur.trim(), source: "crm-map" });
    cur = "";
  };
  for (const p of paras) {
    if ((cur + "\n\n" + p).length > MAXCHUNK) flush();
    cur += (cur ? "\n\n" : "") + p;
  }
  flush();
}

function mapChunks(md, screenPaths) {
  const out = [];
  const known = new Set(screenPaths);
  const wanted = (n) => ({ 4: /^## 4\./, 5: /^## 5\./, 6: /^## 6\./, 8: /^## 8\./ }[n]);
  for (const n of [4, 5, 6, 8]) {
    const lines = sectionOf(md, wanted(n), /^## \d+\./);
    if (n === 4) {
      // table rows are gated by their first route; prose paragraphs are leadership-only
      const rows = lines.filter((l) => /^\|[^|]+\|[^|]+\|/.test(l) && !/^\|\s*(Group|---)/.test(l));
      for (const r of rows) {
        const cells = r.split("|").map((c) => c.trim());
        const first = (cells[2].match(/`(\/[^`?\s]*)/) || [])[1];
        const gate = first === "/" ? ANY : known.has(first) ? first : EXEC;
        pushChunks(out, `Module: ${cells[1]}`, gate, `${cells[1]}: ${cells[2]} - ${cells[3]}`);
      }
      const prose = lines.filter((l) => !l.startsWith("|") && !/^#{2,4} /.test(l)).join("\n");
      pushChunks(out, "CRM modules notes", EXEC, prose);
      continue;
    }
    if (n === 6) {
      let cur = null; let buf = [];
      const close = () => { if (cur) { const code = cur.match(/^###\s+(\d+(?:\.\d+)?a?)/)?.[1] || ""; const gate = (CRM_MAP_GATES.find(([re]) => re.test(code)) || [null, EXEC])[1]; pushChunks(out, cur.replace(/^#+\s*/, ""), gate, buf.join("\n")); } };
      for (const l of lines) {
        if (/^### /.test(l)) { close(); cur = l; buf = []; } else buf.push(l);
      }
      close();
      continue;
    }
    pushChunks(out, lines[0].replace(/^#+\s*/, ""), EXEC, lines.slice(1).join("\n"));
  }
  return out;
}

export function buildHelpKnowledge() {
  const scr = screens();
  const rolesList = [...Object.keys(ROLE_PERMISSIONS), ADMIN_NO_ROLE, NO_ROLE];
  const access = {};
  for (const r of rolesList) {
    const fr = r === ADMIN_NO_ROLE || r === NO_ROLE ? null : r;
    const pr = r === ADMIN_NO_ROLE ? "admin" : "user";
    access[r] = scr.map((s, i) => (canAccess(fr, pr, s.path, [], []) ? i : -1)).filter((i) => i >= 0);
  }
  const fullNav = rolesList.filter((r) => hasFullNavAccess(r === ADMIN_NO_ROLE || r === NO_ROLE ? null : r, r === ADMIN_NO_ROLE ? "admin" : "user"));
  const roleLabels = {};
  for (const r of Object.keys(ROLE_PERMISSIONS)) roleLabels[r] = ROLE_LABELS[r] || r;
  const how = parseGuides(fs.readFileSync(path.join(ROOT, "docs/assistant/HOW_TO_GUIDES.md"), "utf8"));
  const map = mapChunks(fs.readFileSync(path.join(ROOT, "docs/CRM_MAP.md"), "utf8"), scr.map((s) => s.path));
  const guides = [...how, ...map].map((g) => ({ ...g, title: plainWords(noTroy(g.title)), body: plainWords(noTroy(g.body)), keywords: plainWords(noTroy(g.keywords)) }));
  return { scr, access, fullNav, roleLabels, guides };
}

// One entry per line, and each guide body one source line per line, so two pull requests that change different parts of
// docs/CRM_MAP.md or the how-to file change different lines here and git merges them without a conflict (the whole list used to
// sit on one 300 KB line, so every pair of such pull requests conflicted). The values are exactly what JSON.stringify gave before.
export function renderHelpKnowledge(k) {
  const j = (v) => JSON.stringify(v);
  const list = (arr, one = j) => (arr.length ? `[\n${arr.map(one).join(",\n")},\n]` : "[]");
  const obj = (o) => {
    const keys = Object.keys(o);
    return keys.length ? `{\n${keys.map((key) => `${j(key)}: ${j(o[key])}`).join(",\n")},\n}` : "{}";
  };
  const guide = (g) => {
    const { body, ...rest } = g;
    const head = j(rest).slice(1, -1);
    const paras = String(body).split("\n");
    return paras.length > 1
      ? `{${head},"body":[\n${paras.map(j).join(",\n")},\n].join("\\n")}`
      : `{${head},"body":${j(body)}}`;
  };
  return [
    "// GENERATED by src/lib/__tests__/helpAssistantKnowledge.test.js - do not edit by hand.",
    "// Regenerate: UPDATE_HELP_KNOWLEDGE=1 npx vitest run src/lib/__tests__/helpAssistantKnowledge.test.js",
    "// On a merge conflict in this file: take either side, then regenerate with the command above.",
    "export type Screen = { path: string; label: string; group: string };",
    "export type Guide = { id: string; title: string; gate: string; keywords: string; body: string; source: string };",
    `export const SCREENS: Screen[] = ${list(k.scr)};`,
    `export const ACCESS: Record<string, number[]> = ${obj(k.access)};`,
    `export const FULL_NAV_ROLES: string[] = ${j(k.fullNav)};`,
    `export const ROLE_LABELS: Record<string, string> = ${obj(k.roleLabels)};`,
    `export const GUIDES: Guide[] = ${list(k.guides, guide)};`,
    "",
  ].join("\n");
}

describe("assistant knowledge file", () => {
  const k = buildHelpKnowledge();
  const text = renderHelpKnowledge(k);

  it("is up to date (UPDATE_HELP_KNOWLEDGE=1 regenerates it)", () => {
    if (process.env.UPDATE_HELP_KNOWLEDGE) fs.writeFileSync(OUT, text);
    expect(fs.existsSync(OUT), "generated file missing").toBe(true);
    expect(fs.readFileSync(OUT, "utf8") === text, "run UPDATE_HELP_KNOWLEDGE=1 npx vitest run src/lib/__tests__/helpAssistantKnowledge.test.js").toBe(true);
  });

  it("every guide gate is any, exec, or a real sidebar screen", () => {
    const paths = new Set(k.scr.map((s) => s.path));
    for (const g of k.guides) expect(g.gate === ANY || g.gate === EXEC || paths.has(g.gate), `${g.id} gate ${g.gate}`).toBe(true);
  });

  it("never contains the leader's name", () => {
    expect(/\bTroy\b/.test(text)).toBe(false);
  });

  it("a caregiver cannot open pay or money screens; leadership can", () => {
    const idx = (p) => k.scr.findIndex((s) => s.path === p);
    for (const p of ["/payout-preview", "/payout-runs", "/payroll-dashboard", "/transactions", "/staff", "/user-management"]) {
      expect(idx(p), p).toBeGreaterThanOrEqual(0);
      expect(k.access.caregiver.includes(idx(p)), `caregiver ${p}`).toBe(false);
      expect(k.access.executive_director.includes(idx(p)), `exec ${p}`).toBe(true);
    }
  });

  it("the guide set is non-trivial", () => {
    expect(k.guides.filter((g) => g.source === "how-to").length).toBeGreaterThan(25);
    expect(k.guides.filter((g) => g.source === "crm-map").length).toBeGreaterThan(20);
  });
});
