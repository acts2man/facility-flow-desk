// cronTokenMatches: the one scheduler-token compare used by the verify_jwt-OFF functions. Values below are made up.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { cronTokenMatches } from "../cronToken.ts";

const S = "unit-test-cron-secret-0000000000000000";

describe("cronTokenMatches", () => {
  it("accepts exactly the secret", () => expect(cronTokenMatches(S, S)).toBe(true));
  it("refuses a wrong value of the same length", () => expect(cronTokenMatches(S.replace(/0$/, "1"), S)).toBe(false));
  it("refuses a prefix and an extension of the secret (length differs)", () => {
    expect(cronTokenMatches(S.slice(0, -1), S)).toBe(false);
    expect(cronTokenMatches(S + "x", S)).toBe(false);
  });
  it("refuses a difference in the FIRST and in the LAST character alike", () => {
    expect(cronTokenMatches("X" + S.slice(1), S)).toBe(false);
    expect(cronTokenMatches(S.slice(0, -1) + "X", S)).toBe(false);
  });
  it("an unset or empty secret authorises nothing, even for a missing or empty token", () => {
    for (const secret of [undefined, null, ""]) {
      for (const p of [undefined, null, "", "x", S]) expect(cronTokenMatches(p, secret as any)).toBe(false);
    }
  });
  it("only a non-empty string can match", () => {
    for (const p of [undefined, null, 0, 1, true, {}, [], [S], { toString: () => S }, ""]) expect(cronTokenMatches(p, S)).toBe(false);
  });
  it("a numeric secret-looking value does not match its string form", () => expect(cronTokenMatches(123456, "123456")).toBe(false));
  it("does not early-exit: the loop covers the longer string, with no separate length return", () => {
    const src = readFileSync("supabase/functions/_shared/cronToken.ts", "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).toMatch(/Math\.max\(presented\.length, secret\.length\)/);
    expect(code).toMatch(/presented\.length \^ secret\.length/);
    expect(code).not.toMatch(/return false;\s*\n\s*let diff/); // no length short-circuit before the loop
    expect(code).not.toMatch(/presented\s*(===|!==)\s*secret|secret\s*(===|!==)\s*presented/);
  });
});

describe("every scheduler-token gate uses it (no plain compare left)", () => {
  const FILES = [
    "send-alert-task-emails", "send-period-recaps", "send-timesheet-reminders", "task-reminder-sweep", "deactivate-paid-payment-links",
  ];
  // task-reminder-sweep is hand-deployed as one file (and loaded from a temp folder by another test), so it carries an inline copy.
  const INLINE = new Set(["task-reminder-sweep"]);
  for (const slug of FILES) {
    it(`${slug}: imports cronTokenMatches, calls it, and has no plain compare of cron_token`, () => {
      const src = readFileSync(`supabase/functions/${slug}/index.ts`, "utf8");
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      if (INLINE.has(slug)) expect(code).toMatch(/function cronTokenMatches\(presented: unknown, secret: string \| undefined \| null\): boolean \{/);
      else expect(code).toContain('import { cronTokenMatches } from "../_shared/cronToken.ts";');
      expect(code).toMatch(/cronTokenMatches\(\s*(opts|body)\?\.cron_token,\s*CRON_TOKEN\s*\)/);
      expect(code).not.toMatch(/cron_token\s*(===|!==)\s*CRON_TOKEN/);
      expect(code).not.toMatch(/CRON_TOKEN\s*(===|!==)\s*(opts|body)\?\.cron_token/);
    });
  }
});

describe("the inline copy in task-reminder-sweep is the shared function", () => {
  const body = (src: string) => {
    const i = src.indexOf("function cronTokenMatches(");
    let depth = 0, j = src.indexOf("{", i);
    const start = j;
    for (; j < src.length; j++) { if (src[j] === "{") depth++; else if (src[j] === "}" && --depth === 0) break; }
    return src.slice(start, j + 1).replace(/\s+/g, " ");
  };
  it("same body, character for character (whitespace aside)", () => {
    const shared = readFileSync("supabase/functions/_shared/cronToken.ts", "utf8");
    const sweep = readFileSync("supabase/functions/task-reminder-sweep/index.ts", "utf8");
    expect(body(sweep)).toBe(body(shared));
  });
});
