// @vitest-environment jsdom
// MasterCare Long-Term referral email: the client rules, and the guards that keep the client, the edge function and
// the migration from drifting apart. The edge function's behaviour is proved in
// supabase/functions/_shared/__tests__/mcReferralSend.handler.test.ts; the SQL in
// supabase/tests/mc_lt_referral_send/01_rollback_test.sql.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  REFERRAL_ADL_NOTE, REFERRAL_DOC_TYPE, REFERRAL_OWNER_USER_ID, MAX_NOTE_CHARS,
  stageAllowsReferralSend, isReferralStep, referralDocs, currentReferralDoc, earlierReferralDocs,
  canOfferReferralTestMode, realSends, lastRealSend, sendHeading, sendButtonLabel, sendBlocker,
  groupSends, sizeMeter, splitNotice, formatBytes, newSendId, markedSentWarning,
} from "@/lib/mcReferralSend";
import * as batching from "../../../supabase/functions/_shared/emailBatching.ts";
import { MC_LT_TRACK_ROLES } from "@/lib/mcLongTermTrack";
import { STAGES } from "@/lib/mcLongTermStages";
import { ReferralPreviewBody, ReferralMarkedSentNotice } from "@/components/leads/ReferralSendDialog";
import MasterCareReferralBlock, { SendLogGroup } from "@/components/leads/MasterCareReferralBlock";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

// The dialog module imports the data layer; none of it is used by what is rendered here.
vi.mock("@/api/base44Client", () => ({ base44: { functions: { invoke: vi.fn() } } }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() } }));
vi.mock("@/components/ui/StorageLink", () => ({ default: ({ children }) => children }));

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261201012000_mc_lt_referral_send.sql";
const SHARED = "supabase/functions/_shared/mcReferralSend.ts";
const FUNCTION = "supabase/functions/mc-referral-send/index.ts";
const sql = read(MIGRATION);
const shared = read(SHARED);
const fn = read(FUNCTION);

const arr = (src, re) => [...re.exec(src)[1].matchAll(/"([^"]+)"|'([^']+)'/g)].map((m) => m[1] || m[2]);

describe("drift: the same lists on every side", () => {
  it("the edge function's roles, the client's roles and the SQL helper's roles are the same five", () => {
    const edge = arr(shared, /MC_LT_REFERRAL_ROLES: readonly string\[\] = \[([\s\S]*?)\]/);
    expect(edge.sort()).toEqual([...MC_LT_TRACK_ROLES].sort());
    const helper = sql.slice(sql.indexOf("function public.mc_lt_actor_can_use"));
    const sqlRoles = arr(helper, /any \(array\[([\s\S]*?)\]\)/);
    expect(sqlRoles.sort()).toEqual([...MC_LT_TRACK_ROLES].sort());
  });

  it("the stage list the function uses is the track's stage list", () => {
    const edge = arr(shared, /MC_LT_STAGES: readonly string\[\] = \[([\s\S]*?)\]/);
    expect(edge).toEqual(STAGES.map((s) => s.value));
  });

  it("the document type, the owner id and the ADL note match", () => {
    expect(shared).toContain(`REFERRAL_DOC_TYPE = "${REFERRAL_DOC_TYPE}"`);
    expect(shared).toContain(`OWNER_USER_ID = "${REFERRAL_OWNER_USER_ID}"`);
    expect(sql).toContain(`d.document_type = 'mc_referral'`);
    expect(shared).toContain(`MAX_NOTE_CHARS = ${MAX_NOTE_CHARS}`);
    expect(REFERRAL_ADL_NOTE).toBe(
      "Resident must require assistance with at least two ADLs to meet Anthem's criteria and move forward with the referral.",
    );
  });

  it("the CC is exactly the two protected inbox addresses, Reply-To is the protected senior advisors address", () => {
    expect(arr(shared, /REFERRAL_CC: readonly string\[\] = \[([\s\S]*?)\]/)).toEqual([
      "senioradvisors@secure.sacseniorcarecrm.com",
      "residentservices@secure.sacseniorcarecrm.com",
    ]);
    expect(shared).toContain('REFERRAL_REPLY_TO = "senioradvisors@secure.sacseniorcarecrm.com"');
  });
});

describe("the recipient is not a request parameter", () => {
  it("the function never reads an address from the payload", () => {
    for (const bad of ["payload?.to", "payload?.cc", "payload?.bcc", "payload?.recipient", "payload?.email", "payload.to", "payload.cc"]) {
      expect(fn, bad).not.toContain(bad);
    }
    // To is the payer alias address; the lead must be MasterCare Long-Term by canonical
    expect(fn).toContain("wrap_packet_submission_email");
    expect(fn).toMatch(/mastercare_long_term/);
  });

  it("the function checks the caller BEFORE it reads the body, and gives the check the track roles", () => {
    const callerCheck = fn.indexOf("authorizeWrapPacketCaller(");
    const bodyRead = fn.indexOf("req.json()");
    const serviceClient = fn.indexOf("createClient(supabaseUrl, serviceKey)");
    expect(callerCheck).toBeGreaterThan(0);
    expect(callerCheck).toBeLessThan(bodyRead);
    expect(bodyRead).toBeLessThan(serviceClient);
    expect(fn).toContain("roles: MC_LT_REFERRAL_ROLES");
  });

  it("it deploys on merge: declared in config.toml with JWT verification on, and the file says so", () => {
    expect(read("supabase/config.toml")).toMatch(/\[functions\.mc-referral-send\]\s*\nverify_jwt = true/);
    expect(fn).toMatch(/DEPLOYED ON MERGE/);
    expect(fn).not.toMatch(/HAND-DEPLOYED/);
  });

  it("the base44 route exists and the payload never carries an address", () => {
    const client = read("src/api/base44Client.js");
    expect(client).toMatch(/mcReferralSend:\s*\{\s*edge:\s*"mc-referral-send"\s*\}/);
    const api = read("src/lib/mcReferralSendApi.js");
    for (const bad of ["to:", "cc:", "recipient"]) {
      const calls = api.split("base44.functions.invoke").slice(1).map((s) => s.slice(0, 300)).join("\n");
      expect(calls, bad).not.toContain(bad);
    }
  });
});

describe("the api file", () => {
  it("names only the one route and the one reader, and never a table or storage", () => {
    const api = read("src/lib/mcReferralSendApi.js");
    expect([...api.matchAll(/invoke\("([^"]+)"/g)].map((m) => m[1])).toEqual(["mcReferralSend", "mcReferralSend"]);
    expect([...api.matchAll(/supabase\.rpc\("([^"]+)"/g)].map((m) => m[1])).toEqual(["mc_lt_send_log_list"]);
    expect(api).not.toMatch(/supabase\.from|\.storage|mc_lt_record_referral_send/);
  });
});

describe("the migration is locked down", () => {
  it("the log table: RLS on, no policy, nothing for anon / authenticated", () => {
    expect(sql).toMatch(/alter table public\.mc_lt_send_log enable row level security;/);
    expect(sql).toMatch(/revoke all on table public\.mc_lt_send_log from public, anon, authenticated;/);
    expect(sql).not.toMatch(/create policy/i);
    expect(sql).not.toMatch(/grant [^;]*on table public\.mc_lt_send_log/i);
  });

  it("the writer is callable by service_role ONLY - a browser cannot write 'sent to MasterCare'", () => {
    const sig = /function public\.mc_lt_record_referral_send\(\s*\n?[\s\S]*?\)\s*returns jsonb/.exec(sql);
    expect(sig).toBeTruthy();
    expect(sql).toMatch(/revoke all on function public\.mc_lt_record_referral_send\([^)]*\)\s*from public, anon, authenticated;/);
    expect(sql).toMatch(/grant execute on function public\.mc_lt_record_referral_send\([^)]*\)\s*to service_role;/);
    expect(sql).not.toMatch(/grant execute on function public\.mc_lt_record_referral_send\([^)]*\)\s*to authenticated/);
  });

  it("the helper has no grant; the reader is gated by mc_lt_assert_access like the track's own reader", () => {
    expect(sql).toMatch(/revoke all on function public\.mc_lt_actor_can_use\(uuid\) from public, anon, authenticated;/);
    expect(sql).not.toMatch(/grant execute on function public\.mc_lt_actor_can_use/);
    const reader = sql.slice(sql.indexOf("function public.mc_lt_send_log_list"));
    expect(reader).toMatch(/perform public\.mc_lt_assert_access\(p_lead_id\)/);
    expect(reader).toMatch(/revoke all on function public\.mc_lt_send_log_list\(uuid\) from public, anon;/);
  });

  it("the writer re-checks the actor, the lead, the stage and the document itself, and stamps through effective_actor_uuid", () => {
    const w = sql.slice(sql.indexOf("function public.mc_lt_record_referral_send"), sql.indexOf("function public.mc_lt_send_log_list"));
    expect(w).toMatch(/mc_lt_actor_can_use\(p_actor\)/);
    expect(w).toMatch(/public\.is_mc_lt_lead\(p_lead_id\)/);
    expect(w).toMatch(/array_position\(v_stages, v_t\.stage\) < array_position\(v_stages, 'referral_packet'\)/);
    expect(w).toMatch(/d\.document_type = 'mc_referral'/);
    expect(w).toMatch(/v_actor\s+uuid := public\.effective_actor_uuid\(p_actor\)/);
    expect(w).toMatch(/The referral was already sent\. Confirm "Resend"/);
  });

  it("the first stamp wins; only a stamp made by a TEST row may be replaced, by a real send", () => {
    const w = sql.slice(sql.indexOf("function public.mc_lt_record_referral_send"));
    expect(w).toMatch(/v_t\.referral_sent_at is null\s+or \(not v_test and not v_prior_real and exists \(/);
    expect(w).toMatch(/test_mode and stamped_track/);
  });

  it("stamps only on the LAST email; emails are recorded in order; an unfinished send is not 'already sent'", () => {
    const w = sql.slice(sql.indexOf("function public.mc_lt_record_referral_send"));
    expect(w).toMatch(/v_final := \(p_part_no = p_part_count\)/);
    expect(w).toMatch(/v_stamp := v_final and \(/);
    expect(w).toMatch(/if p_part_no <> v_done \+ 1 then[\s\S]*?Parts are recorded in order/);
    expect(w).toMatch(/>= l\.part_count/);
    expect(sql).toMatch(/constraint mc_lt_send_log_group_part_uniq unique \(send_group, part_no\)/);
    expect(sql).toMatch(/constraint mc_lt_send_log_part_check check \(part_count >= 1 and part_no between 1 and part_count\)/);
  });

  it("a send does not advance the stage or touch lead.status", () => {
    const w = sql.slice(sql.indexOf("function public.mc_lt_record_referral_send"));
    expect(w).not.toMatch(/set\s+stage\b/);
    expect(w).not.toMatch(/update public\.lead\b/);
  });
});

describe("client rules", () => {
  const doc = (id, uploaded_at, o = {}) => ({ id, document_type: "mc_referral", file_url: `https://x/${id}`, uploaded_at, document_name: id, ...o });

  it("sending is possible from Submit Referral Packet on, not before", () => {
    expect(stageAllowsReferralSend({ stage: "verify_eligibility" })).toBe(false);
    for (const s of ["referral_packet", "wrap_packet", "approved"]) expect(stageAllowsReferralSend({ stage: s })).toBe(true);
    expect(stageAllowsReferralSend(null)).toBe(false);
    expect(isReferralStep({ stage: "referral_packet" })).toBe(true);
    expect(isReferralStep({ stage: "wrap_packet" })).toBe(false);
  });

  it("the newest mc_referral row is current; replaced rows are history, other types and file-less rows ignored", () => {
    const docs = [
      doc("a", "2026-11-01T00:00:00Z"), doc("c", "2026-11-03T00:00:00Z"), doc("b", "2026-11-02T00:00:00Z"),
      { id: "x", document_type: "h_and_p", file_url: "u", uploaded_at: "2026-12-01T00:00:00Z" },
      doc("nofile", "2026-12-02T00:00:00Z", { file_url: null }),
    ];
    expect(currentReferralDoc(docs).id).toBe("c");
    expect(referralDocs(docs).map((d) => d.id)).toEqual(["c", "b", "a"]);
    expect(earlierReferralDocs(docs).map((d) => d.id)).toEqual(["b", "a"]);
    expect(currentReferralDoc([])).toBeNull();
    expect(currentReferralDoc(undefined)).toBeNull();
  });

  it("every signed-in seat is offered test mode (it only ever goes to their own email)", () => {
    expect(canOfferReferralTestMode(REFERRAL_OWNER_USER_ID)).toBe(true);
    expect(canOfferReferralTestMode("someone-else")).toBe(true);
    expect(canOfferReferralTestMode(null)).toBe(false);
  });

  it("test sends never count as 'already sent'; an unfinished send does not either", () => {
    const row = (o) => ({ id: o.id, send_group: o.g, part_no: o.n ?? 1, part_count: o.of ?? 1, test_mode: !!o.test, is_resend: !!o.resend, sent_at: o.at, sent_by: "u" });
    const sends = [
      row({ id: "4", g: "G3", n: 1, of: 3, at: "2026-12-03T10:00:00Z" }),                    // real, stopped after 1 of 3
      row({ id: "3", g: "G2", at: "2026-12-02T10:00:00Z", resend: true }),                    // real resend, complete
      row({ id: "2", g: "G1", at: "2026-12-01T10:00:00Z" }),                                   // real, complete
      row({ id: "1", g: "GT", at: "2026-12-04T10:00:00Z", test: true }),                       // test
    ];
    expect(realSends(sends).map((g) => g.send_group)).toEqual(["G3", "G2", "G1"]);
    expect(lastRealSend(sends).send_group).toBe("G2");                                          // the unfinished G3 is skipped
    expect(lastRealSend([row({ id: "9", g: "T", test: true, at: "x" })])).toBeNull();
    expect(lastRealSend([row({ id: "9", g: "U", n: 1, of: 2, at: "x" })])).toBeNull();
  });

  it("rows fold into sends: parts in order, complete only when every email is logged", () => {
    const rows = [
      { id: "b", send_group: "G", part_no: 2, part_count: 3, test_mode: false, sent_at: "2026-12-01T10:00:05Z", sent_by: "u" },
      { id: "a", send_group: "G", part_no: 1, part_count: 3, test_mode: false, sent_at: "2026-12-01T10:00:00Z", sent_by: "u" },
    ];
    const [g] = groupSends(rows);
    expect(g.parts.map((p) => p.id)).toEqual(["a", "b"]);
    expect(g).toMatchObject({ part_count: 3, complete: false, test_mode: false });
    expect(sendHeading(g)).toBe("Send stopped after email 2 of 3 - NOT marked as sent");
    const done = groupSends([...rows, { id: "c", send_group: "G", part_no: 3, part_count: 3, test_mode: false, sent_at: "2026-12-01T10:00:09Z", sent_by: "u" }]);
    expect(done[0].complete).toBe(true);
    expect(sendHeading(done[0])).toBe("Referral sent");
    expect(sendHeading({ test_mode: true, part_count: 1 })).toMatch(/TEST/);
    expect(sendHeading({ test_mode: false, complete: true, is_resend: true, part_count: 1 })).toBe("Referral sent again");
    expect(groupSends(null)).toEqual([]);
  });

  it("the send button is blocked until the server's preview says it may go", () => {
    const ok = { live_enabled: true, already_sent: null };
    expect(sendBlocker({ preview: null })).toMatch(/Loading/);
    expect(sendBlocker({ preview: ok })).toBeNull();
    expect(sendBlocker({ preview: { ...ok, live_enabled: false } })).toMatch(/not switched on/);
    expect(sendBlocker({ preview: { ...ok, live_enabled: false }, testMode: true })).toBeNull();
    const sent = { ...ok, already_sent: { sent_at: "x" } };
    expect(sendBlocker({ preview: sent })).toMatch(/already sent/);
    expect(sendBlocker({ preview: sent, resendConfirmed: true })).toBeNull();
    expect(sendBlocker({ preview: sent, testMode: true })).toBeNull();
    expect(sendBlocker({ preview: ok, pending: true })).toBe("Sending...");
    expect(sendButtonLabel({ testMode: false, alreadySent: true })).toBe("Resend to MasterCare");
    expect(sendButtonLabel({ testMode: true, alreadySent: true })).toMatch(/TEST/);
  });
});

const MB = 1048576;
const part = (n, subject, files) => ({
  part_no: n, subject, body: "Hello,\n\nPlease find the attached packet for processing.\n\nThank you,\nMike Her",
  attachments: files.map(([name, mb], i) => ({ document_id: `d${n}${i}`, name, size_bytes: mb * MB })),
});
const previewOf = (parts, o = {}) => ({
  to: ["notification@mastercareplan.com"],
  cc: ["senioradvisors@secure.sacseniorcarecrm.com", "residentservices@secure.sacseniorcarecrm.com"],
  reply_to: "senioradvisors@secure.sacseniorcarecrm.com",
  part_count: parts.length, parts, total_bytes: parts.flatMap((p) => p.attachments).reduce((n, a) => n + a.size_bytes, 0),
  limit_bytes: 18 * MB, ...o,
});

describe("the preview shows everything before the button works", () => {
  it("To, CC, Reply-To, subject, body, the attachment name and a size meter", () => {
    const html = renderToStaticMarkup(React.createElement(ReferralPreviewBody, {
      preview: previewOf([part(1, "MC REFERRAL PACKET - FRANKIE KESTREL", [["MC Referral Frankie Kestrel.pdf", 2]])]),
    }));
    for (const s of [
      "notification@mastercareplan.com", "senioradvisors@secure.sacseniorcarecrm.com",
      "residentservices@secure.sacseniorcarecrm.com", "MC REFERRAL PACKET - FRANKIE KESTREL",
      "Please find the attached packet for processing.", "MC Referral Frankie Kestrel.pdf", "2.0 MB",
      "2.0 MB of 18.0 MB per email",
    ]) expect(html).toContain(s);
    expect(html).not.toMatch(/will send as/);
  });

  it("more than one email: says 'This will send as 3 emails.', numbers every subject, lists each email's files", () => {
    const html = renderToStaticMarkup(React.createElement(ReferralPreviewBody, {
      preview: previewOf([
        part(1, "MC REFERRAL PACKET - FRANKIE KESTREL (1 of 3)", [["a.pdf", 12], ["b.pdf", 5]]),
        part(2, "MC REFERRAL PACKET - FRANKIE KESTREL (2 of 3)", [["c.pdf", 17]]),
        part(3, "MC REFERRAL PACKET - FRANKIE KESTREL (3 of 3)", [["d.pdf", 9]]),
      ]),
    }));
    expect(html).toContain("This will send as 3 emails.");
    for (const x of ["(1 of 3)", "(2 of 3)", "(3 of 3)", "a.pdf", "b.pdf", "c.pdf", "d.pdf", "43.0 MB in total, over the 18.0 MB limit for one email - split across 3 emails"]) {
      expect(html).toContain(x);
    }
  });
});

describe("size meter and wording match the server's helper", () => {
  it("the same bytes read the same on both sides", () => {
    for (const n of [0, 1, 1023, 1024, 500000, MB, 18 * MB, 18 * MB + 1, 43 * MB, null, undefined, NaN]) {
      expect(formatBytes(n), String(n)).toBe(batching.formatBytes(n));
    }
    for (const n of [1, 2, 3, 10]) expect(splitNotice(n)).toBe(batching.splitNotice(n));
    expect(splitNotice(1)).toBeNull();
  });

  it("the budget is 18 MB of RAW attachment per email, in the helper the Wrap packet will share", () => {
    expect(batching.MAX_EMAIL_RAW_BYTES).toBe(18 * MB);
    expect(read("supabase/functions/_shared/emailBatching.ts")).toMatch(/MAX_EMAIL_RAW_BYTES = 18 \* 1024 \* 1024/);
    expect(read("supabase/functions/mc-referral-send/index.ts")).toContain('from "../_shared/emailBatching.ts"');
  });

  it("the meter: a bar for one email, a split message when over, never above 100%", () => {
    expect(sizeMeter(9 * MB, 18 * MB, 1)).toEqual({ pct: 50, split: false, text: "9.0 MB of 18.0 MB per email" });
    expect(sizeMeter(36 * MB, 18 * MB, 2)).toMatchObject({ pct: 100, split: true });
    expect(sizeMeter(0, 18 * MB, 1).pct).toBe(0);
    expect(sizeMeter(5, 0, 1).pct).toBe(0);
  });

  it("the oversize wording is the owner's, word for word, and says nothing about links", () => {
    expect(batching.FILE_TOO_BIG_MESSAGE).toBe("This file is too big to email. Compress it and upload it again, or send it outside the CRM.");
    expect(read("supabase/functions/mc-referral-send/index.ts")).not.toMatch(/Download them here|too large to attach/);
  });
});

describe("the log shows each send, and an unfinished one plainly", () => {
  const rows = [1, 2].map((n) => ({
    id: `r${n}`, send_group: "G", part_no: n, part_count: 3, test_mode: false, is_resend: false,
    to_email: "notification@mastercareplan.com", cc_emails: [], subject: `MC REFERRAL PACKET - FRANKIE KESTREL (${n} of 3)`,
    document_ids: [`d${n}`], document_names: [`f${n}.pdf`], sent_by: "u", sent_at: `2026-12-01T10:00:0${n}Z`,
  }));
  it("names the email that has not gone out and offers to continue", () => {
    const [g] = groupSends(rows);
    const html = renderToStaticMarkup(React.createElement(SendLogGroup, { group: g, names: new Map(), docsById: new Map() }));
    expect(html).toContain("INCOMPLETE");
    expect(html).toContain("Send stopped after email 2 of 3 - NOT marked as sent");
    expect(html).toContain("Email 3 of 3 has not been sent");
    expect(html).toContain("Email 1 of 3: ");
    expect(html).toContain("Email 2 of 3: ");
  });
});

describe("the card's referral block, by stage", () => {
  const block = (stage) => renderToStaticMarkup(
    React.createElement(
      QueryClientProvider, { client: new QueryClient() },
      React.createElement(MemoryRouter, null,
        React.createElement(MasterCareReferralBlock, { leadId: "l-1", track: { stage }, names: new Map() })),
    ),
  );

  it("the fill-out-the-form link stays in the same tab, and Save / Back on the form return to the lead", () => {
    const html = block("referral_packet");
    expect(html).toContain('href="/documents?generator=mc_ecm_referral&amp;lead=l-1"');
    const link = html.slice(html.lastIndexOf("<a", html.indexOf("generator=mc_ecm_referral")), html.indexOf("generator=mc_ecm_referral"));
    expect(link).not.toContain("_blank");
    const docs = fs.readFileSync(path.resolve(__dirname, "../../pages/Documents.jsx"), "utf8");
    expect(docs).toMatch(/data\?\.type === "mc_ecm_referral" && fromLead\) \{\s*navigate\(`\/leads\/\$\{fromLead\}`\)/);
    expect(docs).toMatch(/onBack: \(\) => navigate\(`\/leads\/\$\{refLead\}`\)/);
  });

  it("at Submit Referral Packet: the ADL requirement, the upload and the send button", () => {
    const html = block("referral_packet");
    expect(html).toContain("Resident must require assistance with at least two ADLs to meet Anthem&#x27;s criteria and move forward with the referral.");
    expect(html).toContain("Upload referral document");
    expect(html).toContain("Preview and send");
    expect(html).toContain("No referral document uploaded yet.");
  });

  it("before that stage nothing shows; after it the note and the buttons are gone (the log stays)", () => {
    expect(block("verify_eligibility")).toBe("");
    const later = block("wrap_packet");
    expect(later).not.toContain("ADLs");
    expect(later).not.toContain("Preview and send");
    expect(later).toContain("Referral packet");
  });
});

describe("where the pieces are mounted", () => {
  it("the card mounts the referral block only through the card, and the generic documents list hides mc_referral", () => {
    expect(read("src/components/leads/MasterCareLongTermCard.jsx")).toContain("<MasterCareReferralBlock");
    expect(read("src/components/assessment/LeadDocumentsSection.jsx")).toContain('d.document_type !== "mc_referral"');
    expect(read("src/components/leads/MasterCareReferralBlock.jsx")).toContain("REFERRAL_ADL_NOTE");
  });

  it("nothing in ConvertToResidentDialog copies lead documents (carry-over is a later PR)", () => {
    expect(read("src/components/leads/ConvertToResidentDialog.jsx")).not.toMatch(/lead_document|LeadDocument/);
  });
});


// ══ Follow-up to #1285: attachment bound to the lead, one send at a time, one email per send ═══════════════════════════
const HARDENING = "supabase/migrations/20261212060600_mc_lt_referral_hardening.sql";
const hsql = read(HARDENING);

describe("the send id (one per opening of the dialog)", () => {
  it("is a UUID, and every call makes a new one", () => {
    const a = newSendId(); const b = newSendId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });
  it("the dialog makes one per opening, reuses it for every press, and the API sends it as send_id", () => {
    const dlg = read("src/components/leads/ReferralSendDialog.jsx");
    expect(dlg).toContain("const sendIdRef = useRef(newSendId())");
    expect(dlg).toMatch(/useEffect\(\(\) => \{ if \(open\) sendIdRef\.current = newSendId\(\); \}, \[open\]\)/);
    expect(dlg).toContain("sendId: sendIdRef.current");
    const api = read("src/lib/mcReferralSendApi.js");
    expect(api).toContain("send_id: sendId");
    expect(api.split("send_id: sendId").length - 1).toBe(1);               // sent on the send only, never on the preview
  });
});

describe("review of #1289: a test send and a live send never share a send id", () => {
  it("the owner's test checkbox mints a new send id every time it changes", () => {
    const dlg = read("src/components/leads/ReferralSendDialog.jsx");
    const at = dlg.indexOf("checked={testMode}");
    expect(at).toBeGreaterThan(-1);
    const handler = dlg.slice(at, dlg.indexOf("/>", at));
    expect(handler).toContain("setTestMode(e.target.checked)");
    expect(handler).toContain("sendIdRef.current = newSendId()");
  });
});

describe("the 'already marked as sent' warning is a warning, never a block", () => {
  it("shows only when the server reports a stamp with no real send on file", () => {
    expect(markedSentWarning({ referral_marked_sent: { at: "2026-11-30T19:40:13Z" } })).toMatch(/already marked as "referral sent"/);
    expect(markedSentWarning({ referral_marked_sent: null })).toBeNull();
    expect(markedSentWarning({})).toBeNull();
    expect(markedSentWarning(null)).toBeNull();
  });
  it("renders the notice, and nothing when there is none", () => {
    const withIt = renderToStaticMarkup(React.createElement(ReferralMarkedSentNotice, { preview: { referral_marked_sent: { at: "x" } } }));
    expect(withIt).toContain("Make sure MasterCare has not already received the referral");
    expect(renderToStaticMarkup(React.createElement(ReferralMarkedSentNotice, { preview: { referral_marked_sent: null } }))).toBe("");
  });
  it("does not change when the send button is allowed", () => {
    const ok = { live_enabled: true, already_sent: null, referral_marked_sent: { at: "x" } };
    expect(sendBlocker({ preview: ok })).toBeNull();                        // a stamp alone never blocks
  });
});

describe("the function applies the review's fixes in the right order", () => {
  const fn2 = read("supabase/functions/mc-referral-send/index.ts");
  it("the own-folder check comes BEFORE anything is signed", () => {
    expect(fn2.indexOf("isOwnLeadObject(parsed, leadId)")).toBeGreaterThan(0);
    expect(fn2.indexOf("isOwnLeadObject(parsed, leadId)")).toBeLessThan(fn2.indexOf(".createSignedUrl("));
  });
  it("the lock is taken BEFORE the send log is read and released in a finally block", () => {
    const acquire = fn2.indexOf('"mc_lt_send_lock_acquire"');
    expect(acquire).toBeGreaterThan(0);
    expect(acquire).toBeLessThan(fn2.indexOf('.from("mc_lt_send_log")'));
    expect(fn2).toMatch(/\} finally \{[\s\S]*mc_lt_send_lock_release/);
  });
  it("live sending is checked BEFORE the lock, and the real-send gate is unchanged ('on' only)", () => {
    expect(fn2.indexOf("!plan.test_mode && !liveEnabled")).toBeLessThan(fn2.indexOf('"mc_lt_send_lock_acquire"'));
    expect(fn2).toContain('Deno.env.get("MC_REFERRAL_LIVE_SEND") === "on"');
  });
  it("every email carries our own send key, goes out protected only, and a retry cannot skip the 'already recorded' check", () => {
    expect(fn2).toContain("sendKey: key,");
    expect(fn2).toContain("sendProtected(");
    expect(fn2).not.toMatch(/api\.resend\.com|RESEND_API_KEY/);
    expect(fn2.indexOf("already_recorded: true")).toBeLessThan(fn2.indexOf("alreadySent && !continuingOwnSend"));
  });
  it("who can call and where it goes did not change", () => {
    expect(fn2).toContain("roles: MC_LT_REFERRAL_ROLES");
    expect(fn2.indexOf("authorizeWrapPacketCaller(")).toBeLessThan(fn2.indexOf("req.json()"));
    for (const bad of ["payload?.to", "payload?.cc", "payload?.bcc", "payload?.recipient"]) expect(fn2, bad).not.toContain(bad);
  });
});

describe("migration 20261212060600: the same rules held in the database", () => {
  it("lead_document: an mc_referral row must sit in resident-documents under its OWN lead id (and nothing else is constrained)", () => {
    expect(hsql).toMatch(/add constraint lead_document_mc_referral_own_folder_check/);
    expect(hsql).toMatch(/document_type is distinct from 'mc_referral'\s*\n\s*or \(/);                 // every other type passes
    expect(hsql).toContain("resident-documents/'");
    expect(hsql).toMatch(/\|\| lead_id::text/);
    expect(hsql).toMatch(/lead_id is not null\s*\n\s*and file_url is not null/);                      // NULL cannot sneak past a CHECK
    expect(hsql).toMatch(/'\/\[a-z0-9\]\[a-z0-9\._-\]\*\$'/);                                           // one plain file name, no sub-folder, no ..
    expect(hsql).not.toMatch(/\bvalidate\b|not valid/i);
  });
  it("the lock table is locked down: RLS on, no policy, nothing for anon / authenticated", () => {
    expect(hsql).toMatch(/alter table public\.mc_lt_send_lock enable row level security;/);
    expect(hsql).toMatch(/revoke all on table public\.mc_lt_send_lock from public, anon, authenticated;/);
    expect(hsql).not.toMatch(/create policy/i);
    expect(hsql).not.toMatch(/grant [^;]*on table public\.mc_lt_send_lock/i);
  });
  it("both lock functions are callable by service_role ONLY", () => {
    for (const sig of ["mc_lt_send_lock_acquire\\(uuid, uuid, uuid, boolean, integer\\)", "mc_lt_send_lock_release\\(uuid, uuid\\)"]) {
      expect(hsql).toMatch(new RegExp(`revoke all on function public\\.${sig} from public, anon, authenticated;`));
      expect(hsql).toMatch(new RegExp(`grant execute on function public\\.${sig} to service_role;`));
      expect(hsql).not.toMatch(new RegExp(`grant execute on function public\\.${sig} to authenticated`));
    }
  });
  it("taking the lock is one atomic statement that can only take over an EXPIRED row; release needs lead AND send id", () => {
    expect(hsql).toMatch(/on conflict \(lead_id\) do update[\s\S]*?where l\.expires_at <= now\(\)/);
    expect(hsql).toMatch(/delete from public\.mc_lt_send_lock where lead_id = p_lead_id and send_group = p_send_group/);
    expect(hsql).toMatch(/least\(greatest\(coalesce\(p_ttl_seconds, 600\), 30\), 1800\)/);          // 10 minutes by default, bounded
  });
  it("it re-checks the same five roles and the same MasterCare Long-Term lead gate", () => {
    const acquire = hsql.slice(hsql.indexOf("function public.mc_lt_send_lock_acquire"), hsql.indexOf("function public.mc_lt_send_lock_release"));
    expect(acquire).toMatch(/mc_lt_actor_can_use\(p_actor\)/);
    expect(acquire).toMatch(/public\.is_mc_lt_lead\(p_lead_id\)/);
  });
  it("touches nothing about the live-send gate, recipients or the writer", () => {
    expect(hsql).not.toMatch(/mc_lt_record_referral_send|MC_REFERRAL_LIVE_SEND|wrap_packet_submission_email/);
  });
});
