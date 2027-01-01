// Splitting a set of attachments across several emails so no single email is too big. Pure - unit-tested in
// __tests__/emailBatching.test.ts. Written for the MasterCare Long-Term REFERRAL email (mc-referral-send) and shared on
// purpose: PR 2 (the Wrap packet) imports this file instead of writing its own size rules.
//
// THE LIMIT. Recipients' mail servers stop at about 25 MB and base64 makes an attachment about 33% bigger on the wire, so
// the budget is 18 MB of RAW attachment bytes per email (18 MB x 1.33 = about 24 MB). The same number is used by the
// dialog's size meter.
//
// THE RULES (owner decision 2026-12-01):
//   - Over the budget in total -> split the documents across as few emails as it takes (first-fit decreasing, then each
//     email lists its documents in their original order and the emails are numbered by their earliest document).
//   - A SINGLE file over the budget cannot be split -> the whole send is blocked with FILE_TOO_BIG_MESSAGE. There is NO
//     fallback to emailing a download link.
//   - A file whose size could not be read is not guessed: the send is blocked until it can be (SIZE_UNKNOWN_MESSAGE).
//
// Subjects: one email keeps its subject; N > 1 gets " (k of N)".

/** Raw attachment bytes allowed in ONE email. */
export const MAX_EMAIL_RAW_BYTES = 18 * 1024 * 1024;

export const FILE_TOO_BIG_MESSAGE =
  "This file is too big to email. Compress it and upload it again, or send it outside the CRM.";

export const sizeUnknownMessage = (name: string) =>
  `The size of "${name}" could not be read, so it cannot be checked against the email limit. Try again in a moment.`;

export type BatchItem = { id: string; name: string; bytes: number | null };

export type BatchPlan =
  | { ok: true; parts: BatchItem[][]; totalBytes: number; partCount: number; limitBytes: number }
  | { ok: false; reason: "file_too_big" | "size_unknown" | "no_items"; error: string; item?: BatchItem };

/**
 * Group `items` into emails. Deterministic: the same input always gives the same parts.
 * @param limit raw bytes per email (default MAX_EMAIL_RAW_BYTES)
 */
export function planBatches(items: BatchItem[], limit: number = MAX_EMAIL_RAW_BYTES): BatchPlan {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, reason: "no_items", error: "There is nothing to attach." };
  }
  for (const it of items) {
    if (it.bytes == null || !Number.isFinite(it.bytes) || it.bytes < 0) {
      return { ok: false, reason: "size_unknown", error: sizeUnknownMessage(it.name), item: it };
    }
  }
  for (const it of items) {
    if ((it.bytes as number) > limit) {
      return { ok: false, reason: "file_too_big", error: FILE_TOO_BIG_MESSAGE, item: it };
    }
  }

  const totalBytes = items.reduce((n, it) => n + (it.bytes as number), 0);
  const indexOf = new Map(items.map((it, i) => [it, i]));

  // first-fit decreasing: biggest first, into the first email it fits
  const bins: { used: number; items: BatchItem[] }[] = [];
  const order = [...items].sort((a, b) => (b.bytes as number) - (a.bytes as number) || indexOf.get(a)! - indexOf.get(b)!);
  for (const it of order) {
    const bin = bins.find((b) => b.used + (it.bytes as number) <= limit);
    if (bin) { bin.items.push(it); bin.used += it.bytes as number; }
    else bins.push({ used: it.bytes as number, items: [it] });
  }
  // inside an email: original order; between emails: by earliest original document
  const parts = bins
    .map((b) => b.items.sort((x, y) => indexOf.get(x)! - indexOf.get(y)!))
    .sort((a, b) => indexOf.get(a[0])! - indexOf.get(b[0])!);

  return { ok: true, parts, totalBytes, partCount: parts.length, limitBytes: limit };
}

/** "SUBJECT" for one email, "SUBJECT (2 of 3)" for several. */
export function partSubject(subject: string, partNo: number, partCount: number): string {
  return partCount > 1 ? `${subject} (${partNo} of ${partCount})` : subject;
}

/** "this will send as 2 emails" - only said when there is more than one. */
export function splitNotice(partCount: number): string | null {
  return partCount > 1 ? `This will send as ${partCount} emails.` : null;
}

/** 18874368 -> "18.0 MB"; small values in KB. */
export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "size unknown";
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

// ── sending the parts in order ───────────────────────────────────────────────
// The same orchestration for every caller (referral now, Wrap packet in PR 2), so "stop at the first failure, never
// repeat a logged email, stamp only after the last" is written and tested once. The caller supplies three steps per
// email; this decides ORDER and what a failure means. It performs no I/O itself.
//
//   check  - everything that can refuse, BEFORE the email leaves (the database dry run)
//   send   - hand the email to the provider
//   record - write the log row for it (the last email's record is what stamps the track)
//
// Emails go strictly in order, one at a time. The first failure stops the run: earlier emails stay sent and logged, later
// ones are not attempted. `firstPart` > 1 resumes a run that stopped part-way (the logged emails are not repeated).

export type StepOk<T = unknown> = { ok: true } & T;
/** maybeSent: the provider gave no clear answer, so the email may be out and must not be sent again blindly. */
export type StepFail = { ok: false; error: string; maybeSent?: boolean };

export type RunPartsResult =
  | { ok: true; messageIds: string[]; last: unknown }
  | {
      ok: false;
      failedPart: number;
      partCount: number;
      step: "check" | "send" | "record";
      error: string;
      /** The email for failedPart WAS handed to the provider (only a failed record can be true). Must not be repeated. */
      emailed: boolean;
      /** The send was never confirmed: it may be out. */
      maybeSent?: boolean;
      /** The failed record was the FINAL email: every email is out, only the log/stamp is missing. */
      allEmailsOut: boolean;
      messageIds: string[];
    };

export async function runParts(args: {
  partCount: number;
  firstPart?: number;
  check: (k: number) => Promise<StepOk | StepFail>;
  send: (k: number) => Promise<StepOk<{ messageId: string | null }> | StepFail>;
  record: (k: number, messageId: string | null) => Promise<StepOk<{ data?: unknown }> | StepFail>;
}): Promise<RunPartsResult> {
  const messageIds: string[] = [];
  let last: unknown = null;
  const N = args.partCount;
  for (let k = args.firstPart ?? 1; k <= N; k++) {
    const fail = (step: "check" | "send" | "record", error: string, emailed = false): RunPartsResult =>
      ({ ok: false, failedPart: k, partCount: N, step, error, emailed, allEmailsOut: emailed && k === N, messageIds });
    const c = await args.check(k);
    if (!c.ok) return fail("check", c.error);
    const s = await args.send(k);
    if (!s.ok) return s.maybeSent ? { ...fail("send", s.error), maybeSent: true } as RunPartsResult : fail("send", s.error);
    if (s.messageId) messageIds.push(s.messageId);
    const r = await args.record(k, s.messageId);
    if (!r.ok) return fail("record", r.error, true);
    last = r.data ?? null;
  }
  return { ok: true, messageIds, last };
}

/**
 * The sentence for a failed run: names the email that failed, says what was already sent, and says whether to press send
 * again. "The email" when there is only one.
 */
export function partFailureMessage(f: Extract<RunPartsResult, { ok: false }>): string {
  const who = f.partCount > 1 ? `Email ${f.failedPart} of ${f.partCount}` : "The email";
  const doneBefore = f.failedPart - 1;
  const earlier = doneBefore > 0
    ? ` ${doneBefore} earlier email${doneBefore === 1 ? " was" : "s were"} sent and logged; the referral is NOT marked as sent.` +
      (f.emailed || f.maybeSent ? "" : ` Press send again to continue from email ${f.failedPart}.`)
    : "";
  if (f.step === "record") {
    return `${who} WAS sent, but the CRM could not record it (${f.error}). Do not send it again; tell the owner.${earlier}`;
  }
  if (f.maybeSent) return `${who} was not confirmed. ${f.error}${earlier}`;
  if (f.step === "send") return `${who} was rejected by the email provider: ${f.error}${earlier}`;
  return `${who} was not sent: ${f.error.replace(/\.$/, "")}.${earlier}`;
}
