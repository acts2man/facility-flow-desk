// mc-referral-send: the REAL handler (supabase/functions/mc-referral-send/index.ts) driven end to end against a fake
// Supabase, a fake Storage and a stub fetch. Nothing here sends mail, signs a real URL or touches the network.
//
// PROVEN HERE (the PR's "Proven when" list, minus the parts only a database can show - those are in
// supabase/tests/mc_lt_referral_send/01_rollback_test.sql):
//   1. WHO IS REFUSED - no token, the anon key, and every primary role outside the five track roles (accounting_manager,
//      compliance_manager, home_director, caregiver ...): the one refusal body at HTTP 200, the body is never read, the
//      service-role client is never created, nothing is sent or recorded.
//   2. WHO GETS IN - placement_agent, resident_services_coordinator, executive_director, app_manager, office_manager.
//   3. A NON-MC-LT LEAD cannot be sent.
//   4. THE RECIPIENT IS NOT A PARAMETER - To is the payer alias address and CC the two inbox addresses whatever the request
//      says; a live send is refused until the owner switches live sending on.
//   5. TEST MODE - owner only; goes to the owner's own login email and nowhere else (no CC, not the alias address), and
//      is recorded as a test.
//   6. ORDER - the database dry run happens BEFORE Resend and the real record AFTER; a refused dry run sends nothing.
//   7. RESEND needs an explicit confirmation; stage, document, size and note limits refuse before anything is sent.
//
// NOT proven here: real Auth, real Storage, real Resend, the deployed bundle, the SQL itself.

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import {
  h, resetHarness, fakeFetch, loginsFor, resendCalls, SpyRequest,
  SERVICE_KEY, ANON_KEY, USER, OWN, SUPABASE_URL, ALIAS_EMAIL,
} from "./helpers/wrapPacketHarness.ts";
import {
  OWNER_USER_ID, REFERRAL_CC, REFERRAL_REPLY_TO, NOT_OWN_DOCUMENT_MESSAGE, SEND_IN_PROGRESS_MESSAGE,
  SEND_ID_MISSING_MESSAGE, SEND_LOCK_UNAVAILABLE_MESSAGE, sendIdempotencyKey,
} from "../mcReferralSend.ts";

const rpcState = vi.hoisted(() => ({
  calls: [] as { name: string; args: any; sentBefore: number }[],
  dryError: null as null | { message: string },
  realError: null as null | { message: string },
  sentCount: () => 0,
  // the per-lead send lock, as the database holds it: one live row per lead, taken atomically
  locks: new Map<string, string>(),                       // lead id -> send group that holds it
  lockCalls: [] as { name: string; args: any }[],
  lockError: null as null | { message: string },
  lockExpired: false,                                      // when true a held lock counts as expired (takeover)
  throwOn: null as null | string,                          // makes that rpc THROW (an unexpected failure)
}));

vi.mock("jsr:@supabase/supabase-js@2", async () => {
  const hh = await import("./helpers/wrapPacketHarness.ts");
  return {
    createClient: (url: string, key: string, opts: any) => ({
      ...hh.createClient(url, key, opts),
      rpc: async (name: string, args: any) => {
        if (rpcState.throwOn === name) throw new Error("unexpected failure");
        if (name === "mc_lt_send_lock_acquire" || name === "mc_lt_send_lock_release") {
          rpcState.lockCalls.push({ name, args });
          if (rpcState.lockError) return { data: null, error: rpcState.lockError };
          if (name === "mc_lt_send_lock_acquire") {
            const held = rpcState.locks.get(args.p_lead_id);
            if (held && !rpcState.lockExpired) return { data: { ok: true, acquired: false }, error: null };
            rpcState.locks.set(args.p_lead_id, args.p_send_group);        // synchronous check-and-set: atomic like the SQL
            return { data: { ok: true, acquired: true }, error: null };
          }
          const holder = rpcState.locks.get(args.p_lead_id);
          const released = holder === args.p_send_group;
          if (released) rpcState.locks.delete(args.p_lead_id);
          return { data: { ok: true, released }, error: null };
        }
        rpcState.calls.push({ name, args, sentBefore: hh.resendCalls().length });
        const err = args.p_dry_run ? rpcState.dryError : rpcState.realError;
        if (err) return { data: null, error: err };
        return { data: args.p_dry_run ? { ok: true, dry_run: true } : { ok: true, log_id: "log-1", stamped: true }, error: null };
      },
    }),
  };
});

// A fake Resend that follows Resend's documented Idempotency-Key rules (resend.com/docs/dashboard/emails/idempotency-keys):
//   - the first request with a key is delivered and stored;
//   - the same key with the same body replays the stored answer (nothing new is delivered);
//   - the same key with a CHANGED body -> 409 invalid_idempotent_request;
//   - a request that fails is not stored.
// `varyTokens` makes every attempt's signed attachment link differ, as it does live (Storage signs a fresh link each time).
const resend = (() => {
  const base = fakeFetch();
  const st = {
    delivered: [] as { id: string; key: string | null; body: any }[],
    byKey: new Map<string, { id: string; payload: string }>(),
    headers: [] as Record<string, string>[],
    delayMs: 0,
    varyTokens: false,
    nonce: 0,
    force409: null as null | "invalid_idempotent_request" | "concurrent_idempotent_requests",
  };
  const isResend = (url: unknown, init: any) =>
    String(url).startsWith("https://api.resend.com/") && String(init?.method ?? "GET").toUpperCase() === "POST";
  const fetchImpl = async (url: any, init: any = {}) => {
    if (!isResend(url, init)) return base(url, init);
    const baseResp = await base(url, init);                 // keeps h.fetches / resendCalls() working
    st.headers.push({ ...(init.headers ?? {}) });
    if (st.delayMs) await new Promise((r) => setTimeout(r, st.delayMs));
    if (h.resendStatus !== 200) return baseResp;             // a failed request is not stored
    if (st.force409) return new Response(JSON.stringify({ name: st.force409, message: "x" }), { status: 409 });
    const key: string | null = init.headers?.["Idempotency-Key"] ?? null;
    const raw = String(init.body ?? "");
    const payload = st.varyTokens ? raw.replace(/token=[^"&]*/g, `token=${++st.nonce}`) : raw;
    const prior = key ? st.byKey.get(key) : undefined;
    if (prior) {
      if (prior.payload === payload) return new Response(JSON.stringify({ id: prior.id }), { status: 200, headers: { "idempotent-replayed": "true" } });
      return new Response(JSON.stringify({ name: "invalid_idempotent_request", message: "different payload" }), { status: 409 });
    }
    const id = `re_${st.delivered.length + 1}`;
    st.delivered.push({ id, key, body: JSON.parse(raw) });
    if (key) st.byKey.set(key, { id, payload });
    return new Response(JSON.stringify({ id }), { status: 200 });
  };
  return {
    st, fetch: fetchImpl,
    reset() { st.delivered.length = 0; st.byKey.clear(); st.headers.length = 0; st.delayMs = 0; st.varyTokens = false; st.nonce = 0; st.force409 = null; },
  };
})();

type Handler = (req: Request) => Promise<Response>;
let handler: Handler;
const env: Record<string, string> = {
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, SUPABASE_ANON_KEY: ANON_KEY, RESEND_API_KEY: "re_test",
};

const LEAD = "22222222-aaaa-4aaa-8aaa-222222222222";
const DOC = "33333333-aaaa-4aaa-8aaa-333333333333";
const OLD_DOC = "44444444-aaaa-4aaa-8aaa-444444444444";
const refFile = `${OWN}/storage/v1/object/public/resident-documents/${LEAD}/referral.pdf`;

function fixture(): Record<string, any[]> {
  return {
    lead: [{ id: LEAD, first_name: "avery", last_name: "Testwood-Smith", payer_alias_id: "pa-lt" }],
    payer_alias: [
      { id: "pa-lt", canonical: "mastercare_long_term", wrap_packet_submission_email: ALIAS_EMAIL },
      { id: "pa-k", canonical: "kaiser", wrap_packet_submission_email: null },
    ],
    mc_lt_track: [{ id: "t-1", lead_id: LEAD, stage: "referral_packet", referral_sent_at: null }],
    lead_document: [
      { id: OLD_DOC, lead_id: LEAD, document_type: "mc_referral", document_name: "old.pdf", file_url: refFile.replace("referral", "old"), uploaded_at: "2026-11-20T10:00:00Z" },
      { id: DOC, lead_id: LEAD, document_type: "mc_referral", document_name: "MC Referral Avery Testwood.pdf", file_url: refFile, uploaded_at: "2026-11-25T10:00:00Z" },
      { id: "x", lead_id: LEAD, document_type: "h_and_p", document_name: "hp.pdf", file_url: refFile, uploaded_at: "2026-11-30T10:00:00Z" },
    ],
    user_profile: [
      { id: "u-placement_agent", display_name: "Mike Her", email: "placement_agent@example.com" },
      { id: OWNER_USER_ID, display_name: "Troy Johnson", email: "troy@example.com" },
    ],
    mc_lt_send_log: [],
  };
}

beforeAll(async () => {
  let captured: Handler | null = null;
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (fn: Handler) => { captured = fn; } };
  (globalThis as any).fetch = resend.fetch;
  await import("../../mc-referral-send/index.ts");
  handler = captured!;
});

beforeEach(() => {
  resetHarness();
  rpcState.calls.length = 0; rpcState.dryError = null; rpcState.realError = null;
  rpcState.locks.clear(); rpcState.lockCalls.length = 0; rpcState.lockError = null; rpcState.lockExpired = false; rpcState.throwOn = null;
  resend.reset();
  delete env.MC_REFERRAL_LIVE_SEND;
  h.logins = loginsFor();
  h.logins[USER(OWNER_USER_ID)] = {
    id: OWNER_USER_ID, email: "troy@example.com",
    profile: { id: OWNER_USER_ID, email: "troy@example.com", role: "user", is_active: true },
    assignments: [{ assigned_role: "app_manager" }],
  };
  h.rows = fixture();
});

const call = async (body: unknown, token?: string | null) => {
  const res = await handler(new SpyRequest("https://x/functions/v1/mc-referral-send", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));
  return { res, json: await res.json() };
};
const as = (role: string) => USER(`u-${role}`);
const owner = () => USER(OWNER_USER_ID);
const SEND = "55555555-aaaa-4aaa-8aaa-555555555555";
const base = { action: "send", lead_id: LEAD, send_id: SEND };
const real = () => rpcState.calls.filter((c) => !c.args.p_dry_run);
const nothingHappened = () => {
  expect(resendCalls()).toHaveLength(0);
  expect(rpcState.calls).toHaveLength(0);
  expect(h.writes).toHaveLength(0);
};

describe("who may call", () => {
  it.each([
    ["placement_agent"], ["resident_services_coordinator"], ["executive_director"], ["app_manager"], ["office_manager"],
  ])("%s can preview", async (role) => {
    const { json } = await call({ ...base, action: "preview" }, as(role));
    expect(json.success).toBe(true);
    expect(json.preview.to).toEqual([ALIAS_EMAIL]);
  });

  it.each([
    ["accounting_manager"], ["compliance_manager"], ["it_department"], ["caregiver"], ["home_admin"],
    ["home_director"], ["care_home_staff"], ["care_home_director"], ["made_up_role"],
  ])("%s is refused: body never read, service client never created, nothing sent", async (role) => {
    const { res, json } = await call(base, as(role));
    expect(res.status).toBe(200);
    expect(json).toEqual({ success: false, error: "Not allowed. Your login cannot send the MasterCare Long-Term referral." });
    expect(h.events).not.toContain("body:read");
    expect(h.events).not.toContain("client:service");
    nothingHappened();
  });

  it("no token and the anon key are refused", async () => {
    for (const token of [null, ANON_KEY]) {
      resetHarness();
      const { json } = await call(base, token);
      expect(json.success).toBe(false);
      expect(h.events).not.toContain("client:service");
      nothingHappened();
    }
  });
});

describe("the lead", () => {
  it("a lead that is not MasterCare Long-Term cannot be sent", async () => {
    h.rows.lead[0].payer_alias_id = "pa-k";
    const { json } = await call(base, as("placement_agent"));
    expect(json.success).toBe(false);
    expect(json.error).toMatch(/not on MasterCare Long-Term/);
    nothingHappened();
  });

  it("a track still at Verify Eligibility, or no track, cannot be sent", async () => {
    h.rows.mc_lt_track[0].stage = "verify_eligibility";
    expect((await call(base, as("placement_agent"))).json.error).toMatch(/Submit Referral Packet/);
    h.rows.mc_lt_track = [];
    expect((await call(base, as("placement_agent"))).json.error).toMatch(/no MasterCare Long-Term track/);
    nothingHappened();
  });

  it("no referral document yet", async () => {
    h.rows.lead_document = h.rows.lead_document.filter((d) => d.document_type !== "mc_referral");
    expect((await call(base, as("placement_agent"))).json.error).toMatch(/Upload the MasterCare referral document/);
    nothingHappened();
  });
});

describe("preview: what is shown is what is sent", () => {
  it("To, CC, Reply-To, subject, body and the NEWEST referral document; nothing is sent", async () => {
    const { json } = await call({ ...base, action: "preview", note: "  Two ADLs confirmed.  " }, as("placement_agent"));
    const p = json.preview;
    expect(p.to).toEqual([ALIAS_EMAIL]);
    expect(p.cc).toEqual([...REFERRAL_CC]);
    expect(p.reply_to).toBe(REFERRAL_REPLY_TO);
    expect(p.part_count).toBe(1);
    expect(p.parts).toHaveLength(1);
    expect(p.parts[0].subject).toBe("MC REFERRAL PACKET - AVERY TESTWOOD-SMITH");
    expect(p.parts[0].body).toBe("Hello,\n\nPlease find the attached packet for processing.\n\nTwo ADLs confirmed.\n\nThank you,\nMike Her");
    expect(p.parts[0].attachments).toEqual([{ document_id: DOC, name: "MC Referral Avery Testwood.pdf", size_bytes: 1000 }]);
    expect(p.total_bytes).toBe(1000);
    expect(p.limit_bytes).toBe(18 * 1024 * 1024);
    expect(p.live_enabled).toBe(false);
    expect(p.already_sent).toBeNull();
    expect(resendCalls()).toHaveLength(0);
    expect(rpcState.calls).toHaveLength(0);
  });

  it("an address in the request is ignored: To and CC never come from the caller", async () => {
    const { json } = await call(
      { ...base, action: "preview", to: "evil@example.com", cc: ["evil@example.com"], recipient_override: "evil@example.com" },
      as("placement_agent"),
    );
    expect(json.preview.to).toEqual([ALIAS_EMAIL]);
    expect(json.preview.cc).toEqual([...REFERRAL_CC]);
  });

  it("a stale document id and an over-long note are refused", async () => {
    expect((await call({ ...base, action: "preview", document_id: OLD_DOC }, as("placement_agent"))).json.error).toMatch(/newer referral document/);
    expect((await call({ ...base, action: "preview", note: "x".repeat(2001) }, as("placement_agent"))).json.error).toMatch(/too long/);
  });

  it("a document outside this project's storage is refused before anything is signed", async () => {
    h.rows.lead_document[1].file_url = "https://evil.example.com/storage/v1/object/public/resident-documents/a.pdf";
    expect((await call({ ...base, action: "preview" }, as("placement_agent"))).json.error).toMatch(/Re-upload/);
    expect(h.signed).toHaveLength(0);
  });

  it("a SINGLE file over 18 MB blocks, with the exact wording, in the preview AND on send - and nothing is sent", async () => {
    env.MC_REFERRAL_LIVE_SEND = "on";
    h.contentLength = 18 * 1024 * 1024 + 1;
    for (const action of ["preview", "send"]) {
      const { json } = await call({ ...base, action }, as("placement_agent"));
      expect(json).toEqual({
        success: false, blocked: "file_too_big",
        error: "This file is too big to email. Compress it and upload it again, or send it outside the CRM.",
      });
    }
    expect(resendCalls()).toHaveLength(0);
    expect(rpcState.calls).toHaveLength(0);
  });

  it("exactly 18 MB is allowed", async () => {
    h.contentLength = 18 * 1024 * 1024;
    const { json } = await call({ ...base, action: "preview" }, as("placement_agent"));
    expect(json.success).toBe(true);
    expect(json.preview.part_count).toBe(1);
  });

  it("a file whose size cannot be read blocks; it is never guessed", async () => {
    h.contentLength = null;
    const { json } = await call({ ...base, action: "preview" }, as("placement_agent"));
    expect(json).toMatchObject({ success: false, blocked: "size_unknown" });
    expect(json.error).toMatch(/could not be read/);
  });

  it("there is never a download-link fallback: a too-big file puts no link in any email", async () => {
    env.MC_REFERRAL_LIVE_SEND = "on";
    h.contentLength = 40 * 1024 * 1024;
    await call(base, as("placement_agent"));
    expect(resendCalls()).toHaveLength(0);
    expect(JSON.stringify(h.fetches)).not.toMatch(/Download|expire/i);
  });
});

describe("live send", () => {
  it("is refused until the owner switches live sending on - nothing is sent or recorded", async () => {
    const { json } = await call(base, as("placement_agent"));
    expect(json.success).toBe(false);
    expect(json.error).toMatch(/not switched on/);
    expect(resendCalls()).toHaveLength(0);
    expect(real()).toHaveLength(0);
  });

  it("when switched on, a placement agent sends to the alias with the two CCs, dry run BEFORE Resend and the record AFTER", async () => {
    env.MC_REFERRAL_LIVE_SEND = "on";
    const { json } = await call({ ...base, note: "hello" }, as("placement_agent"));
    expect(json).toMatchObject({ success: true, test_mode: false, sent_to: [ALIAS_EMAIL], log_id: "log-1" });

    const sent = resendCalls();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({
      to: [ALIAS_EMAIL], cc: [...REFERRAL_CC], reply_to: REFERRAL_REPLY_TO,
      subject: "MC REFERRAL PACKET - AVERY TESTWOOD-SMITH",
    });
    expect(sent[0].body.attachments).toHaveLength(1);
    expect(sent[0].body.attachments[0].filename).toBe("MC Referral Avery Testwood.pdf");
    expect(sent[0].body.attachments[0].path).toMatch(/^https:\/\/own\.supabase\.co\/storage\/v1\/object\/sign\/resident-documents\//);

    const [dry, rec] = rpcState.calls;
    expect(dry.args.p_dry_run).toBe(true);
    expect(dry.sentBefore).toBe(0);          // the database was asked BEFORE the email went out
    expect(rec.args.p_dry_run).toBe(false);
    expect(rec.sentBefore).toBe(1);          // and the record was written AFTER it
    expect(rec.args).toMatchObject({
      p_lead_id: LEAD, p_actor: "u-placement_agent", p_to: ALIAS_EMAIL, p_cc: [...REFERRAL_CC],
      p_test_mode: false, p_resend: false, p_document_ids: [DOC], p_resend_message_id: "re_1",
      p_part_no: 1, p_part_count: 1,
    });
    expect(rec.args.p_send_group).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("a refused dry run sends nothing", async () => {
    env.MC_REFERRAL_LIVE_SEND = "on";
    rpcState.dryError = { message: "Only placement ... may send" };
    const { json } = await call(base, as("placement_agent"));
    expect(json).toEqual({
      success: false, failed_part: 1, part_count: 1, part_emailed: false,
      error: "The email was not sent: Only placement ... may send.",
    });
    expect(resendCalls()).toHaveLength(0);
    expect(real()).toHaveLength(0);
  });

  it("Resend rejecting the email records nothing", async () => {
    env.MC_REFERRAL_LIVE_SEND = "on";
    h.resendStatus = 422;
    const { json } = await call(base, as("placement_agent"));
    expect(json.success).toBe(false);
    expect(real()).toHaveLength(0);
  });

  it("an email that went out but could not be recorded is reported as sent, with the record error", async () => {
    env.MC_REFERRAL_LIVE_SEND = "on";
    rpcState.realError = { message: "boom" };
    const { json } = await call(base, as("placement_agent"));
    expect(json.success).toBe(true);
    expect(json.record_error).toMatch(/WAS sent, but the CRM could not record it/);
    expect(json.record_error).toMatch(/Do not send it again/);
    expect(json.record_error).toMatch(/not marked as sent/);
    expect(resendCalls()).toHaveLength(1);
  });

  it("sending again needs an explicit Resend, and is then flagged as one", async () => {
    env.MC_REFERRAL_LIVE_SEND = "on";
    h.rows.mc_lt_send_log = [{ id: "l1", lead_id: LEAD, sent_at: "2026-11-30T10:00:00Z", sent_by: "u-x", test_mode: false, send_group: "g-r", part_no: 1, part_count: 1, document_ids: [DOC] }];
    const first = await call(base, as("placement_agent"));
    expect(first.json).toMatchObject({ success: false, already_sent: true });
    expect(resendCalls()).toHaveLength(0);

    const again = await call({ ...base, resend: true }, as("placement_agent"));
    expect(again.json.success).toBe(true);
    expect(resendCalls()).toHaveLength(1);
    expect(real()[0].args.p_resend).toBe(true);
  });

  it("a send that stopped part-way is NOT 'already sent', and one that cannot be continued does not block a fresh send", async () => {
    env.MC_REFERRAL_LIVE_SEND = "on";
    // 1 of 3 emails logged: unfinished, and this plan is a single email, so it cannot be continued
    h.rows.mc_lt_send_log = [{
      id: "l1", lead_id: LEAD, sent_at: "2026-11-30T10:00:00Z", sent_by: "u-x", test_mode: false,
      send_group: "g-old", part_no: 1, part_count: 3, document_ids: [OLD_DOC],
    }];
    const pre = await call({ ...base, action: "preview" }, as("placement_agent"));
    expect(pre.json.preview.already_sent).toBeNull();
    expect(pre.json.preview.resume).toBeNull();
    expect(pre.json.preview.stale_unfinished).toEqual({ parts_done: 1, part_count: 3 });
    const { json } = await call(base, as("placement_agent"));
    expect(json.success).toBe(true);
    expect(real()[0].args.p_send_group).not.toBe("g-old");
  });

  it("a COMPLETE earlier real send (every email logged) is 'already sent'", async () => {
    h.rows.mc_lt_send_log = [
      { id: "l1", lead_id: LEAD, sent_at: "2026-11-30T10:00:00Z", sent_by: "u-x", test_mode: false, send_group: "g1", part_no: 1, part_count: 2, document_ids: [DOC] },
      { id: "l2", lead_id: LEAD, sent_at: "2026-11-30T10:00:05Z", sent_by: "u-x", test_mode: false, send_group: "g1", part_no: 2, part_count: 2, document_ids: [DOC] },
    ];
    const pre = await call({ ...base, action: "preview" }, as("placement_agent"));
    expect(pre.json.preview.already_sent).toMatchObject({ sent_by: "u-x", part_count: 2 });
  });

  it("an earlier TEST send does not count as a real one", async () => {
    env.MC_REFERRAL_LIVE_SEND = "on";
    h.rows.mc_lt_send_log = [{ id: "l1", lead_id: LEAD, sent_at: "2026-11-30T10:00:00Z", sent_by: "u-x", test_mode: true, send_group: "g-t", part_no: 1, part_count: 1, document_ids: [DOC] }];
    expect((await call(base, as("placement_agent"))).json.success).toBe(true);
  });
});

describe("owner test mode: nothing reaches MasterCare", () => {
  it("a non-owner's test goes only to their own login, with no CC and not the MasterCare address", async () => {
    const { json } = await call({ ...base, test_mode: true, to: ALIAS_EMAIL, cc: [...REFERRAL_CC] }, as("app_manager"));
    expect(json).toMatchObject({ success: true, test_mode: true, cc: [] });
    const body = resendCalls()[0].body;
    expect(body.to).toHaveLength(1);
    expect(JSON.stringify({ to: body.to, cc: body.cc ?? [] })).not.toMatch(/mastercareplan|inbox\.sacseniorcarecrm/);
  });

  it("goes ONLY to the owner's login email, with no CC and not the MasterCare address - even with live sending off", async () => {
    const { json } = await call({ ...base, test_mode: true, to: ALIAS_EMAIL, cc: [...REFERRAL_CC] }, owner());
    expect(json).toMatchObject({ success: true, test_mode: true, sent_to: ["troy@example.com"], cc: [] });

    const body = resendCalls()[0].body;
    expect(body.to).toEqual(["troy@example.com"]);
    expect(body.cc).toBeUndefined();
    expect(JSON.stringify({ to: body.to, cc: body.cc ?? [] })).not.toMatch(/mastercareplan|inbox\.sacseniorcarecrm/);
    expect(body.subject).toBe("[TEST] MC REFERRAL PACKET - AVERY TESTWOOD-SMITH");
    expect(body.text).toMatch(/TEST SEND - NOT SENT TO MASTERCARE/);

    // recorded as a test, with what a live send would have used kept beside it
    expect(real()[0].args).toMatchObject({
      p_test_mode: true, p_to: "troy@example.com", p_cc: [], p_intended_to: ALIAS_EMAIL, p_intended_cc: [...REFERRAL_CC],
    });
  });

  it("every recipient of every email a test makes is the owner's own address", async () => {
    await call({ ...base, test_mode: true }, owner());
    await call({ ...base, test_mode: true, resend: true }, owner());
    for (const r of resendCalls()) {
      expect([...(r.body.to ?? []), ...(r.body.cc ?? []), ...(r.body.bcc ?? [])]).toEqual(["troy@example.com"]);
    }
  });
});

// ══ Follow-up to #1285: an independent review found two problems ═══════════════════════════════════════════════════════
const OTHER = "99999999-aaaa-4aaa-8aaa-999999999999";           // ANOTHER lead (a different resident's folder)
const live = () => { env.MC_REFERRAL_LIVE_SEND = "on"; };
const docUrl = (bucket: string, path: string) => `${OWN}/storage/v1/object/public/${bucket}/${path}`;
const pointCurrentDocAt = (url: string) => { h.rows.lead_document[1].file_url = url; };   // [1] is the newest mc_referral row
const acquires = () => rpcState.lockCalls.filter((c) => c.name === "mc_lt_send_lock_acquire");
const releases = () => rpcState.lockCalls.filter((c) => c.name === "mc_lt_send_lock_release");
const nothingSigned = () => { expect(h.signed).toHaveLength(0); expect(resendCalls()).toHaveLength(0); expect(rpcState.calls).toHaveLength(0); };

describe("review 1: the attachment must be THIS lead's own file", () => {
  it("this lead's own file is accepted and signed", async () => {
    const { json } = await call({ ...base, action: "preview" }, as("placement_agent"));
    expect(json.success).toBe(true);
    expect(h.signed).toEqual([{ bucket: "resident-documents", path: `${LEAD}/referral.pdf` }]);
  });

  it("the lead's folder in capital letters is still the lead's folder", async () => {
    pointCurrentDocAt(docUrl("resident-documents", `${LEAD.toUpperCase()}/referral.pdf`));
    expect((await call({ ...base, action: "preview" }, as("placement_agent"))).json.success).toBe(true);
  });

  it.each([
    ["another lead's folder", docUrl("resident-documents", `${OTHER}/secret-record.pdf`)],
    ["another bucket of this project, even under this lead's id", docUrl("discharge-paperwork", `${LEAD}/referral.pdf`)],
    ["a sub-folder under this lead", docUrl("resident-documents", `${LEAD}/nested/referral.pdf`)],
    ["a literal ../ out of this lead's folder", docUrl("resident-documents", `${LEAD}/../${OTHER}/secret-record.pdf`)],
    ["an encoded ../ out of this lead's folder", docUrl("resident-documents", `${LEAD}/..%2F${OTHER}%2Fsecret-record.pdf`)],
    ["a file straight in the bucket root", docUrl("resident-documents", "secret-record.pdf")],
    ["a different resident's folder (a resident id, not this lead's)", docUrl("resident-documents", `${RES_OTHER}/chart.pdf`)],
  ])("%s is refused on preview AND on send: nothing signed, emailed or recorded, nothing about the file said", async (_name, url) => {
    live();
    pointCurrentDocAt(url);
    for (const action of ["preview", "send"]) {
      const { json } = await call({ ...base, action }, as("placement_agent"));
      expect(json).toEqual({ success: false, blocked: "not_lead_document", error: NOT_OWN_DOCUMENT_MESSAGE });
      expect(JSON.stringify(json)).not.toMatch(/secret-record|chart\.pdf|nested|\.\.|99999999/);
    }
    nothingSigned();
    expect(rpcState.lockCalls).toHaveLength(0);
  });

  it("a URL that ends in /.. is normalised away by the URL parser and refused too (nothing signed)", async () => {
    live();
    pointCurrentDocAt(docUrl("resident-documents", `${LEAD}/..`));
    for (const action of ["preview", "send"]) expect((await call({ ...base, action }, as("placement_agent"))).json.success).toBe(false);
    nothingSigned();
  });

  it("a newer bad row shadows the good one (safe: refused until the document is uploaded again on this card)", async () => {
    h.rows.lead_document.push({
      id: "bad", lead_id: LEAD, document_type: "mc_referral", document_name: "bad.pdf",
      file_url: docUrl("resident-documents", `${OTHER}/secret-record.pdf`), uploaded_at: "2026-12-01T10:00:00Z",
    });
    expect((await call({ ...base, action: "preview" }, as("placement_agent"))).json.error).toBe(NOT_OWN_DOCUMENT_MESSAGE);
    h.rows.lead_document.push({
      id: "fixed", lead_id: LEAD, document_type: "mc_referral", document_name: "fixed.pdf",
      file_url: docUrl("resident-documents", `${LEAD}/1764000000000-fixed.pdf`), uploaded_at: "2026-12-02T10:00:00Z",
    });
    expect((await call({ ...base, action: "preview" }, as("placement_agent"))).json.preview.parts[0].attachments[0].name).toBe("fixed.pdf");
  });
});
const RES_OTHER = "77777777-aaaa-4aaa-8aaa-777777777777";

describe("review 2a: one send at a time per lead", () => {
  it("a send without a send id is refused before anything happens", async () => {
    live();
    const { json } = await call({ action: "send", lead_id: LEAD }, as("placement_agent"));
    expect(json).toEqual({ success: false, error: SEND_ID_MISSING_MESSAGE });
    expect((await call({ action: "send", lead_id: LEAD, send_id: "not-a-uuid" }, as("placement_agent"))).json.success).toBe(false);
    nothingSigned();
    expect(rpcState.lockCalls).toHaveLength(0);
  });

  it("the lock is taken once, before the first check that reads the log, and released after a successful send", async () => {
    live();
    const { json } = await call(base, as("placement_agent"));
    expect(json.success).toBe(true);
    expect(rpcState.lockCalls.map((c) => c.name)).toEqual(["mc_lt_send_lock_acquire", "mc_lt_send_lock_release"]);
    expect(acquires()[0].args).toMatchObject({ p_lead_id: LEAD, p_actor: "u-placement_agent", p_send_group: SEND, p_test_mode: false });
    expect(releases()[0].args).toEqual({ p_lead_id: LEAD, p_send_group: SEND });
    expect(rpcState.locks.size).toBe(0);
  });

  it("a preview takes no lock; a real send while live sending is OFF takes no lock", async () => {
    await call({ ...base, action: "preview" }, as("placement_agent"));
    expect((await call(base, as("placement_agent"))).json.error).toMatch(/not switched on/);
    expect(rpcState.lockCalls).toHaveLength(0);
  });

  it.each([
    ["Resend rejects the email", () => { h.resendStatus = 500; }],
    ["the database dry run refuses", () => { rpcState.dryError = { message: "no" }; }],
    ["the record fails after the email went out", () => { rpcState.realError = { message: "boom" }; }],
  ])("the lock is released when %s", async (_n, arrange) => {
    live();
    arrange();
    await call(base, as("placement_agent"));
    expect(releases()).toHaveLength(1);
    expect(rpcState.locks.size).toBe(0);
  });

  it("the lock is released when the handler throws", async () => {
    live();
    rpcState.throwOn = "mc_lt_record_referral_send";          // the dry run THROWS, after the lock was taken
    const { json } = await call(base, as("placement_agent"));
    expect(json.success).toBe(false);
    expect(acquires()).toHaveLength(1);
    expect(releases()).toHaveLength(1);
    expect(rpcState.locks.size).toBe(0);
  });

  it("if the lock cannot be taken or checked, nothing is sent", async () => {
    live();
    rpcState.lockError = { message: "db down" };
    const { json } = await call(base, as("placement_agent"));
    expect(json).toEqual({ success: false, error: SEND_LOCK_UNAVAILABLE_MESSAGE });
    expect(resendCalls()).toHaveLength(0);
    expect(rpcState.calls).toHaveLength(0);
  });

  it("TWO SIMULTANEOUS SENDS (two tabs, two send ids) produce ONE email and one 'in progress' answer", async () => {
    live();
    resend.st.delayMs = 40;                                  // keep the first send running while the second arrives
    const [a, b] = await Promise.all([
      call({ ...base, send_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }, as("placement_agent")),
      call({ ...base, send_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }, as("resident_services_coordinator")),
    ]);
    const answers = [a.json, b.json];
    expect(answers.filter((j) => j.success === true)).toHaveLength(1);
    expect(answers.filter((j) => j.in_progress === true)).toHaveLength(1);
    expect(answers.find((j) => j.in_progress).error).toBe(SEND_IN_PROGRESS_MESSAGE);
    expect(resend.st.delivered).toHaveLength(1);              // ONE email actually delivered
    expect(resendCalls()).toHaveLength(1);
    expect(real()).toHaveLength(1);                           // and ONE log record attempted
    expect(rpcState.locks.size).toBe(0);                      // the winner let go
  });

  it("a double click (the SAME send id twice at once) also produces ONE email", async () => {
    live();
    resend.st.delayMs = 40;
    const [a, b] = await Promise.all([call(base, as("placement_agent")), call(base, as("placement_agent"))]);
    expect([a.json, b.json].filter((j) => j.success === true && !j.already_recorded)).toHaveLength(1);
    expect([a.json, b.json].filter((j) => j.in_progress === true)).toHaveLength(1);
    expect(resend.st.delivered).toHaveLength(1);
  });

  it("two simultaneous OWNER TEST sends also produce one email (a test cannot overlap a test)", async () => {
    resend.st.delayMs = 40;
    const [a, b] = await Promise.all([
      call({ ...base, test_mode: true, send_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }, owner()),
      call({ ...base, test_mode: true, send_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }, owner()),
    ]);
    expect(resend.st.delivered).toHaveLength(1);
    expect([a.json, b.json].filter((j) => j.in_progress === true)).toHaveLength(1);
  });

  it("a lock a crashed run left behind does not block for ever (an expired lock is taken over)", async () => {
    live();
    rpcState.locks.set(LEAD, "dead-run");
    expect((await call(base, as("placement_agent"))).json.in_progress).toBe(true);
    rpcState.lockExpired = true;
    expect((await call(base, as("placement_agent"))).json.success).toBe(true);
  });
});

describe("review 2b: a retry produces ONE email (Idempotency-Key)", () => {
  const key = (n = 0) => resend.st.headers[n]["Idempotency-Key"];
  const expectedKey = (sendId = SEND, leadId = LEAD, docs = [DOC], part = 1, testMode = false, to = [ALIAS_EMAIL], cc: string[] = [...REFERRAL_CC]) =>
    sendIdempotencyKey({ leadId, documentIds: docs, sendGroup: sendId, partNo: part, testMode, to, cc });

  it("every email carries an Idempotency-Key built from the lead, the document, the send id and the email number", async () => {
    live();
    await call(base, as("placement_agent"));
    expect(resend.st.headers).toHaveLength(1);
    expect(key()).toBe(await expectedKey());
    expect(key()).toMatch(/^mcref-[0-9a-f]{64}$/);
    expect(key().length).toBeLessThanOrEqual(256);
  });

  it("the SAME send retried gets the SAME key; a new send id, another lead, another document or another email number gets another", async () => {
    const k = await expectedKey();
    expect(await expectedKey()).toBe(k);
    expect(await expectedKey("66666666-aaaa-4aaa-8aaa-666666666666")).not.toBe(k);
    expect(await expectedKey(SEND, OTHER)).not.toBe(k);
    expect(await expectedKey(SEND, LEAD, [OLD_DOC])).not.toBe(k);
    expect(await expectedKey(SEND, LEAD, [DOC], 2)).not.toBe(k);
    expect(await expectedKey(SEND.toUpperCase())).toBe(k);   // letter case does not change a send's identity
  });

  it("RETRY after the answer was lost but the send WAS recorded: 'already recorded', nothing is emailed again", async () => {
    live();
    h.rows.mc_lt_send_log = [{
      id: "l1", lead_id: LEAD, sent_at: "2026-12-01T10:00:00Z", sent_by: "u-x", test_mode: false,
      send_group: SEND, part_no: 1, part_count: 1, document_ids: [DOC], stamped_track: true,
    }];
    const { json } = await call(base, as("placement_agent"));
    expect(json).toMatchObject({ success: true, already_recorded: true, part_count: 1, test_mode: false });
    expect(resendCalls()).toHaveLength(0);
    expect(rpcState.calls).toHaveLength(0);                    // no dry run, no second record either
    expect(rpcState.locks.size).toBe(0);
  });

  it("RETRY after Resend accepted the email but the record failed: Resend's replay stops a second email, and the record is completed", async () => {
    live();
    resend.st.varyTokens = true;                               // the retry's attachment link is signed afresh, as it is live
    rpcState.realError = { message: "connection lost" };       // attempt 1: email delivered, record fails
    const first = await call(base, as("placement_agent"));
    expect(first.json).toMatchObject({ success: true });
    expect(first.json.record_error).toMatch(/WAS sent, but the CRM could not record it/);
    expect(resend.st.delivered).toHaveLength(1);

    rpcState.realError = null;                                 // attempt 2: the SAME send id, the database is back
    const second = await call(base, as("placement_agent"));
    expect(second.json).toMatchObject({ success: true });
    expect(second.json.record_error).toBeUndefined();
    expect(resend.st.delivered).toHaveLength(1);               // STILL ONE email in the world
    expect(resendCalls()).toHaveLength(2);                     // the retry did ask - and Resend refused to deliver it twice
    expect(resend.st.headers.map((x) => x["Idempotency-Key"])[1]).toBe(resend.st.headers[0]["Idempotency-Key"]);
    // the retry recorded the send (without a message id: Resend did not hand a second one out)
    const rec = real();
    expect(rec).toHaveLength(2);
    expect(rec[1].args).toMatchObject({ p_send_group: SEND, p_part_no: 1, p_resend_message_id: null });
  });

  it("RETRY with an unchanged body is a plain Resend replay: same message id, one email", async () => {
    live();
    rpcState.realError = { message: "connection lost" };
    await call(base, as("placement_agent"));
    rpcState.realError = null;
    const again = await call(base, as("placement_agent"));
    expect(again.json.resend_message_ids).toEqual(["re_1"]);
    expect(resend.st.delivered).toHaveLength(1);
  });

  it("if Resend says the first attempt is STILL running (concurrent_idempotent_requests), we stop and record nothing", async () => {
    live();
    resend.st.force409 = "concurrent_idempotent_requests";
    const { json } = await call(base, as("placement_agent"));
    expect(json.success).toBe(false);
    expect(json.error).toMatch(/still being processed/);
    expect(real()).toHaveLength(0);
    expect(rpcState.locks.size).toBe(0);
  });

  it("REVIEW OF #1289: an owner TEST send that Resend accepted but the CRM could not record, then LIVE from the same dialog, is a NEW email to MasterCare - never read as 'already sent'", async () => {
    live();
    resend.st.varyTokens = true;
    rpcState.realError = { message: "connection lost" };       // the test email is delivered to the owner; the record fails
    const test = await call({ ...base, test_mode: true }, owner());
    expect(test.json.success).toBe(true);
    expect(test.json.record_error).toBeDefined();
    expect(resend.st.delivered).toHaveLength(1);
    expect(resend.st.delivered[0].body.to).toEqual(["troy@example.com"]);

    rpcState.realError = null;                                  // the owner un-ticks the box; the dialog keeps the SAME send id
    rpcState.calls.length = 0;
    const liveSend = await call(base, owner());
    expect(liveSend.json.success).toBe(true);
    // The live email really went to MasterCare, with the two CCs, under its OWN key...
    expect(resend.st.delivered).toHaveLength(2);
    expect(resend.st.delivered[1].body.to).toEqual([ALIAS_EMAIL]);
    expect(resend.st.delivered[1].body.cc).toEqual([...REFERRAL_CC]);
    expect(resend.st.headers[1]["Idempotency-Key"]).not.toBe(resend.st.headers[0]["Idempotency-Key"]);
    expect(resend.st.headers[0]["Idempotency-Key"]).toBe(await expectedKey(SEND, LEAD, [DOC], 1, true, ["troy@example.com"], []));
    expect(resend.st.headers[1]["Idempotency-Key"]).toBe(await expectedKey());
    // ...and only then was the live send recorded (and the track stamped), with the id Resend handed out.
    expect(real()).toHaveLength(1);
    expect(real()[0].args).toMatchObject({ p_test_mode: false, p_to: ALIAS_EMAIL, p_resend_message_id: "re_2" });
    expect(liveSend.json.resend_message_ids).toEqual(["re_2"]);
  });

  it("a 409 invalid_idempotent_request on a LIVE send is a plain success with no message id (not 'already_recorded'), and the live record is still written", async () => {
    live();
    resend.st.force409 = "invalid_idempotent_request";
    const { json } = await call(base, as("placement_agent"));
    expect(json.success).toBe(true);
    expect(json.already_recorded).toBeUndefined();
    expect(real()).toHaveLength(1);
    expect(real()[0].args).toMatchObject({ p_resend_message_id: null });
  });

  it("a deliberate RESEND (the dialog opened again: a new send id) is a new email with a new key - the key never suppresses a real resend", async () => {
    live();
    h.rows.mc_lt_send_log = [{
      id: "l1", lead_id: LEAD, sent_at: "2026-11-30T10:00:00Z", sent_by: "u-x", test_mode: false,
      send_group: "11111111-1111-4111-8111-111111111111", part_no: 1, part_count: 1, document_ids: [DOC], stamped_track: true,
    }];
    const second = await call({ ...base, send_id: "66666666-aaaa-4aaa-8aaa-666666666666", resend: true }, as("placement_agent"));
    expect(second.json.success).toBe(true);
    expect(resend.st.delivered).toHaveLength(1);
    expect(key()).toBe(await expectedKey("66666666-aaaa-4aaa-8aaa-666666666666"));
    expect(key()).not.toBe(await expectedKey("11111111-1111-4111-8111-111111111111"));
  });

  it("a send that is refused before Resend (not live, wrong stage, bad document) sends no key at all", async () => {
    await call(base, as("placement_agent"));                   // live OFF
    expect(resend.st.headers).toHaveLength(0);
  });
});

describe("review 2c: an existing 'referral sent' stamp warns in the preview, and never blocks", () => {
  it("the track is stamped but the send log is empty: the preview warns", async () => {
    h.rows.mc_lt_track[0].referral_sent_at = "2026-11-30T19:40:13Z";
    const { json } = await call({ ...base, action: "preview" }, as("placement_agent"));
    expect(json.preview.referral_marked_sent).toEqual({ at: "2026-11-30T19:40:13Z" });
    expect(json.preview.already_sent).toBeNull();
  });

  it("...and a real send still goes through (warn only, no Resend tick needed)", async () => {
    live();
    h.rows.mc_lt_track[0].referral_sent_at = "2026-11-30T19:40:13Z";
    const { json } = await call(base, as("placement_agent"));
    expect(json.success).toBe(true);
    expect(resend.st.delivered).toHaveLength(1);
  });

  it("no stamp: no warning", async () => {
    expect((await call({ ...base, action: "preview" }, as("placement_agent"))).json.preview.referral_marked_sent).toBeNull();
  });

  it("a stamp that only an owner TEST send made is not a warning", async () => {
    h.rows.mc_lt_track[0].referral_sent_at = "2026-11-30T19:40:13Z";
    h.rows.mc_lt_send_log = [{
      id: "t1", lead_id: LEAD, sent_at: "2026-11-30T19:40:13Z", sent_by: "u-x", test_mode: true,
      send_group: "22222222-2222-4222-8222-222222222222", part_no: 1, part_count: 1, document_ids: [DOC], stamped_track: true,
    }];
    expect((await call({ ...base, action: "preview" }, as("placement_agent"))).json.preview.referral_marked_sent).toBeNull();
  });

  it("a stamp WITH a complete real send in the log is the ordinary 'already sent', not the extra warning", async () => {
    h.rows.mc_lt_track[0].referral_sent_at = "2026-11-30T19:40:13Z";
    h.rows.mc_lt_send_log = [{
      id: "l1", lead_id: LEAD, sent_at: "2026-11-30T19:40:13Z", sent_by: "u-x", test_mode: false,
      send_group: "33333333-3333-4333-8333-333333333333", part_no: 1, part_count: 1, document_ids: [DOC], stamped_track: true,
    }];
    const { json } = await call({ ...base, action: "preview" }, as("placement_agent"));
    expect(json.preview.already_sent).toMatchObject({ sent_by: "u-x" });
    expect(json.preview.referral_marked_sent).toBeNull();
  });
});

describe("nothing about who can call, who receives it, or the live gate changed", () => {
  it("refused roles are still refused before the body is read and before any lock", async () => {
    live();
    const { json } = await call(base, as("home_director"));
    expect(json.success).toBe(false);
    expect(h.events).not.toContain("body:read");
    expect(rpcState.lockCalls).toHaveLength(0);
    expect(resendCalls()).toHaveLength(0);
  });

  it("a live send still goes ONLY to the alias address with the two CCs; the owner's test still goes only to the owner", async () => {
    live();
    await call(base, as("placement_agent"));
    expect(resendCalls()[0].body).toMatchObject({ to: [ALIAS_EMAIL], cc: [...REFERRAL_CC], reply_to: REFERRAL_REPLY_TO });
    resetHarnessForSecondSend();
    await call({ ...base, test_mode: true, send_id: "88888888-aaaa-4aaa-8aaa-888888888888" }, owner());
    const t = resendCalls()[0].body;
    expect([...(t.to ?? []), ...(t.cc ?? []), ...(t.bcc ?? [])]).toEqual(["troy@example.com"]);
  });

  it("live sending is still OFF unless the secret is exactly 'on'", async () => {
    env.MC_REFERRAL_LIVE_SEND = "true";
    expect((await call(base, as("placement_agent"))).json.error).toMatch(/not switched on/);
    expect(resend.st.delivered).toHaveLength(0);
  });
});
function resetHarnessForSecondSend() { resetHarness(); resend.reset(); rpcState.locks.clear(); rpcState.lockCalls.length = 0; rpcState.calls.length = 0; h.logins = loginsFor(); h.logins[USER(OWNER_USER_ID)] = { id: OWNER_USER_ID, email: "troy@example.com", profile: { id: OWNER_USER_ID, email: "troy@example.com", role: "user", is_active: true }, assignments: [{ assigned_role: "app_manager" }] }; h.rows = fixture(); }
