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
import { OWNER_USER_ID, REFERRAL_CC, REFERRAL_REPLY_TO } from "../mcReferralSend.ts";

const rpcState = vi.hoisted(() => ({
  calls: [] as { name: string; args: any; sentBefore: number }[],
  dryError: null as null | { message: string },
  realError: null as null | { message: string },
  sentCount: () => 0,
}));

vi.mock("jsr:@supabase/supabase-js@2", async () => {
  const hh = await import("./helpers/wrapPacketHarness.ts");
  return {
    createClient: (url: string, key: string, opts: any) => ({
      ...hh.createClient(url, key, opts),
      rpc: async (name: string, args: any) => {
        rpcState.calls.push({ name, args, sentBefore: hh.resendCalls().length });
        const err = args.p_dry_run ? rpcState.dryError : rpcState.realError;
        if (err) return { data: null, error: err };
        return { data: args.p_dry_run ? { ok: true, dry_run: true } : { ok: true, log_id: "log-1", stamped: true }, error: null };
      },
    }),
  };
});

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
    lead: [{ id: LEAD, first_name: "ann", last_name: "Webb-Smith", payer_alias_id: "pa-lt" }],
    payer_alias: [
      { id: "pa-lt", canonical: "mastercare_long_term", wrap_packet_submission_email: ALIAS_EMAIL },
      { id: "pa-k", canonical: "kaiser", wrap_packet_submission_email: null },
    ],
    mc_lt_track: [{ id: "t-1", lead_id: LEAD, stage: "referral_packet", referral_sent_at: null }],
    lead_document: [
      { id: OLD_DOC, lead_id: LEAD, document_type: "mc_referral", document_name: "old.pdf", file_url: refFile.replace("referral", "old"), uploaded_at: "2026-11-20T10:00:00Z" },
      { id: DOC, lead_id: LEAD, document_type: "mc_referral", document_name: "MC Referral Ann Webb.pdf", file_url: refFile, uploaded_at: "2026-11-25T10:00:00Z" },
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
  (globalThis as any).fetch = fakeFetch();
  await import("../../mc-referral-send/index.ts");
  handler = captured!;
});

beforeEach(() => {
  resetHarness();
  rpcState.calls.length = 0; rpcState.dryError = null; rpcState.realError = null;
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
const base = { action: "send", lead_id: LEAD };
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
    expect(p.parts[0].subject).toBe("MC REFERRAL PACKET - ANN WEBB-SMITH");
    expect(p.parts[0].body).toBe("Hello,\n\nPlease find the attached packet for processing.\n\nTwo ADLs confirmed.\n\nThank you,\nMike Her");
    expect(p.parts[0].attachments).toEqual([{ document_id: DOC, name: "MC Referral Ann Webb.pdf", size_bytes: 1000 }]);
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
      subject: "MC REFERRAL PACKET - ANN WEBB-SMITH",
    });
    expect(sent[0].body.attachments).toHaveLength(1);
    expect(sent[0].body.attachments[0].filename).toBe("MC Referral Ann Webb.pdf");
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
  it("a non-owner asking for test mode is refused", async () => {
    const { json } = await call({ ...base, test_mode: true }, as("app_manager"));
    expect(json).toEqual({ success: false, error: "Test mode is for the owner only." });
    nothingHappened();
  });

  it("goes ONLY to the owner's login email, with no CC and not the MasterCare address - even with live sending off", async () => {
    const { json } = await call({ ...base, test_mode: true, to: ALIAS_EMAIL, cc: [...REFERRAL_CC] }, owner());
    expect(json).toMatchObject({ success: true, test_mode: true, sent_to: ["troy@example.com"], cc: [] });

    const body = resendCalls()[0].body;
    expect(body.to).toEqual(["troy@example.com"]);
    expect(body.cc).toBeUndefined();
    expect(JSON.stringify({ to: body.to, cc: body.cc ?? [] })).not.toMatch(/mastercareplan|inbox\.sacseniorcarecrm/);
    expect(body.subject).toBe("[TEST] MC REFERRAL PACKET - ANN WEBB-SMITH");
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
