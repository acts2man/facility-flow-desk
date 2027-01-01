// submit-wrap-packet: break each guard on purpose and prove a test notices.
//
// For every guard below, a COPY of the real code (index.ts + the three shared modules) is written to a temp folder with
// exactly one line changed to disable that guard. The same attack is then run twice:
//   - against the real code  → it must be BLOCKED (nothing leaks);
//   - against the broken copy → it must GET THROUGH (proving the attack is real, and that the scenario would turn red
//     the day someone removes or weakens the guard).
// The replacement is asserted to match exactly once, so a refactor that renames a line fails loudly instead of leaving a
// mutation that silently does nothing.
//
// Guards that are redundant with the auth server (the cheap "is this a user token" pre-check) are covered by unit tests
// in wrapPacketAccess.test.ts instead: breaking one alone is not exploitable while the other still holds.

import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  h, resetHarness, fakeFetch, fixtureRows, loginsFor, mailCalls, doc, SpyRequest,
  SERVICE_KEY, ANON_KEY, USER, OWN, SUPABASE_URL, RES, ALIAS_EMAIL,
} from "./helpers/wrapPacketHarness.ts";

vi.mock("jsr:@supabase/supabase-js@2", async () => ({ createClient: (await import("./helpers/wrapPacketHarness.ts")).createClient }));

type Handler = (req: Request) => Promise<Response>;
const FUNCTIONS = path.resolve(__dirname, "../..");
const FILES = [
  "submit-wrap-packet/index.ts",
  "_shared/wrapPacketAccess.ts",
  "_shared/wrapPacketGuards.ts",
  "_shared/triageAccess.ts",
  "_shared/pauboxMail.ts",
  "_shared/pauboxSend.ts",
];
const env: Record<string, string> = {
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, SUPABASE_ANON_KEY: ANON_KEY, PAUBOX_API_KEY: "pb_test",
};
const made: string[] = [];
afterAll(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

type Mutation = { file: string; find: string; replace: string };
async function load(mutation?: Mutation): Promise<Handler> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wrap-mut-"));
  made.push(dir);
  for (const f of FILES) {
    let text = fs.readFileSync(path.join(FUNCTIONS, f), "utf8");
    if (mutation && mutation.file === f) {
      const n = text.split(mutation.find).length - 1;
      expect(n, `mutation target must match exactly once in ${f}: ${mutation.find}`).toBe(1);
      text = text.replace(mutation.find, mutation.replace);
    }
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  let captured: Handler | null = null;
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (fn: Handler) => { captured = fn; } };
  (globalThis as any).fetch = fakeFetch();
  await import(/* @vite-ignore */ path.join(dir, "submit-wrap-packet/index.ts"));
  return captured!;
}

const run = async (handler: Handler, body: unknown, token: string | null) => {
  const res = await handler(new SpyRequest("https://x/functions/v1/submit-wrap-packet", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));
  return res.json();
};
const EXEC = USER("u-executive_director");
const mailTo = () => mailCalls().flatMap((c) => c.body.to as string[]);
const touched = (host: string) => h.fetches.some((f) => f.url.includes(host) || JSON.stringify(f.body ?? "").includes(host));
const plant = (url: string) => { h.rows.resident_document = [doc("lic_602", "LIC 602", `${RES}/lic602.pdf`), { ...doc("wrap_packet_other", "Planted", "x.pdf"), file_url: url }]; };

// An attack returns true when it GOT THROUGH.
const ATTACKS: Record<string, (handler: Handler) => Promise<boolean>> = {
  "the request body is read for a caller who is refused": async (hd) => { await run(hd, { resident_id: RES }, ANON_KEY); return h.events.includes("body:read"); },
  "the anon key sends a packet": async (hd) => { await run(hd, { resident_id: RES }, ANON_KEY); return mailCalls().length > 0; },
  "a compliance manager (Team Lead) sends a packet": async (hd) => { await run(hd, { resident_id: RES }, USER("u-compliance_manager")); return mailCalls().length > 0; },
  "a placement agent sends a packet": async (hd) => { await run(hd, { resident_id: RES }, USER("u-placement_agent")); return mailCalls().length > 0; },
  "an inactive login sends a packet": async (hd) => { await run(hd, { resident_id: RES }, USER("u-inactive")); return mailCalls().length > 0; },
  "a banned login sends a packet": async (hd) => { await run(hd, { resident_id: RES }, USER("u-banned")); return mailCalls().length > 0; },
  "a login with two role rows sends a packet": async (hd) => { await run(hd, { resident_id: RES }, USER("u-two-rows")); return mailCalls().length > 0; },
  "a stranger's address receives the packet": async (hd) => { await run(hd, { resident_id: RES, recipient_override: "attacker@evil.example" }, EXEC); return mailTo().includes("attacker@evil.example"); },
  "a non-canonical spelling of the alias is what gets mailed": async (hd) => { await run(hd, { resident_id: RES, recipient_override: "NOTIFICATION@MASTERCAREPLAN.COM" }, EXEC); return mailTo().includes("NOTIFICATION@MASTERCAREPLAN.COM"); },
  "a Unicode look-alike of the alias address receives the packet": async (hd) => { h.rows.payer_alias[1].wrap_packet_submission_email = "kim@mastercareplan.com"; await run(hd, { resident_id: RES, recipient_override: "\u212Aim@mastercareplan.com" }, EXEC); return mailCalls().length > 0; },
  "an address on the alias's domain receives the packet": async (hd) => { await run(hd, { resident_id: RES, recipient_override: "someone-else@mastercareplan.com" }, EXEC); return mailTo().includes("someone-else@mastercareplan.com"); },
  "a non-Storage file_url is fetched and attached": async (hd) => { plant("https://evil.example/x.pdf"); await run(hd, { resident_id: RES }, EXEC); return touched("evil.example"); },
  "an evil host's Storage-shaped file_url is signed from our bucket": async (hd) => { plant("https://evil.example/storage/v1/object/public/resident-documents/x.pdf"); await run(hd, { resident_id: RES }, EXEC); return h.signed.some((s) => s.path === "x.pdf"); },
  "a plain-http file_url is signed": async (hd) => { plant("http://own.supabase.co/storage/v1/object/public/resident-documents/x.pdf"); await run(hd, { resident_id: RES }, EXEC); return h.signed.some((s) => s.path === "x.pdf"); },
  "a file in a non-wrap-packet bucket is signed and mailed": async (hd) => { plant(`${OWN}/storage/v1/object/public/legal-documents/x.pdf`); await run(hd, { resident_id: RES }, EXEC); return h.signed.some((s) => s.bucket === "legal-documents"); },
  "a signed link on another host is fetched and attached": async (hd) => { h.signedHost = "evil.example"; await run(hd, { resident_id: RES }, EXEC); return touched("evil.example"); },
  "a non-sign Storage link is fetched and attached": async (hd) => { h.signedKind = "public"; await run(hd, { resident_id: RES }, EXEC); return mailCalls().length > 0; },
};

const GATE_LINE = "const access = await authorizeWrapPacketCaller({";
const MUTATIONS: { guard: string; attack: keyof typeof ATTACKS; m: Mutation }[] = [
  // The body must not be touched until the gate has passed. Every way of reading it is tried (json, a clone's json, a
  // clone's text, the body stream): a spy that saw only json() would miss the others.
  ...[
    ["req.json()", "await req.json().catch(() => ({}));"],
    ["req.clone().json()", "await req.clone().json().catch(() => ({}));"],
    ["req.clone().text()", "await req.clone().text();"],
    ["the req.body stream", "void req.body;"],
  ].map(([how, line]) => ({
    guard: `the body is read (${how}) ahead of the gate`,
    attack: "the request body is read for a caller who is refused" as const,
    m: { file: "submit-wrap-packet/index.ts", find: GATE_LINE, replace: `${line}\n  ${GATE_LINE}` },
  })),
  { guard: "the caller check is skipped", attack: "the anon key sends a packet",
    m: { file: "submit-wrap-packet/index.ts", find: "if (!access.ok) {", replace: "if (false as boolean) {" } },
  { guard: "the role list is not consulted", attack: "a placement agent sends a packet",
    m: { file: "_shared/wrapPacketAccess.ts", find: 'if (!(args.roles ?? WRAP_PACKET_ROLES).includes(role)) return { ok: false, reason: "role_not_allowed" };', replace: "" } },
  { guard: "compliance_manager is put back on the role list", attack: "a compliance manager (Team Lead) sends a packet",
    m: { file: "_shared/wrapPacketAccess.ts", find: '  "office_manager",\n', replace: '  "office_manager",\n  "compliance_manager",\n' } },
  { guard: "an inactive profile is allowed", attack: "an inactive login sends a packet",
    m: { file: "_shared/wrapPacketAccess.ts", find: 'if (profile!.is_active !== true) return { ok: false, reason: "profile_inactive" };', replace: "" } },
  { guard: "a ban is ignored", attack: "a banned login sends a packet",
    m: { file: "_shared/wrapPacketAccess.ts", find: "if (banned) {", replace: "if (false as boolean) {" } },
  { guard: "two role rows are tolerated", attack: "a login with two role rows sends a packet",
    m: { file: "_shared/wrapPacketAccess.ts", find: 'if (rows.length > 1) return { ok: false, reason: "ambiguous_assignment" };', replace: "" } },
  { guard: "the recipient check is skipped", attack: "a stranger's address receives the packet",
    m: { file: "submit-wrap-packet/index.ts", find: "const approved = approvedRecipient(recipientOverride, aliasEmail, access.email);", replace: "const approved: string | null = recipientOverride;" } },
  { guard: "the typed spelling is mailed instead of the canonical address", attack: "a non-canonical spelling of the alias is what gets mailed",
    m: { file: "submit-wrap-packet/index.ts", find: "recipient = approved;", replace: "recipient = recipientOverride;" } },
  { guard: "case folding goes back to Unicode toLowerCase()", attack: "a Unicode look-alike of the alias address receives the packet",
    m: { file: "_shared/wrapPacketGuards.ts", find: "const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());", replace: "const asciiLower = (s: string): string => s.toLowerCase();" } },
  { guard: "the recipient match is loosened to the domain", attack: "an address on the alias's domain receives the packet",
    m: { file: "_shared/wrapPacketGuards.ts", find: "if (canonical && asciiLower(canonical) === typed) return canonical;", replace: 'if (canonical && canonical.split("@")[1].toLowerCase() === typed.split("@")[1]) return String(recipient).trim();' } },
  { guard: "a non-Storage file_url falls back to the raw URL (the old behaviour)", attack: "a non-Storage file_url is fetched and attached",
    m: { file: "submit-wrap-packet/index.ts", find: "if (!parsed) return null;", replace: "if (!parsed) return fileUrl || null;" } },
  { guard: "the file_url host is not checked", attack: "an evil host's Storage-shaped file_url is signed from our bucket",
    m: { file: "_shared/wrapPacketGuards.ts", find: 'if (u.protocol !== "https:" || u.host !== ownHost) return null;', replace: 'if (u.protocol !== "https:") return null;' } },
  { guard: "the file_url scheme is not checked", attack: "a plain-http file_url is signed",
    m: { file: "_shared/wrapPacketGuards.ts", find: 'if (u.protocol !== "https:" || u.host !== ownHost) return null;', replace: "if (u.host !== ownHost) return null;" } },
  { guard: "the bucket list is not consulted", attack: "a file in a non-wrap-packet bucket is signed and mailed",
    m: { file: "_shared/wrapPacketGuards.ts", find: "if (!WRAP_PACKET_BUCKETS.includes(bucket)) return null;", replace: "" } },
  { guard: "the signed link's host is not checked", attack: "a signed link on another host is fetched and attached",
    m: { file: "submit-wrap-packet/index.ts", find: "return isOwnSignedUrl(signed, ownHost) ? signed : null;", replace: "return signed;" } },
  { guard: "the signed link's /sign/ path is not checked", attack: "a non-sign Storage link is fetched and attached",
    m: { file: "_shared/wrapPacketGuards.ts", find: ' && u.pathname.startsWith("/storage/v1/object/sign/")', replace: "" } },
];

let real: Handler;
beforeEach(() => { resetHarness(); h.logins = loginsFor(); h.rows = fixtureRows(); });

describe("every guard has a test that fails when it is broken", () => {
  it("loads the real code", async () => { real = await load(); expect(typeof real).toBe("function"); });

  for (const { guard, attack, m } of MUTATIONS) {
    it(`${guard}: "${attack}" is blocked by the real code and gets through when the guard is removed`, async () => {
      real = await load();
      const blocked = await ATTACKS[attack](real);
      expect(blocked, "the attack must be blocked by the real code").toBe(false);

      resetHarness(); h.logins = loginsFor(); h.rows = fixtureRows();
      const broken = await load(m);
      const leaked = await ATTACKS[attack](broken);
      expect(leaked, "the attack must succeed once the guard is removed, or the scenario proves nothing").toBe(true);
    });
  }

  it("the control: with NO mutation every attack is blocked", async () => {
    for (const name of Object.keys(ATTACKS)) {
      resetHarness(); h.logins = loginsFor(); h.rows = fixtureRows();
      expect(await ATTACKS[name](await load()), name).toBe(false);
    }
  });
  it("sanity: the same scenarios used by the mutations do work for a legitimate caller (so 'blocked' is not just 'broken')", async () => {
    const hd = await load();
    const json = await run(hd, { resident_id: RES, recipient_override: ALIAS_EMAIL }, EXEC);
    expect(json.success).toBe(true);
  });
});
