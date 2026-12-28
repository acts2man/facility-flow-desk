// Rules behind the Communications menu badge (new emails since the Emails page
// was last opened), and the safety properties of the SQL function it reads.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  newEmailBadgeTotal, newEmailBadgeLabel, readEmailsLastSeen, writeEmailsLastSeen, inboxKeyForThread,
} from "@/lib/newEmailAlerts";

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

describe("newEmailBadgeTotal", () => {
  it("sums every inbox with default prefs, workforce excluded by default", () => {
    const rows = [
      { inbox_key: "billing", thread_count: 3 },
      { inbox_key: "personal", thread_count: 2 },
      { inbox_key: "workforce", thread_count: 9 },
    ];
    expect(newEmailBadgeTotal(rows, {})).toBe(5);
  });
  it("skips an inbox the person unticked, counts workforce once ticked", () => {
    const rows = [{ inbox_key: "billing", thread_count: 3 }, { inbox_key: "workforce", thread_count: 4 }];
    expect(newEmailBadgeTotal(rows, { billing: false, workforce: true })).toBe(4);
  });
  it("ignores junk rows", () => {
    expect(newEmailBadgeTotal([{ inbox_key: null, thread_count: 5 }, { inbox_key: "admin", thread_count: "x" }, { inbox_key: "admin", thread_count: -2 }], {})).toBe(0);
    expect(newEmailBadgeTotal(null, {})).toBe(0);
  });
});

describe("newEmailBadgeLabel", () => {
  it("is empty at zero and caps at 99+", () => {
    expect(newEmailBadgeLabel(0)).toBeNull();
    expect(newEmailBadgeLabel(7)).toBe("7");
    expect(newEmailBadgeLabel(99)).toBe("99");
    expect(newEmailBadgeLabel(100)).toBe("99+");
  });
});

describe("last seen time", () => {
  it("round-trips per person and rejects garbage", () => {
    const s = memStorage();
    expect(readEmailsLastSeen("u1", s)).toBeNull();
    writeEmailsLastSeen("u1", "2026-12-16T02:00:00.000Z", s);
    expect(readEmailsLastSeen("u1", s)).toBe("2026-12-16T02:00:00.000Z");
    expect(readEmailsLastSeen("u2", s)).toBeNull();
    s.setItem("comms-emails-last-seen:u3", "not a date");
    expect(readEmailsLastSeen("u3", s)).toBeNull();
  });
});

describe("SQL function communication_new_email_counts", () => {
  const dir = path.resolve(__dirname, "../../../supabase/migrations");
  const file = fs.readdirSync(dir).find((f) => f.endsWith("_communication_new_email_counts.sql"));
  const sql = fs.readFileSync(path.join(dir, file), "utf8");

  it("runs as the caller, reads only, and is closed to anon", () => {
    expect(sql).toMatch(/security invoker/i);
    expect(sql).not.toMatch(/security definer/i);
    expect(sql).toMatch(/\bstable\b/i);
    expect(sql).toMatch(/revoke all on function public\.communication_new_email_counts\(timestamptz\) from public, anon/i);
    expect(sql).not.toMatch(/\b(insert|update|delete)\b\s/i);
  });
  it("uses the shared access rule and the caller's own read state", () => {
    expect(sql).toMatch(/email_recipient_access\(\)/);
    expect(sql).toMatch(/rs\.user_id = acc\.user_id/);
    expect(sql).toMatch(/interval '14 days'/);
  });
  it("keys inboxes the same way as inboxKeyForThread", () => {
    expect(sql).toMatch(/when t\.inbox_type = 'personal' then 'personal' else t\.department_key end/);
    expect(inboxKeyForThread({ inbox_type: "personal" })).toBe("personal");
    expect(inboxKeyForThread({ inbox_type: "team", department_key: "billing" })).toBe("billing");
  });
});

describe("communication_new_email_counts fast version (2026-12-28)", () => {
  const dir = path.resolve(__dirname, "../../../supabase/migrations");
  const file = fs.readdirSync(dir).find((f) => f.endsWith("_communication_new_email_counts_fast.sql"));
  const sql = fs.readFileSync(path.join(dir, file), "utf8");
  it("skips per-row row security but keeps the caller's own access rule and anon lock", () => {
    expect(sql).toMatch(/security definer/i);
    expect(sql).toMatch(/set search_path = public, pg_temp/i);
    expect(sql).toMatch(/email_recipient_access\(\)/);
    expect(sql).toMatch(/can_file_incident_report\(\)/);
    expect(sql).toMatch(/rs\.user_id = acc\.user_id/);
    expect(sql).toMatch(/revoke all on function public\.communication_new_email_counts\(timestamptz\) from public, anon/i);
    expect(sql).not.toMatch(/\b(insert|update|delete)\b\s/i);
  });
});
