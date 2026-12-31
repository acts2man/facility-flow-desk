import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const src = readFileSync("supabase/functions/send-timesheet-reminders/index.ts", "utf8");
const cfg = readFileSync("supabase/config.toml", "utf8");

describe("send-timesheet-reminders skips turned-off staff", () => {
  it("reads the staff status and skips anyone who is not active", () => {
    expect(src).toMatch(/select\("first_name, contact_email, email_bounced_at, status"\)/);
    expect(src).toMatch(/staff\.status !== "active"[\s\S]{0,120}staff_inactive/);
  });
  it("only skips the reminder: the link itself is not revoked or changed", () => {
    expect(src).not.toMatch(/from\("timesheet_link"\)\s*\.update/);
  });
  it("is declared so a merge deploys it, with verify_jwt off like live", () => {
    expect(cfg).toMatch(/\[functions\.send-timesheet-reminders\]\s*\nverify_jwt = false/);
  });
});
