import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("internal staff mail never goes to an inactive login", () => {
  const send = read("supabase/functions/crm-send-messages/index.ts");
  it("crm-send-messages filters only internal sends, before the recipient list is built", () => {
    expect(send).toContain("isInternalSend(p)");
    expect(send.indexOf("inactive_login_emails")).toBeGreaterThan(0);
    expect(send.indexOf("inactive_login_emails")).toBeLessThan(send.indexOf('const realTo = p.to_email'));
  });
  it("the helper is service-role only and counts banned logins", () => {
    const m = read("supabase/migrations/20270103232400_inactive_login_recipients.sql");
    expect(m).toMatch(/revoke all on function public\.inactive_login_emails\(text\[\]\) from public, anon, authenticated/);
    expect(m).toMatch(/grant execute on function public\.inactive_login_emails\(text\[\]\) to service_role/);
    expect(m).toContain("banned_until");
    expect(m).toContain("is_active is not true");
    expect(m).toMatch(/search_path = public, auth, pg_temp/);
  });
  it("the digest sender marks its mail internal; invoices are not touched", () => {
    expect(read("supabase/functions/send-alert-task-emails/index.ts")).toContain("internal_notification: true");
    expect(read("supabase/functions/send-invoices/index.ts")).not.toContain("internal_notification");
  });
  it("the reminder sweep only emails active profiles", () => {
    expect(read("supabase/functions/task-reminder-sweep/index.ts")).toContain("data.is_active === true");
  });
  it("the cleanup migration keeps a backup, deletes nothing and skips task-linked alerts", () => {
    const m = read("supabase/migrations/20270103232500_inactive_login_cleanup.sql");
    expect(m).toContain("inactive_login_cleanup_backup");
    expect(m).not.toMatch(/\bdelete\s+from\b/i);
    expect(m).toContain("a.task_id is null");
  });
});
