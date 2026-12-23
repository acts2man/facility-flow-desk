// @vitest-environment jsdom
// MasterCare Long-Term Wrap packet on the lead: uploads, the send (packet "wrap" of mc-referral-send) and the
// MasterCare Score check-off. Pins the document-type list in its three places, the pick rules on both sides, the
// Pacific time handling, and the safety properties of the migration and the edge function.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  LEAD_WRAP_DOCS, LEAD_WRAP_DOC_TYPES, LEAD_WRAP_REQUIRED, isWrapStep, missingWrapDocs, pacificLocalInputNow,
  pacificLocalToIso, wrapBlockVisible, wrapSlots,
} from "@/lib/leadWrapPacket";
import * as wrapTs from "../../../supabase/functions/_shared/mcWrapSend.ts";
import { groupSends, markedSentWarning, sendBlocker, sendHeading, sendsOfKind } from "@/lib/mcReferralSend";
import { eventHeading } from "@/lib/mcLongTermTrackView";
import { McScoreCheckOff } from "@/components/leads/MasterCareWrapBlock";

// The block imports the data layer; none of it is used by what is rendered here.
vi.mock("@/api/base44Client", () => ({ base44: { functions: { invoke: vi.fn() }, entities: {} } }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() } }));
vi.mock("@/components/ui/StorageLink", () => ({ default: ({ children }) => children }));

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = read("supabase/migrations/20261215210000_mc_lt_wrap_packet_send.sql");
const FN = read("supabase/functions/mc-referral-send/index.ts");

const doc = (id, type, at, extra = {}) => ({ id, document_type: type, file_url: `https://x/${id}`, uploaded_at: at, ...extra });

describe("the document types agree in all three places", () => {
  it("SQL, edge function and client list the same types in the same order", () => {
    const m = /function public\.mc_lt_wrap_doc_types\(\)[\s\S]*?array\[([^\]]+)\]/.exec(MIGRATION);
    expect(m).toBeTruthy();
    const sqlTypes = [...m[1].matchAll(/'([a-z_0-9]+)'/g)].map((x) => x[1]);
    expect(sqlTypes).toEqual([...wrapTs.LEAD_WRAP_DOC_TYPES]);
    expect(LEAD_WRAP_DOC_TYPES).toEqual([...wrapTs.LEAD_WRAP_DOC_TYPES]);
  });
  it("the required three agree with the database's final-email check", () => {
    expect(LEAD_WRAP_REQUIRED).toEqual(["lic_602", "rate_justification", "poi_charity_letter"]);
    expect([...wrapTs.LEAD_WRAP_REQUIRED]).toEqual(LEAD_WRAP_REQUIRED);
    for (const t of LEAD_WRAP_REQUIRED) expect(MIGRATION).toContain(`'${t}'`);
  });
  it("multi-file types agree", () => {
    expect(LEAD_WRAP_DOCS.filter((d) => d.multi).map((d) => d.type)).toEqual([...wrapTs.LEAD_WRAP_MULTI]);
  });
  it("the MC Scorecard is a check-off, never an upload or an attachment", () => {
    expect(LEAD_WRAP_DOC_TYPES).not.toContain("mc_scorecard");
  });
});

describe("what goes in the email: the card and the server pick the same files", () => {
  const docs = [
    doc("a", "lic_602", "2026-12-01T10:00:00Z"),
    doc("b", "lic_602", "2026-12-02T10:00:00Z"),
    doc("c", "rate_justification", "2026-12-01T10:00:00Z"),
    doc("d", "poi_charity_letter", "2026-12-01T10:00:00Z"),
    doc("e", "poi_charity_letter", "2026-12-03T10:00:00Z"),
    doc("f", "wrap_packet_other", "2026-12-01T10:00:00Z"),
    doc("g", "mc_referral", "2026-12-01T10:00:00Z"),
    doc("h", "medications_list", "2026-12-01T10:00:00Z", { file_url: null }),
  ];
  it("newest of a single-file type, every file of a multi-file type, nothing else", () => {
    const server = wrapTs.pickWrapDocs(docs).map((d) => d.id).sort();
    const client = wrapSlots(docs).flatMap((s) => s.sent.map((d) => d.id)).sort();
    expect(server).toEqual(["b", "c", "d", "e", "f"]);
    expect(client).toEqual(server);
  });
  it("older single-file versions are history", () => {
    expect(wrapSlots(docs).find((s) => s.type === "lic_602").earlier.map((d) => d.id)).toEqual(["a"]);
  });
  it("missing required documents are named on both sides", () => {
    const only602 = [doc("a", "lic_602", "2026-12-01T10:00:00Z")];
    expect(missingWrapDocs(only602)).toEqual(["Rate Justification letter", "Proof of income or charity letter"]);
    expect(wrapTs.missingRequired(wrapTs.pickWrapDocs(only602))).toEqual(["Rate Justification letter", "Proof of income or charity letter"]);
    expect(missingWrapDocs(docs)).toEqual([]);
  });
  it("the server compares document sets ignoring order and case", () => {
    expect(wrapTs.sameDocumentSet(["B", "a"], ["a", "b"])).toBe(true);
    expect(wrapTs.sameDocumentSet(["a"], ["a", "b"])).toBe(false);
    expect(wrapTs.sameDocumentSet("a", ["a"])).toBe(false);
  });
});

describe("stages", () => {
  it("the block shows at Submit Wrap Packet and Approved, and is editable only at Submit Wrap Packet", () => {
    for (const [stage, vis, edit] of [["verify_eligibility", false, false], ["referral_packet", false, false], ["wrap_packet", true, true], ["approved", true, false]]) {
      expect(wrapBlockVisible({ stage })).toBe(vis);
      expect(isWrapStep({ stage })).toBe(edit);
      expect(wrapTs.wrapStageAllowsSend(stage)).toBe(edit);
    }
  });
});

describe("Pacific time for the MasterCare Score", () => {
  it("round-trips in standard and daylight time", () => {
    expect(pacificLocalToIso("2026-12-14T10:30")).toBe("2026-12-14T18:30:00.000Z");
    expect(pacificLocalToIso("2026-07-04T10:30")).toBe("2026-07-04T17:30:00.000Z");
    expect(pacificLocalInputNow(new Date("2026-12-14T18:30:00Z"))).toBe("2026-12-14T10:30");
    expect(pacificLocalToIso("")).toBeNull();
    expect(pacificLocalToIso("not a date")).toBeNull();
  });
  it("shows who and when once checked off, and the input otherwise", () => {
    const done = renderToStaticMarkup(
      <McScoreCheckOff track={{ mc_score_completed_at: "2026-12-14T18:30:00Z", mc_score_completed_by: "u1", mc_score_recorded_at: "2026-12-14T19:00:00Z" }}
        names={new Map([["u1", "Mike Her"]])} editable onRecord={() => {}} />,
    );
    expect(done).toContain("MasterCare Score completed");
    expect(done).toContain("Mike Her");
    const open = renderToStaticMarkup(<McScoreCheckOff track={{}} names={new Map()} editable onRecord={() => {}} />);
    expect(open).toContain('type="datetime-local"');
    expect(open).toContain("Mark MasterCare Score completed");
  });
});

describe("the send log keeps the two packets apart", () => {
  const rows = [
    { id: "1", kind: "referral", send_group: "g1", part_no: 1, part_count: 1, test_mode: false, sent_at: "2026-12-01" },
    { id: "2", kind: "wrap", send_group: "g2", part_no: 1, part_count: 1, test_mode: false, sent_at: "2026-12-05" },
    { id: "3", send_group: "g0", part_no: 1, part_count: 1, test_mode: false, sent_at: "2026-11-01" },
  ];
  it("a row with no kind is an older referral row", () => {
    expect(sendsOfKind(rows, "referral").map((r) => r.id)).toEqual(["1", "3"]);
    expect(sendsOfKind(rows, "wrap").map((r) => r.id)).toEqual(["2"]);
  });
  it("headings name the packet", () => {
    expect(sendHeading(groupSends(sendsOfKind(rows, "wrap"))[0])).toBe("Wrap packet sent");
    expect(sendHeading(groupSends(sendsOfKind(rows, "referral"))[0])).toBe("Referral sent");
  });
  it("timeline headings for the new events", () => {
    expect(eventHeading({ event_type: "wrap_sent" })).toBe("Wrap packet emailed");
    expect(eventHeading({ event_type: "mc_score_completed" })).toBe("MasterCare Score completed");
  });
  it("wording follows the packet", () => {
    expect(markedSentWarning({ packet: "wrap", referral_marked_sent: { at: "x" } })).toContain("Wrap packet submitted");
    expect(sendBlocker({ preview: { live_enabled: true, already_sent: true }, testMode: false, resendConfirmed: false, word: "Wrap packet" }))
      .toBe("This Wrap packet was already sent. Tick the box to confirm you want to send it again.");
  });
});

describe("the edge function's wrap path", () => {
  it("accepts only referral or wrap, defaulting to the referral", () => {
    expect(FN).toContain('payload?.packet == null ? "referral"');
    expect(FN).toContain('if (packetRaw !== "referral" && packetRaw !== "wrap") return json({ success: false, error: "Unknown packet." });');
  });
  it("records a wrap send with its own recorder and counts only its own log rows", () => {
    expect(FN).toContain('const recorder = isWrap ? "mc_lt_record_wrap_send" : "mc_lt_record_referral_send";');
    expect(FN).toContain('String(r.kind ?? "referral") === packet');
  });
  it("every wrap document must be this lead's own file, checked before signing", () => {
    const loop = FN.slice(FN.indexOf("for (const d of selected)"), FN.indexOf("createSignedUrl"));
    expect(loop).toContain("isOwnLeadObject(parsed, leadId)");
  });
  it("the Wrap packet has its own Resend keys; the referral's are unchanged", () => {
    const shared = read("supabase/functions/_shared/mcReferralSend.ts");
    expect(shared).toContain('args.packet === "wrap" ? "mc-wrap" : "mc-referral"');
    expect(FN).toContain("testMode: plan.test_mode, to: plan.to, cc: plan.cc, packet,");
  });
});

describe("the migration", () => {
  it("the wrap recorder and the score are granted to the right roles only", () => {
    expect(MIGRATION).toMatch(/revoke all on function public\.mc_lt_record_wrap_send\([^)]*\) from public, anon, authenticated;/);
    expect(MIGRATION).toMatch(/grant execute on function public\.mc_lt_record_wrap_send\([^)]*\) to service_role;/);
    expect(MIGRATION).toMatch(/grant execute on function public\.mc_lt_record_mc_score\([^)]*\) to authenticated;/);
  });
  it("the referral's earlier-send checks count referral rows only", () => {
    expect(MIGRATION).toContain("l.kind = 'referral'");
  });
});
