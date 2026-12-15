// _shared/emailBatching.ts: the per-email size budget, the splitting, and the in-order sending with "stop at the first
// failure, never repeat a logged email". Pure; no Supabase, no network. Written for the referral email and shared with the
// Wrap packet (PR 2), so it is tested on its own with N = 1, 2 and 3 emails.
import { describe, it, expect } from "vitest";
import {
  MAX_EMAIL_RAW_BYTES, FILE_TOO_BIG_MESSAGE, planBatches, partSubject, splitNotice, formatBytes,
  runParts, partFailureMessage, sizeUnknownMessage,
} from "../emailBatching.ts";

const MB = 1024 * 1024;
const it_ = (id: string, mb: number | null) => ({ id, name: `${id}.pdf`, bytes: mb == null ? null : Math.round(mb * MB) });

describe("the limit", () => {
  it("is 18 MB of raw attachment per email", () => {
    expect(MAX_EMAIL_RAW_BYTES).toBe(18 * MB);
  });
  it("base64 on top of it still fits a 25 MB mailbox (18 MB x 4/3 = 24 MB)", () => {
    expect(Math.ceil((MAX_EMAIL_RAW_BYTES * 4) / 3)).toBeLessThan(25 * MB);
  });
});

describe("planBatches", () => {
  it("one small file is one email", () => {
    const p = planBatches([it_("a", 2)]);
    expect(p).toMatchObject({ ok: true, partCount: 1 });
    if (p.ok) expect(p.parts.map((g) => g.map((x) => x.id))).toEqual([["a"]]);
  });

  it("files that fit together stay in ONE email, in their original order", () => {
    const p = planBatches([it_("a", 5), it_("b", 6), it_("c", 4)]);
    if (!p.ok) throw new Error("expected ok");
    expect(p.partCount).toBe(1);
    expect(p.parts[0].map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(p.totalBytes).toBe(15 * MB);
  });

  it("exactly the limit fits; one byte more does not", () => {
    expect(planBatches([{ id: "a", name: "a", bytes: MAX_EMAIL_RAW_BYTES }])).toMatchObject({ ok: true, partCount: 1 });
    const over = planBatches([{ id: "a", name: "a", bytes: MAX_EMAIL_RAW_BYTES + 1 }]);
    expect(over).toMatchObject({ ok: false, reason: "file_too_big", error: FILE_TOO_BIG_MESSAGE });
  });

  it("over the budget in total splits into as few emails as it takes, each within the limit", () => {
    const p = planBatches([it_("a", 10), it_("b", 10), it_("c", 8), it_("d", 8)]);   // 36 MB: 2 emails (10+8, 10+8)
    if (!p.ok) throw new Error("expected ok");
    expect(p.partCount).toBe(2);
    for (const g of p.parts) expect(g.reduce((n, x) => n + (x.bytes as number), 0)).toBeLessThanOrEqual(MAX_EMAIL_RAW_BYTES);
    expect(p.parts.flat().map((x) => x.id).sort()).toEqual(["a", "b", "c", "d"]);   // nothing lost, nothing doubled
  });

  it("every document appears exactly once, whatever the sizes", () => {
    const items = [17, 3, 11, 7, 18, 1, 9, 9, 2, 16].map((mb, i) => it_(`f${i}`, mb));
    const p = planBatches(items);
    if (!p.ok) throw new Error("expected ok");
    expect(p.parts.flat().map((x) => x.id).sort()).toEqual(items.map((x) => x.id).sort());
    for (const g of p.parts) expect(g.reduce((n, x) => n + (x.bytes as number), 0)).toBeLessThanOrEqual(MAX_EMAIL_RAW_BYTES);
    expect(p.totalBytes).toBe(items.reduce((n, x) => n + (x.bytes as number), 0));
  });

  it("inside an email the original order is kept; emails are numbered by their earliest document", () => {
    const p = planBatches([it_("a", 12), it_("b", 12), it_("c", 3), it_("d", 3)]);
    if (!p.ok) throw new Error("expected ok");
    // a(12)+c(3)... first-fit decreasing puts a, then b (no fit with a), then c with a, d with a  -> [a,c,d] [b]
    expect(p.parts.map((g) => g.map((x) => x.id))).toEqual([["a", "c", "d"], ["b"]]);
  });

  it("is deterministic", () => {
    const items = [it_("a", 9), it_("b", 9), it_("c", 9), it_("d", 9), it_("e", 9)];
    expect(JSON.stringify(planBatches(items))).toBe(JSON.stringify(planBatches(items)));
  });

  it("a SINGLE file over the limit blocks the whole send, even if other files are small", () => {
    const p = planBatches([it_("a", 2), it_("big", 18.5), it_("c", 2)]);
    expect(p).toMatchObject({ ok: false, reason: "file_too_big" });
    if (!p.ok) {
      expect(p.error).toBe("This file is too big to email. Compress it and upload it again, or send it outside the CRM.");
      expect(p.item?.id).toBe("big");
    }
  });

  it("a file whose size is unknown blocks (never guessed), naming the file", () => {
    const p = planBatches([it_("a", 2), it_("mystery", null)]);
    expect(p).toMatchObject({ ok: false, reason: "size_unknown", error: sizeUnknownMessage("mystery.pdf") });
  });

  it("nothing to attach is refused", () => {
    expect(planBatches([])).toMatchObject({ ok: false, reason: "no_items" });
  });

  it("there is no link fallback: no result mentions a download link", () => {
    const text = JSON.stringify([planBatches([it_("big", 30)]), planBatches([it_("a", null)]), FILE_TOO_BIG_MESSAGE]);
    expect(text).not.toMatch(/download|link/i);
  });

  it("the limit can be lowered by a caller (the Wrap packet may differ)", () => {
    expect(planBatches([it_("a", 3), it_("b", 3)], 4 * MB)).toMatchObject({ ok: true, partCount: 2 });
  });
});

describe("subjects and wording", () => {
  it("one email keeps its subject; several get (k of N)", () => {
    expect(partSubject("MC REFERRAL PACKET - FRANKIE KESTREL", 1, 1)).toBe("MC REFERRAL PACKET - FRANKIE KESTREL");
    expect(partSubject("MC REFERRAL PACKET - FRANKIE KESTREL", 2, 3)).toBe("MC REFERRAL PACKET - FRANKIE KESTREL (2 of 3)");
  });
  it("only a split says so", () => {
    expect(splitNotice(1)).toBeNull();
    expect(splitNotice(3)).toBe("This will send as 3 emails.");
  });
  it("sizes read plainly", () => {
    expect(formatBytes(18 * MB)).toBe("18.0 MB");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(null)).toBe("size unknown");
  });
});

// A recorder for runParts: which steps ran for which email, and what each one answers.
function harness(opts: { failCheck?: number; failSend?: number; failRecord?: number } = {}) {
  const calls: string[] = [];
  return {
    calls,
    run: (partCount: number, firstPart?: number) => runParts({
      partCount, firstPart,
      check: async (k) => { calls.push(`check${k}`); return opts.failCheck === k ? { ok: false, error: "refused by the database" } : { ok: true }; },
      send: async (k) => { calls.push(`send${k}`); return opts.failSend === k ? { ok: false, error: "HTTP 422." } : { ok: true, messageId: `re_${k}` }; },
      record: async (k) => { calls.push(`record${k}`); return opts.failRecord === k ? { ok: false, error: "boom" } : { ok: true, data: { part: k, stamped: k === partCount } }; },
    }),
  };
}

describe("runParts: in order, stop at the first failure", () => {
  it("one email: check, send, record", async () => {
    const h = harness();
    const r = await h.run(1);
    expect(r).toMatchObject({ ok: true, messageIds: ["re_1"], last: { part: 1, stamped: true } });
    expect(h.calls).toEqual(["check1", "send1", "record1"]);
  });

  it("three emails go strictly in order, each checked BEFORE it is sent and recorded AFTER", async () => {
    const h = harness();
    const r = await h.run(3);
    expect(r).toMatchObject({ ok: true, messageIds: ["re_1", "re_2", "re_3"], last: { part: 3, stamped: true } });
    expect(h.calls).toEqual(["check1", "send1", "record1", "check2", "send2", "record2", "check3", "send3", "record3"]);
  });

  it("a refused check on email 2 sends nothing for email 2 or 3; email 1 stays sent and recorded", async () => {
    const h = harness({ failCheck: 2 });
    const r = await h.run(3);
    expect(r).toMatchObject({ ok: false, failedPart: 2, partCount: 3, step: "check", emailed: false, allEmailsOut: false, messageIds: ["re_1"] });
    expect(h.calls).toEqual(["check1", "send1", "record1", "check2"]);
  });

  it("a rejected send on email 2 stops there; it is not recorded and email 3 is never tried", async () => {
    const h = harness({ failSend: 2 });
    const r = await h.run(3);
    expect(r).toMatchObject({ ok: false, failedPart: 2, step: "send", emailed: false });
    expect(h.calls).toEqual(["check1", "send1", "record1", "check2", "send2"]);
  });

  it("a record failure on a MIDDLE email says that email WAS sent, and stops", async () => {
    const h = harness({ failRecord: 2 });
    const r = await h.run(3);
    expect(r).toMatchObject({ ok: false, failedPart: 2, step: "record", emailed: true, allEmailsOut: false, messageIds: ["re_1", "re_2"] });
    expect(h.calls).toEqual(["check1", "send1", "record1", "check2", "send2", "record2"]);
  });

  it("a record failure on the FINAL email means every email is out", async () => {
    const r = await harness({ failRecord: 3 }).run(3);
    expect(r).toMatchObject({ ok: false, failedPart: 3, step: "record", emailed: true, allEmailsOut: true });
  });

  it("with one email a record failure is also 'every email is out'", async () => {
    expect(await harness({ failRecord: 1 }).run(1)).toMatchObject({ ok: false, allEmailsOut: true });
  });

  it("resuming at email 2 never touches email 1", async () => {
    const h = harness();
    const r = await h.run(3, 2);
    expect(r.ok).toBe(true);
    expect(h.calls).toEqual(["check2", "send2", "record2", "check3", "send3", "record3"]);
  });
});

describe("partFailureMessage names the email and what was already sent", () => {
  const base = { ok: false as const, partCount: 3, emailed: false, allEmailsOut: false, messageIds: [] as string[] };
  it("a failed send of email 2", () => {
    expect(partFailureMessage({ ...base, failedPart: 2, step: "send", error: "HTTP 422." })).toBe(
      "Email 2 of 3 was rejected by the email provider: HTTP 422. 1 earlier email was sent and logged; the referral is NOT marked as sent. Press send again to continue from email 2.",
    );
  });
  it("a refused check of email 3 says 2 earlier emails were sent", () => {
    expect(partFailureMessage({ ...base, failedPart: 3, step: "check", error: "No." })).toContain("2 earlier emails were sent and logged");
  });
  it("a record failure says do not send it again, and does not invite a retry of that email", () => {
    const m = partFailureMessage({ ...base, failedPart: 2, step: "record", error: "boom", emailed: true });
    expect(m).toContain("Email 2 of 3 WAS sent");
    expect(m).toContain("Do not send it again");
    expect(m).not.toContain("Press send again");
  });
  it("a single email says 'The email', not '1 of 1', and has no 'earlier' sentence", () => {
    const m = partFailureMessage({ ...base, partCount: 1, failedPart: 1, step: "send", error: "HTTP 500." });
    expect(m).toBe("The email was rejected by the email provider: HTTP 500.");
  });
});
