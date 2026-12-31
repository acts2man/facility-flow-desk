import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildNavigatorUpdatePlan, navigatorUpdateBlocker, navigatorUpdateBody, navigatorUpdateIdempotencyKey,
  navigatorUpdateSubject,
} from "../mcNavigatorUpdate.ts";
import { REFERRAL_CC } from "../mcReferralSend.ts";

const track = { wrap_submitted_at: "2026-12-20T18:00:00Z", wrap_approved_at: null, navigator_name: "Pat Navigator", navigator_email: "nav@example.org" };
const base = { navigatorEmail: "nav@example.org", navigatorName: "Pat Navigator", senderEmail: "me@example.org", senderName: "Jose A", firstName: "test", lastName: "lead", note: "" };

describe("Navigator update email rules", () => {
  it("only after the Wrap is submitted, before it is approved, with a Navigator email", () => {
    expect(navigatorUpdateBlocker(track)).toBeNull();
    expect(navigatorUpdateBlocker(null)).toMatch(/no MasterCare Long-Term track/);
    expect(navigatorUpdateBlocker({ ...track, wrap_submitted_at: null })).toMatch(/Submit the Wrap packet first/);
    expect(navigatorUpdateBlocker({ ...track, wrap_approved_at: "2026-12-21T00:00:00Z" })).toMatch(/already approved/);
    expect(navigatorUpdateBlocker({ ...track, navigator_email: " " })).toMatch(/Add the Navigator's email/);
    expect(navigatorUpdateBlocker({ ...track, navigator_email: "a@b, c@d" })).toMatch(/does not look right/);
  });

  it("live: To is the saved Navigator, CC the two inboxes; the body asks for an update and missing documents", () => {
    const p = buildNavigatorUpdatePlan({ ...base, testMode: false });
    expect(p.to).toEqual(["nav@example.org"]);
    expect(p.cc).toEqual([...REFERRAL_CC]);
    expect(p.subject).toBe("CASE UPDATE REQUEST - TEST LEAD");
    expect(p.text).toMatch(/^Hello Pat Navigator,/);
    expect(p.text).toMatch(/update on where the case stands/);
    expect(p.text).toMatch(/any other documents/);
  });

  it("test: only the sender, no CC, [TEST] subject and a banner", () => {
    const p = buildNavigatorUpdatePlan({ ...base, testMode: true });
    expect(p.to).toEqual(["me@example.org"]);
    expect(p.cc).toEqual([]);
    expect(p.subject.startsWith("[TEST] ")).toBe(true);
    expect(p.text).toMatch(/NOT SENT TO MASTERCARE/);
    expect(p.intended_to).toBe("nav@example.org");
  });

  it("names cannot break the subject line", () => {
    expect(navigatorUpdateSubject("A\r\nBcc: x@y", "Z")).not.toMatch(/[\r\n]/);
    expect(navigatorUpdateBody({ navigatorName: "", firstName: "", lastName: "", senderName: "", note: "hi" })).toMatch(/^Hello,\n/);
  });

  it("the key differs for test and live, and is stable for a retry", async () => {
    const a = await navigatorUpdateIdempotencyKey({ leadId: "L", sendId: "S", testMode: false, to: ["x@y"] });
    expect(await navigatorUpdateIdempotencyKey({ leadId: "L", sendId: "S", testMode: false, to: ["X@Y "] })).toBe(a);
    expect(await navigatorUpdateIdempotencyKey({ leadId: "L", sendId: "S", testMode: true, to: ["x@y"] })).not.toBe(a);
  });
});

describe("migration 20261229013000", () => {
  const sql = readFileSync("supabase/migrations/20261229013000_mc_navigator_update_and_lead_agent_routing.sql", "utf8");
  it("the record function is service_role only and a real send counts as a follow-up attempt", () => {
    expect(sql).toMatch(/revoke all on function public\.mc_lt_record_navigator_update\([^)]*\)\s+from public, anon, authenticated/);
    expect(sql).toMatch(/grant execute on function public\.mc_lt_record_navigator_update\([^)]*\)\s+to service_role/);
    expect(sql).toMatch(/case when v_test then 'note' else 'followup_attempt' end/);
  });
  it("MasterCare follow-ups and default lead follow-ups go through lead_agent_task_recipients", () => {
    expect(sql).toMatch(/from public\.lead_agent_task_recipients\(r\.lead_id, v_today\) x/);
    expect(sql).toMatch(/from public\.lead_agent_task_recipients\(p_lead_id\) x/);
  });
  it("the edge function is declared with JWT verification on", () => {
    expect(readFileSync("supabase/config.toml", "utf8")).toMatch(/\[functions\.mc-navigator-update\]\nverify_jwt = true/);
  });
});
