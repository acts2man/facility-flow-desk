// submit-wrap-packet: the REAL handler (supabase/functions/submit-wrap-packet/index.ts) driven end to end against a fake
// Supabase, a fake Storage and a stub fetch. Nothing here sends mail, signs a real URL or touches the network.
//
// What this proves, per login and per input:
//   1. WHO IS REFUSED - no token, the anon key, a publishable key, a forged token, a banned login, an inactive login, a
//      login with no profile, an unreadable or ambiguous role, and every role that cannot open a Submit screen. For each:
//      HTTP 200 + the one refusal body, the service-role client is never created, no document is read or signed, nothing
//      is fetched, no email is sent, nothing is written.
//   2. WHO GETS IN - each of the six allowed roles (and a platform admin with no role row), and that the caller checks all
//      happen before the service-role client exists.
//   3. LEGITIMATE CALLERS SEE NO CHANGE - the same fixture run through live v77 (helpers/submitWrapPacketLiveV77.ts,
//      byte-for-byte the deployed source) and through the new handler gives the same response, the same email sent
//      through Paubox instead of Resend (asProtected() below lists the only differences), the same signing and size-check calls and the same resident
//      stamp - including the encoded-path documents and the "too large to attach" links mode.
//   4. RECIPIENT LIMITS - an override is honoured only when it exactly equals the alias address or the caller's own login
//      email; every other address (a stranger, a domain look-alike, a list, a display-name form) is refused before
//      anything is read, signed or sent.
//   5. URL LIMITS - a document whose file_url is on another host, another project, a non-Storage URL, plain http, or in
//      another bucket is refused before anything is signed, fetched or attached.
//
// NOT proven here: real Auth behaviour (getUser is a stand-in), real Storage, real Paubox, or the deployed bundle.

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  h, resetHarness, fakeFetch, fixtureRows, loginsFor, mailCalls, resendCalls, headCalls, doc, SpyRequest,
  SERVICE_KEY, ANON_KEY, USER, OWN, SUPABASE_URL, RES, ALIAS_EMAIL, ALLOWED_ROLES, REFUSED_ROLES,
} from "./helpers/wrapPacketHarness.ts";
import { NOT_ALLOWED_BODY } from "../wrapPacketAccess.ts";

vi.mock("jsr:@supabase/supabase-js@2", async () => ({ createClient: (await import("./helpers/wrapPacketHarness.ts")).createClient }));

type Handler = (req: Request) => Promise<Response>;
let live: Handler;
let handler: Handler;
const env: Record<string, string> = {
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, SUPABASE_ANON_KEY: ANON_KEY, RESEND_API_KEY: "re_test", PAUBOX_API_KEY: "pb_test",
};

beforeAll(async () => {
  let captured: Handler | null = null;
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (fn: Handler) => { captured = fn; } };
  (globalThis as any).fetch = fakeFetch();
  await import("./helpers/submitWrapPacketLiveV77.ts");
  live = captured!;
  captured = null;
  await import("../../submit-wrap-packet/index.ts");
  handler = captured!;
});
beforeEach(() => { resetHarness(); h.logins = loginsFor(); h.rows = fixtureRows(); });

const call = async (fn: Handler, body: unknown, token?: string | null) => {
  const res = await fn(new SpyRequest("https://x/functions/v1/submit-wrap-packet", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));
  return { res, json: await res.json() };
};
const serviceEvents = () => h.events.filter((e) => e.startsWith("service:") || e === "client:service");
const nothingHappened = () => {
  // The body is not even READ for a refused caller: the gate runs first. (A mutation that read it ahead of the gate left
  // every other assertion here green, so this one is explicit.)
  expect(h.events).not.toContain("body:read");
  expect(serviceEvents()).toEqual([]);
  expect(h.fetches).toEqual([]);
  expect(h.signed).toEqual([]);
  expect(h.writes).toEqual([]);
};
const EXEC = USER("u-executive_director");

describe("the live reference is the deployed source, byte for byte", () => {
  it("helpers/submitWrapPacketLiveV77.ts has the sha256 recorded in commit 1", () => {
    const text = fs.readFileSync(path.join(__dirname, "helpers/submitWrapPacketLiveV77.ts"));
    expect(createHash("sha256").update(text).digest("hex")).toBe("1c58929c010cf8269780fc713b4f12af710f3e53258a480ebbb2f0300eec993f");
  });
});

describe("submit-wrap-packet: who is refused", () => {
  const BODIES = [
    { resident_id: RES },
    { resident_id: RES, recipient_override: "attacker@evil.example" },
    { resident_id: RES, recipient_override: ALIAS_EMAIL },
    { resident_id: "does-not-exist" },        // a refused caller must not learn whether a resident exists
    {},                                       // ... or that resident_id was missing
  ];
  const REFUSED: [string, string | null][] = [
    ["no token", null],
    ["the public anon key", ANON_KEY],
    ["a publishable key", "sb_publishable_abc123"],
    ["a secret-style key", "sb_secret_abc123"],
    ["a malformed token", "not.a.jwt"],
    ["a forged / expired user token", USER("u-forged")],
    ["a token the auth server has never heard of", USER("u-nobody")],
    ["a banned login", USER("u-banned")],
    ["a login whose ban date cannot be read", USER("u-banned-bad-date")],
    ["a login with no profile", USER("u-noprofile")],
    ["an inactive login", USER("u-inactive")],
    ["a login whose role lookup errors", USER("u-asgn-error")],
    ["a login with two assignment rows", USER("u-two-rows")],
    ["a plain user with no role", USER("u-norole")],
    ["a platform admin whose real role is placement_agent", USER("u-padmin-pa")],
    ...REFUSED_ROLES.map((r): [string, string] => [`primary role ${r}`, USER(`u-${r}`)]),
  ];
  for (const [label, token] of REFUSED) {
    it(`${label} → the refusal body at HTTP 200; no service client, read, sign, fetch, write or email`, async () => {
      for (const body of BODIES) {
        resetHarness();
        const { res, json } = await call(handler, body, token);
        expect(res.status).toBe(200);
        expect(json).toEqual(NOT_ALLOWED_BODY);
        nothingHappened();
        expect(mailCalls()).toEqual([]);
      }
    });
  }
  it("every refusal is the SAME body, so a caller learns nothing about which check failed", async () => {
    const seen = new Set<string>();
    for (const [, token] of REFUSED) seen.add(JSON.stringify((await call(handler, { resident_id: RES }, token)).json));
    expect([...seen]).toEqual([JSON.stringify(NOT_ALLOWED_BODY)]);
  });
  it("a refused caller's own client reads nothing but its own profile and role rows", async () => {
    await call(handler, { resident_id: RES }, USER("u-placement_agent"));
    const reads = h.events.filter((e) => e.startsWith("caller:from:"));
    expect(reads.every((e) => e === "caller:from:user_profile" || e === "caller:from:functional_assignment")).toBe(true);
  });
  it("an expired ban no longer blocks a login", async () => {
    expect((await call(handler, { resident_id: RES }, USER("u-ban-expired"))).json.success).toBe(true);
  });
});

describe("submit-wrap-packet: who gets in", () => {
  for (const r of ALLOWED_ROLES) {
    it(`${r} sends the packet`, async () => {
      const { res, json } = await call(handler, { resident_id: RES }, USER(`u-${r}`));
      expect(res.status).toBe(200);
      expect(json).toEqual({ success: true, attachments_count: 6, delivery_mode: "attached", sent_to: ALIAS_EMAIL });
      expect(mailCalls()).toHaveLength(1);
    });
  }
  it("a platform admin with no role row sends the packet (they are app_manager, as the app treats them)", async () => {
    expect((await call(handler, { resident_id: RES }, USER("u-padmin"))).json.success).toBe(true);
  });
  it("every caller check happens before the service-role client exists, and nothing is read before it", async () => {
    await call(handler, { resident_id: RES }, EXEC);
    const i = (e: string) => h.events.indexOf(e);
    expect(i("caller:getUser")).toBeGreaterThan(-1);
    expect(i("caller:from:user_profile")).toBeGreaterThan(i("caller:getUser"));
    expect(i("caller:from:functional_assignment")).toBeGreaterThan(i("caller:from:user_profile"));
    expect(i("client:service")).toBeGreaterThan(i("caller:from:functional_assignment"));
    expect(i("service:from:resident")).toBeGreaterThan(i("client:service"));
    // ... and the request body is read only AFTER the last caller check (it is read once, for an allowed caller)
    expect(h.events.filter((e) => e === "body:read")).toHaveLength(1);
    expect(i("body:read")).toBeGreaterThan(i("caller:from:functional_assignment"));
  });
  it("the caller's own client never signs, writes or reads a document", async () => {
    await call(handler, { resident_id: RES }, EXEC);
    expect(h.events.filter((e) => e.startsWith("caller:")).every((e) =>
      ["caller:getUser", "caller:from:user_profile", "caller:from:functional_assignment"].includes(e))).toBe(true);
  });
});

const normalizeTimestamps = (v: unknown) =>
  JSON.parse(JSON.stringify(v).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<ts>"));

// What v77's Resend email becomes now that the packet only goes out protected: the billing addresses are the protected
// ones (sender, answers, copy, and the line in the text), and the file itself travels instead of a link to fetch it from.
const SECURE_BILLING = "billing@secure.sacseniorcarecrm.com";
const asProtected = (b: any) => ({
  from: b.from.replace(/<[^>]*>/, `<${SECURE_BILLING}>`), to: b.to, cc: b.cc, bcc: [SECURE_BILLING], reply_to: SECURE_BILLING,
  subject: b.subject, text: b.text.replace(/(communications for this resident to: ).*/, `$1${SECURE_BILLING}`),
  attachments: b.attachments?.length ? b.attachments.map((a: any) => ({ filename: a.filename })) : undefined,
});

// Everything a recipient / an operator / MasterCare could observe from one call.
const observe = () => ({
  mail: [...resendCalls().map((c) => asProtected(c.body)), ...mailCalls().map((c) => c.body)],
  heads: headCalls().map((c) => c.url),
  signed: h.signed.map((s) => `${s.bucket}/${s.path}`),
  // the resident stamp and the alert, compared in full except for the wall-clock timestamps (two runs never share a
  // millisecond, and comparing them made this test pass or fail by luck).
  // The ONLY intended difference from live v77 is the change already on main (commit 3): the alert ends
  // "... attached by submitWrapPacket." instead of "... attached." - normalised here, pinned by its own test below.
  writes: normalizeTimestamps(h.writes.map((w) => w.table === "system_alert"
    ? { ...w, payload: { ...w.payload, description: String(w.payload.description).replace(/ by submitWrapPacket\.$/, ".") } }
    : w)),
});

describe("submit-wrap-packet: a legitimate caller sees exactly what live v77 produced", () => {
  const CASES: [string, () => void, Record<string, unknown>][] = [
    ["default recipient (the alias address)", () => {}, { resident_id: RES }],
    ["override equal to the alias address", () => {}, { resident_id: RES, recipient_override: ALIAS_EMAIL }],
    ["packet too large to attach → links in the body", () => { h.contentLength = 50 * 1024 * 1024; }, { resident_id: RES }],
    ["a document's size is unknown → still attached", () => { h.contentLength = null; }, { resident_id: RES }],
    ["no wrap_packet_other supplement", () => { h.rows.resident_document = h.rows.resident_document.filter((d) => d.document_type !== "wrap_packet_other"); }, { resident_id: RES }],
    ["a resident with no facility", () => { h.rows.resident[0].assigned_facility_id = null; }, { resident_id: RES }],
  ];
  for (const role of ALLOWED_ROLES) for (const [label, setup, body] of CASES) {
    it(`${role} · ${label}`, async () => {
      resetHarness(); h.rows = fixtureRows(); setup();
      const before = await call(live, body, "any");
      const beforeObs = observe();

      resetHarness(); h.rows = fixtureRows(); setup();
      const after = await call(handler, body, USER(`u-${role}`));
      expect(after.json).toEqual(before.json);
      expect(observe()).toEqual(beforeObs);
      expect(before.json.success).toBe(true);
    });
  }
  it("the override equal to the caller's own login email is the same mail as the same address on live", async () => {
    const own = "executive_director@example.com";
    const before = await call(live, { resident_id: RES, recipient_override: own }, "any"); const beforeObs = observe();
    resetHarness(); h.rows = fixtureRows();
    const after = await call(handler, { resident_id: RES, recipient_override: own }, EXEC);
    expect(after.json).toEqual(before.json);
    expect(observe()).toEqual(beforeObs);
  });
  it("the failure answers a legitimate caller used to get are unchanged (no recipient on file, no documents, missing resident)", async () => {
    const cases: [string, () => void, Record<string, unknown>][] = [
      ["no recipient on file", () => { h.rows.payer_alias = []; }, { resident_id: RES }],
      ["no documents", () => { h.rows.resident_document = []; }, { resident_id: RES }],
      ["unknown resident", () => {}, { resident_id: "nope" }],
      ["no resident_id", () => {}, {}],
      ["an object that cannot be signed", () => { h.missingObjects.add(`resident-documents/${RES}/lic602.pdf`); }, { resident_id: RES }],
    ];
    for (const [, setup, body] of cases) {
      resetHarness(); h.rows = fixtureRows(); setup();
      const before = await call(live, body, "any"); const beforeObs = observe();
      resetHarness(); h.rows = fixtureRows(); setup();
      const after = await call(handler, body, EXEC);
      expect(after.json).toEqual(before.json);
      expect(observe()).toEqual(beforeObs);
    }
  });
});

describe("submit-wrap-packet: protected or not at all", () => {
  const nothing = () => { expect(h.fetches.filter((f) => f.method === "POST")).toEqual([]); expect(h.writes).toEqual([]); expect(h.signed).toEqual([]); };
  it("never talks to Resend, and refuses a mailbox that cannot take encrypted mail a plain copy", async () => {
    await call(handler, { resident_id: RES }, EXEC);
    expect(resendCalls()).toEqual([]);
    expect(mailCalls()).toHaveLength(1);
    expect(mailCalls()[0].raw.allowNonTLS).toBe(false);
    expect(mailCalls()[0].raw.attachments[0].content).toBe(btoa("%PDF"));
  });
  it("with no Paubox key, or protected sending off or unreadable, nothing is signed, sent or stamped", async () => {
    delete env.PAUBOX_API_KEY;
    try { expect((await call(handler, { resident_id: RES }, EXEC)).json).toEqual({ success: false, error: expect.stringMatching(/not connected yet\. Nothing was sent/) }); nothing(); }
    finally { env.PAUBOX_API_KEY = "pb_test"; }
    for (const rows of [[{ key: "secure_email_mode", value: "off" }], []]) {
      resetHarness(); h.rows = fixtureRows(); h.rows.app_config = rows;
      expect((await call(handler, { resident_id: RES }, EXEC)).json.success).toBe(false);
      nothing();
    }
  });
  it("a refusal says why and stamps nothing; an unclear answer says to check first", async () => {
    for (const [status, text] of [[422, /refused this email \(422\)/], [429, /Today's protected email limit/], [402, /This month's protected email limit/], [500, /did not confirm this email/]] as const) {
      resetHarness(); h.rows = fixtureRows(); h.mailStatus = status;
      const { json } = await call(handler, { resident_id: RES }, EXEC);
      expect(json).toEqual({ success: false, error: expect.stringMatching(text) });
      expect(h.writes).toEqual([]);
    }
  });
});

describe("submit-wrap-packet: the changes already on main that live v77 never received (commit 3)", () => {
  it("submitted_by is stamped on the resident and the alert; with none, it falls back to submitWrapPacket", async () => {
    await call(handler, { resident_id: RES, submitted_by: "Nina Johnson" }, EXEC);
    const stamp = h.writes.find((w) => w.table === "resident")!.payload;
    expect(stamp.wrap_packet_submitted_by).toBe("Nina Johnson");
    expect(h.writes.find((w) => w.table === "system_alert")!.payload.description).toMatch(/ attached by Nina Johnson\.$/);

    resetHarness(); h.rows = fixtureRows();
    await call(handler, { resident_id: RES }, EXEC);
    expect(h.writes.find((w) => w.table === "resident")!.payload.wrap_packet_submitted_by).toBe("submitWrapPacket");
  });
  it("a resident with no care_home row still gets the facility's name and address in the email", async () => {
    h.rows.care_home = [];
    h.rows.facility = [{ id: "fac-1", name: "Oak House (facility row)", address: "9 Elm St", facility_phone: "916-555-0100" }];
    await call(handler, { resident_id: RES }, EXEC);
    const text: string = mailCalls()[0].body.text;
    expect(text).toContain("- Facility: Oak House (facility row)");
    expect(text).toContain("- Address: 9 Elm St");
  });
});

describe("submit-wrap-packet: recipient limits", () => {
  const sent = async (override: string, token = EXEC) => {
    const { json } = await call(handler, { resident_id: RES, recipient_override: override }, token);
    return json;
  };
  const NOT_APPROVED = "That recipient is not approved. Use the MasterCare Long-Term address on file, or your own login email.";

  it("the alias address is accepted in any letter case and with stray spaces, and the CANONICAL address is what is mailed", async () => {
    for (const typed of [ALIAS_EMAIL, "Notification@MasterCarePlan.com", "NOTIFICATION@MASTERCAREPLAN.COM", `  ${ALIAS_EMAIL} `]) {
      resetHarness(); h.rows = fixtureRows();
      const json = await sent(typed);
      expect(json.success).toBe(true);
      expect(mailCalls()[0].body.to).toEqual([ALIAS_EMAIL]);        // not the typed spelling
      expect(json.sent_to).toBe(ALIAS_EMAIL);
      expect(h.writes.find((w) => w.table === "system_alert")!.payload.description).toContain(`emailed to ${ALIAS_EMAIL} with`);
    }
  });
  it("the caller's own login email is accepted (how the owner tests), in any letter case, and mailed as stored on the login", async () => {
    for (const typed of ["executive_director@example.com", "Executive_Director@EXAMPLE.com"]) {
      resetHarness(); h.rows = fixtureRows();
      expect((await sent(typed)).success).toBe(true);
      expect(mailCalls()[0].body.to).toEqual(["executive_director@example.com"]);
    }
  });
  it("the alias is mailed exactly as stored (trimmed), whatever case the typed override used", async () => {
    h.rows.payer_alias[1].wrap_packet_submission_email = "  Notification@MasterCarePlan.com ";
    expect((await sent("notification@mastercareplan.com")).success).toBe(true);
    expect(mailCalls()[0].body.to).toEqual(["Notification@MasterCarePlan.com"]);
  });
  it("a look-alike that only matches after Unicode case-folding is refused (the Kelvin sign U+212A lower-cases to k)", async () => {
    h.rows.payer_alias[1].wrap_packet_submission_email = "kim@mastercareplan.com";
    for (const typed of ["\u212Aim@mastercareplan.com", "\u212AIM@MASTERCAREPLAN.COM", "k\u0131m@mastercareplan.com", "\uFF4Bim@mastercareplan.com"]) {
      resetHarness(); h.rows = fixtureRows(); h.rows.payer_alias[1].wrap_packet_submission_email = "kim@mastercareplan.com";
      const json = await sent(typed);
      expect([typed, json.success]).toEqual([typed, false]);
      expect(mailCalls()).toEqual([]);
    }
    resetHarness(); h.rows = fixtureRows(); h.rows.payer_alias[1].wrap_packet_submission_email = "kim@mastercareplan.com";
    expect((await sent("KIM@MasterCarePlan.com")).success).toBe(true);   // plain ASCII case still folds
    expect(mailCalls()[0].body.to).toEqual(["kim@mastercareplan.com"]);
  });
  const REFUSED = [
    "attacker@evil.example",
    "someone-else@mastercareplan.com",                         // same domain, not the address on file
    "notification@mastercareplan.com.evil.example",            // look-alike suffix
    "xnotification@mastercareplan.com",
    "notification@mastercareplan.co",
    `${ALIAS_EMAIL}, attacker@evil.example`,                   // a list
    `${ALIAS_EMAIL};attacker@evil.example`,
    `${ALIAS_EMAIL} attacker@evil.example`,
    `MasterCare <${ALIAS_EMAIL}>`,                             // display-name form
    `<${ALIAS_EMAIL}>`,
    "executive_director@example.com.evil.example",
    "other_login@example.com",                                 // another staff member's address, not the caller's own
    "@",
    "no-at-sign",
  ];
  for (const typed of REFUSED) {
    it(`refuses ${JSON.stringify(typed)} before anything is signed, fetched, sent or written`, async () => {
      const json = await sent(typed);
      expect(json).toEqual({ success: false, error: NOT_APPROVED });
      expect(h.signed).toEqual([]);
      expect(h.fetches).toEqual([]);
      expect(h.writes).toEqual([]);
    });
  }
  it("a caller cannot send to another staff member's login email either", async () => {
    expect((await sent("office_manager@example.com")).success).toBe(false);
  });
  it("with no alias address on file, only the caller's own email is accepted as an override", async () => {
    h.rows.payer_alias = [{ id: "pa-2", canonical: "mastercare_long_term", alias: "MasterCare Long-Term", wrap_packet_submission_email: null }];
    expect((await sent(ALIAS_EMAIL)).success).toBe(false);
    expect((await sent("executive_director@example.com")).success).toBe(true);
  });
  it("no override: the alias address is used as before, with no recipient check", async () => {
    const { json } = await call(handler, { resident_id: RES }, EXEC);
    expect(json.sent_to).toBe(ALIAS_EMAIL);
  });
  it("the BCC and Reply-To are the protected billing address, whoever the recipient is", async () => {
    await sent("executive_director@example.com");
    const body = mailCalls()[0].body;
    expect(body.bcc).toEqual([SECURE_BILLING]);
    expect(body.reply_to).toBe(SECURE_BILLING);
  });
});

describe("submit-wrap-packet: it only signs, fetches and attaches this project's own wrap-packet files", () => {
  const withUrl = (url: string, type = "wrap_packet_other") => {
    h.rows.resident_document = [doc("lic_602", "LIC 602", `${RES}/lic602.pdf`), { ...doc(type, "Planted", "x.pdf"), file_url: url }];
  };
  const CANT_PREPARE = "Could not prepare a document (Planted). Re-upload it and try again.";
  const BAD: [string, string][] = [
    ["another host", "https://evil.example/storage/v1/object/public/resident-documents/x.pdf"],
    ["not a Storage URL at all", "https://evil.example/x.pdf"],
    ["a look-alike host", "https://own.supabase.co.evil.example/storage/v1/object/public/resident-documents/x.pdf"],
    ["a userinfo trick (the real host is evil.example)", "https://own.supabase.co@evil.example/storage/v1/object/public/resident-documents/x.pdf"],
    ["the retired project", "https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/public/resident-documents/x.pdf"],
    ["plain http on our own host", "http://own.supabase.co/storage/v1/object/public/resident-documents/x.pdf"],
    ["a bucket that is not a wrap-packet bucket (billing)", `${OWN}/storage/v1/object/public/billing-documents/x.pdf`],
    ["a private bucket (legal)", `${OWN}/storage/v1/object/public/legal-documents/x.pdf`],
    ["a bucket reached through sign/", `${OWN}/storage/v1/object/sign/insurance-check-proofs/x.pdf?token=t`],
    ["the marker hidden in the query string", "https://evil.example/x.pdf?u=/storage/v1/object/public/resident-documents/x.pdf"],
    ["a data: URL", "data:application/pdf;base64,AAAA"],
    ["a bare path", "resident-documents/x.pdf"],
    ["a bucket with no object", `${OWN}/storage/v1/object/public/resident-documents`],
  ];
  for (const [label, url] of BAD) {
    it(`refuses a file_url on ${label}: the same "Could not prepare a document" answer, nothing signed, fetched or sent`, async () => {
      withUrl(url);
      const { json } = await call(handler, { resident_id: RES }, EXEC);
      expect(json).toEqual({ success: false, error: CANT_PREPARE });
      expect(h.fetches).toEqual([]);
      expect(mailCalls()).toEqual([]);
      expect(h.writes).toEqual([]);
      expect(h.signed.filter((s) => s.path.includes("x.pdf"))).toEqual([]);
    });
  }
  it("the wrap-packet types are signed from their own bucket, and a standard type in the other bucket works too", async () => {
    await call(handler, { resident_id: RES }, EXEC);
    expect(h.signed.map((s) => s.bucket).sort()).toEqual(
      ["discharge-paperwork", "resident-documents", "resident-documents", "resident-documents", "resident-documents", "resident-documents"]);
  });
  it("a Storage answer that points at another host is not fetched or attached", async () => {
    h.signedHost = "evil.example";
    const { json } = await call(handler, { resident_id: RES }, EXEC);
    expect(json.success).toBe(false);
    expect(h.fetches).toEqual([]);
  });
  it("a Storage answer that is not a sign/ link is not fetched or attached", async () => {
    h.signedKind = "public";
    const { json } = await call(handler, { resident_id: RES }, EXEC);
    expect(json.success).toBe(false);
    expect(h.fetches).toEqual([]);
  });
  it("an object that cannot be signed gives the usual error and no size check", async () => {
    h.missingObjects.add(`resident-documents/${RES}/lic602.pdf`);
    const { json } = await call(handler, { resident_id: RES }, EXEC);
    expect(json.success).toBe(false);
    expect(headCalls()).toEqual([]);
  });
  it("every URL the function checks or downloads is a sign/ link on our own host", async () => {
    await call(handler, { resident_id: RES }, EXEC);
    const urls = h.fetches.filter((f) => f.method !== "POST").map((f) => f.url);
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) {
      const p = new URL(u);
      expect(p.host).toBe(new URL(OWN).host);
      expect(p.pathname.startsWith("/storage/v1/object/sign/")).toBe(true);
    }
  });
  it("the links-in-the-body fallback only ever lists our own sign/ links", async () => {
    h.contentLength = 60 * 1024 * 1024;
    await call(handler, { resident_id: RES }, EXEC);
    const text: string = mailCalls()[0].body.text;
    const links = text.match(/https?:\/\/\S+/g) || [];
    expect(links.length).toBe(6);
    for (const l of links) expect(new URL(l).host).toBe(new URL(OWN).host);
  });
});
