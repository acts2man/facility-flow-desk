import { describe, it, expect, vi } from "vitest";

vi.mock("@/api/base44Client", () => ({ base44: { entities: {} } }));
import fs from "node:fs";
import { llcGeneralAddresses, llcFromOptions, resolveLlcSenderIdentity } from "@/lib/llcSenders";

const sender = {
  llc_id: "LLC-9999", display_name: "Example Care",
  from_address: "timelogs@example-llc.com", reply_to: "timelogs@example-llc.com",
  general_local_parts: ["office", "admin"],
};

describe("LLC general sender addresses (send only)", () => {
  it("builds addresses on the company's own domain", () => {
    expect(llcGeneralAddresses(sender)).toEqual(["office@example-llc.com", "admin@example-llc.com"]);
  });
  it("lists the time report address first", () => {
    expect(llcFromOptions(sender).map((o) => o.email)).toEqual([
      "timelogs@example-llc.com", "office@example-llc.com", "admin@example-llc.com",
    ]);
  });
  it("default identity is unchanged", () => {
    const id = resolveLlcSenderIdentity(sender);
    expect(id.fromEmail).toBe("timelogs@example-llc.com");
    expect(id.replyTo).toBe("timelogs@example-llc.com");
  });
  it("a chosen general address changes From only; replies still go to the time report address", () => {
    const id = resolveLlcSenderIdentity(sender, "OFFICE@example-llc.com");
    expect(id.ready).toBe(true);
    expect(id.fromEmail).toBe("office@example-llc.com");
    expect(id.replyTo).toBe("timelogs@example-llc.com");
  });
  it("refuses an address that is not listed or is on another domain", () => {
    expect(resolveLlcSenderIdentity(sender, "ceo@example-llc.com").fromEmail).toBe("timelogs@example-llc.com");
    expect(resolveLlcSenderIdentity(sender, "office@other.com").fromEmail).toBe("timelogs@example-llc.com");
  });
  it("offers nothing for a placeholder sender or bad local parts", () => {
    expect(llcGeneralAddresses({ ...sender, from_address: "timesheets@PENDING.com" })).toEqual([]);
    expect(llcGeneralAddresses({ ...sender, general_local_parts: ["a b", "x@y", "ok"] })).toEqual(["ok@example-llc.com"]);
    expect(llcGeneralAddresses({ ...sender, general_local_parts: undefined })).toEqual([]);
  });
  it("migration adds no table, policy or grant and keeps reads as they were", () => {
    const sql = fs.readFileSync("supabase/migrations/20261230131300_llc_general_sender_addresses.sql", "utf8");
    expect(sql).toMatch(/lock_timeout/);
    expect(sql).not.toMatch(/create table|create policy|grant |drop table|delete from/i);
    // The public repo must not list companies' addresses together (they would link the LLCs).
    expect(sql).not.toMatch(/update\s+public\.llc_sender|insert\s+into/i);
    expect(sql).not.toMatch(/office|admin/i);
  });
});
