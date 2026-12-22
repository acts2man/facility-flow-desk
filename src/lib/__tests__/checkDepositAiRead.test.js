import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  photoFlags, prefillFromRead, readSummary, attachReads, depositFlags, approvableMatchedIds, sameConfirmation, dateInDepositWindow,
} from "@/lib/checkDeposits";
import {
  parseDepositRead, validReceiptPath, mediaTypeFor,
} from "../../../supabase/functions/_shared/depositReceiptRead.ts";

const ROOT = path.resolve(__dirname, "../../..");
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261222093700_check_deposit_receipt_ai_read.sql"), "utf8");
const PREV = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261218144100_check_deposit_wrong_account_transfer.sql"), "utf8");
const FN = fs.readFileSync(path.join(ROOT, "supabase/functions/read-deposit-receipt/index.ts"), "utf8");
const CONFIG = fs.readFileSync(path.join(ROOT, "supabase/config.toml"), "utf8");

const D = "11111111-2222-4333-8444-555555555555";
const P = `${D}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg`;

function body(src, name) {
  const i = src.indexOf(`create or replace function public.${name}`);
  const a = src.indexOf("$$", i) + 2;
  return src.slice(a, src.indexOf("$$", a));
}

describe("parseDepositRead", () => {
  it("reads a clean answer", () => {
    expect(parseDepositRead('{"is_deposit_receipt":true,"account_last4":"x3746","amount":"1,457.10","deposit_date":"2026-12-21","confirmation_number":" AB12 ","confidence":"high"}'))
      .toEqual({ last4: "3746", amount: 1457.1, date: "2026-12-21", confirmation: "AB12", confidence: "high" });
  });
  it("strips fences and prose", () => {
    expect(parseDepositRead('Here:\n```json\n{"account_last4":"3746","amount":5,"confidence":"medium"}\n```').last4).toBe("3746");
  });
  it("garbage is null, never a guess", () => {
    expect(parseDepositRead("no idea")).toBeNull();
    expect(parseDepositRead("{bad json}")).toBeNull();
  });
  it("not a receipt: every value null and low", () => {
    expect(parseDepositRead('{"is_deposit_receipt":false,"account_last4":"3746","amount":5,"confidence":"high"}'))
      .toEqual({ last4: null, amount: null, date: null, confirmation: null, confidence: "low" });
  });
  it("bad date, short last4, zero amount dropped; nothing read means low", () => {
    const r = parseDepositRead('{"account_last4":"37","amount":0,"deposit_date":"2026-02-30","confidence":"high"}');
    expect(r).toEqual({ last4: null, amount: null, date: null, confirmation: null, confidence: "low" });
  });
});

describe("path rule", () => {
  it("matches check_deposit_record's rule", () => {
    expect(validReceiptPath(D, P)).toBe(true);
    expect(validReceiptPath(D, `${D}/x.jpg`)).toBe(false);
    expect(validReceiptPath(D, `other/${P}`)).toBe(false);
    expect(validReceiptPath(D, P.replace(".jpg", ".pdf"))).toBe(false);
    expect(validReceiptPath("../x", P)).toBe(false);
    expect(validReceiptPath(D, `${P}/../x.jpg`)).toBe(false);
  });
  it("same regex as the SQL start function and check_deposit_record", () => {
    const re = "/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(png|jpg|jpeg|webp)$";
    expect(body(MIG, "check_deposit_receipt_read_start")).toContain(re);
    expect(body(PREV, "check_deposit_record")).toContain(re);
  });
  it("media types", () => {
    expect(mediaTypeFor(P, "")).toBe("image/jpeg");
    expect(mediaTypeFor("a.pdf", "")).toBeNull();
  });
});

describe("photo vs typed", () => {
  const read = { last4: "3746", amount: 100, confirmation: "AB-12", confidence: "high" };
  it("no flags when they agree (confirmation ignores case and punctuation)", () => {
    expect(photoFlags(read, { last4: "3746", amount: 100.004, confirmation: "ab12" })).toEqual([]);
    expect(sameConfirmation("AB-12", "ab 12")).toBe(true);
  });
  it("flags each difference", () => {
    expect(photoFlags(read, { last4: "9999", amount: 90, confirmation: "X1" }).map((f) => f.key))
      .toEqual(["photo_last4", "photo_amount", "photo_confirmation"]);
  });
  it("a blank typed confirmation is not compared", () => {
    expect(photoFlags(read, { last4: "3746", amount: 100, confirmation: null })).toEqual([]);
  });
  it("low confidence never flags", () => {
    expect(photoFlags({ ...read, confidence: "low" }, { last4: "9999", amount: 1 })).toEqual([]);
  });
});

describe("prefill", () => {
  const read = { last4: "3746", amount: 12.5, date: "2026-12-20", confirmation: "C9", confidence: "medium" };
  it("fills only empty boxes and never what was typed", () => {
    expect(prefillFromRead(read, { last4: "1111", amount: "", confirmation: "", depositDate: "2026-12-22", depositDateUntouched: true }))
      .toEqual({ last4: "1111", amount: "12.50", confirmation: "C9", depositDate: "2026-12-20", depositDateUntouched: true });
  });
  it("keeps a date she picked", () => {
    expect(prefillFromRead(read, { last4: "", amount: "", confirmation: "", depositDate: "2026-12-21", depositDateUntouched: false }).depositDate)
      .toBe("2026-12-21");
  });
  it("low confidence fills nothing and says so", () => {
    const cur = { last4: "", amount: "", confirmation: "", depositDate: "2026-12-22", depositDateUntouched: true };
    expect(prefillFromRead({ ...read, confidence: "low" }, cur)).toEqual(cur);
    expect(readSummary({ confidence: "low" })).toMatch(/could not be read/);
  });
  it("a read date outside the last 60 days is not put in the box", () => {
    const cur = { last4: "", amount: "", confirmation: "", depositDate: "2026-12-22", depositDateUntouched: true };
    expect(prefillFromRead({ ...read, date: "2027-01-05" }, cur, "2026-12-22").depositDate).toBe("2026-12-22");
    expect(prefillFromRead({ ...read, date: "2026-09-01" }, cur, "2026-12-22").depositDate).toBe("2026-12-22");
    expect(prefillFromRead(read, cur, "2026-12-22").depositDate).toBe("2026-12-20");
    expect(dateInDepositWindow("2026-10-23", "2026-12-22")).toBe(true);
    expect(dateInDepositWindow("2026-10-22", "2026-12-22")).toBe(false);
    expect(dateInDepositWindow("junk", "2026-12-22")).toBe(false);
  });
  it("a punctuation-only confirmation is not compared", () => {
    const r = { last4: "3746", amount: 100, confirmation: "AB12", confidence: "high" };
    expect(photoFlags(r, { last4: "3746", amount: 100, confirmation: "--" })).toEqual([]);
    expect(photoFlags({ ...r, confirmation: "#" }, { last4: "3746", amount: 100, confirmation: "X9" })).toEqual([]);
  });
});

describe("audit tab", () => {
  const base = {
    id: D, status: "to_audit", receipt_path: P, receipt_last4: "3746", receipt_amount: 100, confirmation_number: "AB12",
    expected_last4: ["3746"], expected_amount: 100, llcs: [{ llc_id: "LLC-1" }], deposited_by: "someone",
  };
  it("a read of an older photo is ignored", () => {
    const [it0] = attachReads([base], [{ deposit_id: D, receipt_path: `${D}/old.jpg`, last4: "9999", confidence: "high" }]);
    expect(it0.ai_read).toBeUndefined();
  });
  it("a photo mismatch flags the item and keeps it out of Approve all", () => {
    const items = attachReads([base], [{ deposit_id: D, receipt_path: P, last4: "9999", amount: 100, confidence: "high" }]);
    expect(depositFlags(items[0]).map((f) => f.key)).toEqual(["photo_last4"]);
    expect(approvableMatchedIds(items, "me")).toEqual([]);
    expect(approvableMatchedIds([base], "me")).toEqual([D]);
  });
});

describe("database and function", () => {
  it("audit body is the previous body plus exactly the one added line", () => {
    const prev = body(PREV, "check_deposit_audit");
    const next = body(MIG, "check_deposit_audit");
    expect(next).toContain("or public.check_deposit_ai_mismatch(d.id);");
    const restored = next.replace(")))\n              or public.check_deposit_ai_mismatch(d.id);", ")));");
    expect(restored).toBe(prev);
  });
  it("SQL mismatch uses the same three comparisons and only confident reads", () => {
    const m = body(MIG, "check_deposit_ai_mismatch");
    expect(m).toContain("read_confidence in ('high', 'medium')");
    expect(m).toContain("x.receipt_path = d.receipt_path");
    expect(m).toMatch(/read_last4.*receipt_last4/s);
    expect(m).toMatch(/read_amount.*receipt_amount.*0\.005/s);
    expect(m).toMatch(/regexp_replace\(coalesce\(d\.confirmation_number, ''\), '\[\^A-Za-z0-9\]', '', 'g'\) <> ''/);
  });
  it("grants: table closed, finish and mismatch service-only, start/reads signed-in", () => {
    expect(MIG).toMatch(/revoke all on table public\.check_deposit_receipt_read from public, anon, authenticated;/);
    expect(MIG).toMatch(/check_deposit_receipt_read_finish\([^)]*\) from public, anon, authenticated;/);
    expect(MIG).toMatch(/grant execute on function public\.check_deposit_receipt_read_finish\([^)]*\) to service_role;/);
    expect(MIG).toMatch(/check_deposit_ai_mismatch\(uuid\) from public, anon, authenticated;/);
    expect(body(MIG, "check_deposit_receipt_read_start")).toContain("can_use_check_deposits()");
    expect(body(MIG, "check_deposit_receipt_reads")).toContain("can_use_check_deposits()");
  });
  it("the function starts the read as the caller before any download or model call", () => {
    const start = FN.indexOf('rpc("check_deposit_receipt_read_start"');
    expect(start).toBeGreaterThan(0);
    expect(FN.indexOf(".download(")).toBeGreaterThan(start);
    expect(FN.indexOf("api.anthropic.com")).toBeGreaterThan(start);
    expect(FN).toMatch(/createClient\(url, anonKey, \{\s*global: \{ headers: \{ Authorization: authHeader \} \}/);
  });
  it("declared in config.toml with JWT verification on", () => {
    expect(CONFIG).toMatch(/\[functions\.read-deposit-receipt\]\nverify_jwt = true/);
  });
});
