import { describe, it, expect, vi } from "vitest";

vi.mock("@/api/base44Client", () => ({ base44: { entities: {} } }));
import fs from "node:fs";
import {
  llcGeneralAddress, withGeneralInboxes, llcInboxLabel, llcBaseId, isGeneralInboxId, resolveLlcSenderIdentity,
} from "@/lib/llcSenders";

const sender = {
  llc_id: "LLC-9999", display_name: "Example Care",
  from_address: "timelogs@example-llc.com", reply_to: "timelogs@example-llc.com",
  general_local_parts: ["front", "unused"],
};

describe("LLC general inbox (a second inbox per company)", () => {
  it("builds the general address on the company's own domain, first name only", () => {
    expect(llcGeneralAddress(sender)).toBe("front@example-llc.com");
  });

  it("is empty with no name, a bad name, or a placeholder time report address", () => {
    expect(llcGeneralAddress({ ...sender, general_local_parts: [] })).toBe("");
    expect(llcGeneralAddress({ ...sender, general_local_parts: ["bad name@x"] })).toBe("");
    expect(llcGeneralAddress({ ...sender, from_address: "timesheets@PENDING.com" })).toBe("");
    expect(llcGeneralAddress(null)).toBe("");
  });

  it("adds one extra inbox row and leaves the time report row exactly as it was", () => {
    const rows = withGeneralInboxes([sender]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ ...sender, inbox_label: "Example Care - Time Reports" });
    expect(rows[1].llc_id).toBe("LLC-9999:general");
    expect(llcInboxLabel(rows[1])).toBe("Example Care - General");
    expect(llcInboxLabel(rows[0])).toBe("Example Care - Time Reports");
  });

  it("adds nothing for a company with no general address", () => {
    const none = { ...sender, general_local_parts: [] };
    expect(withGeneralInboxes([none])).toEqual([{ ...none, inbox_label: "Example Care - Time Reports" }]);
  });

  it("sends from the general address and replies to the same address", () => {
    const general = withGeneralInboxes([sender])[1];
    const id = resolveLlcSenderIdentity(general);
    expect(id.ready).toBe(true);
    expect(id.fromEmail).toBe("front@example-llc.com");
    expect(id.replyTo).toBe("front@example-llc.com");
    expect(id.fromName).toBe("Example Care");
  });

  it("keeps the time report identity unchanged", () => {
    const id = resolveLlcSenderIdentity(sender);
    expect(id.fromEmail).toBe("timelogs@example-llc.com");
    expect(id.replyTo).toBe("timelogs@example-llc.com");
  });

  it("maps an inbox id back to its company", () => {
    expect(llcBaseId("LLC-9999:general")).toBe("LLC-9999");
    expect(llcBaseId("LLC-9999")).toBe("LLC-9999");
    expect(isGeneralInboxId("LLC-9999:general")).toBe(true);
    expect(isGeneralInboxId("LLC-9999")).toBe(false);
  });

  it("the migration only adds a column, with a lock timeout, and lists no names", () => {
    const dir = "supabase/migrations";
    const file = fs.readdirSync(dir).find((f) => f.includes("llc_general_sender_addresses"));
    const sql = fs.readFileSync(`${dir}/${file}`, "utf8");
    expect(sql).toMatch(/set local lock_timeout/);
    expect(sql).not.toMatch(/create table|create policy|grant |drop table|delete from|update public\.llc_sender|insert into/i);
    expect(sql).not.toMatch(/\boffice\b|\badmin\b/i);
  });
});

describe("resend-inbound general routing", () => {
  const src = fs.readFileSync("supabase/functions/resend-inbound/index.ts", "utf8");
  it("checks the time report address first and files general mail under '<llc>:general'", () => {
    expect(src.indexOf("from_address\", escapeLike(addr)")).toBeLessThan(src.indexOf("general_local_parts"));
    expect(src).toMatch(/hit\.llc_id \+ ":general"/);
    expect(src).toMatch(/if \(deptInboxId && !isGeneralInbox\)/);
  });
});
