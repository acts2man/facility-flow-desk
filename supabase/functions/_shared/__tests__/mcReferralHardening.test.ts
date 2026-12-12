// The two pure rules added after the review of #1285: which stored object counts as THIS lead's own file, and the key that
// makes a send's email idempotent. The handler end to end is in mcReferralSend.handler.test.ts.
import { describe, it, expect } from "vitest";
import { isOwnLeadObject, sendIdempotencyKey, NOT_OWN_DOCUMENT_MESSAGE, LEAD_DOCUMENT_BUCKET } from "../mcReferralSend.ts";
import { parseOwnStorageObject, ownStorageHost } from "../wrapPacketGuards.ts";

const LEAD = "11111111-aaaa-4aaa-8aaa-111111111111";
const OTHER = "22222222-bbbb-4bbb-8bbb-222222222222";
const HOST = "own.supabase.co";
const urlFor = (bucket: string, path: string) => `https://${HOST}/storage/v1/object/public/${bucket}/${path}`;
const own = (u: string) => isOwnLeadObject(parseOwnStorageObject(u, ownStorageHost(`https://${HOST}`)), LEAD);

describe("isOwnLeadObject: exactly resident-documents/<this lead>/<file>", () => {
  it("is the bucket and path shape the upload helper writes (resident-documents, <lead id>/<timestamp>-<name>)", () => {
    expect(LEAD_DOCUMENT_BUCKET).toBe("resident-documents");
    expect(own(urlFor("resident-documents", `${LEAD}/1764000000000-MC_Referral_Ann_Webb.pdf`))).toBe(true);
  });
  it("letter case in the folder does not matter", () => {
    expect(own(urlFor("resident-documents", `${LEAD.toUpperCase()}/1764000000000-a.pdf`))).toBe(true);
  });
  it("signed and authenticated URL shapes of the same object are the same object", () => {
    for (const shape of ["sign", "authenticated"]) {
      expect(own(`https://${HOST}/storage/v1/object/${shape}/resident-documents/${LEAD}/a.pdf?token=t`)).toBe(true);
    }
  });
  it.each([
    ["another lead's folder", urlFor("resident-documents", `${OTHER}/a.pdf`)],
    ["the right folder in the wrong bucket", urlFor("discharge-paperwork", `${LEAD}/a.pdf`)],
    ["a nested folder", urlFor("resident-documents", `${LEAD}/x/a.pdf`)],
    ["the bucket root", urlFor("resident-documents", "a.pdf")],
    ["a literal ../ (the URL parser resolves it to the other folder)", urlFor("resident-documents", `${LEAD}/../${OTHER}/a.pdf`)],
    ["an encoded ../ (decodes to extra path segments)", urlFor("resident-documents", `${LEAD}/..%2F${OTHER}%2Fa.pdf`)],
    ["an encoded slash in the name", urlFor("resident-documents", `${LEAD}/x%2Fa.pdf`)],
    ["an encoded backslash in the name", urlFor("resident-documents", `${LEAD}/x%5Ca.pdf`)],
    ["a control character in the name", urlFor("resident-documents", `${LEAD}/a%00.pdf`)],
    ["a folder that only starts with the lead id", urlFor("resident-documents", `${LEAD}-evil/a.pdf`)],
    ["a folder that merely contains the lead id", urlFor("resident-documents", `x${LEAD}/a.pdf`)],
  ])("refuses %s", (_n, u) => expect(own(u)).toBe(false));

  it("refuses a missing parse, an empty lead id and a non-string path", () => {
    expect(isOwnLeadObject(null, LEAD)).toBe(false);
    expect(isOwnLeadObject(undefined, LEAD)).toBe(false);
    expect(isOwnLeadObject({ bucket: "resident-documents", path: `${LEAD}/a.pdf` }, "")).toBe(false);
    expect(isOwnLeadObject({ bucket: "resident-documents", path: `${LEAD}/` }, LEAD)).toBe(false);
    expect(isOwnLeadObject({ bucket: "resident-documents", path: `${LEAD}/..` }, LEAD)).toBe(false);
  });
  it("the refusal sentence is plain English and says nothing about any file", () => {
    expect(NOT_OWN_DOCUMENT_MESSAGE).toBe(
      "The referral document is not stored under this lead, so it cannot be sent. Upload the document again on this lead's card.",
    );
    expect(NOT_OWN_DOCUMENT_MESSAGE).not.toMatch(/[0-9a-f]{8}-|\.pdf|resident-documents/);
  });
});

describe("sendIdempotencyKey", () => {
  const args = { leadId: LEAD, documentIds: ["d1"], sendGroup: "s1", partNo: 1, testMode: false, to: ["alias@mastercare.example"], cc: ["a@x.example", "b@x.example"] };
  it("is deterministic, hex, prefixed and far inside Resend's 256-character limit", async () => {
    const k = await sendIdempotencyKey(args);
    expect(k).toBe(await sendIdempotencyKey(args));
    expect(k).toMatch(/^mcref-[0-9a-f]{64}$/);
    expect(k.length).toBeLessThanOrEqual(256);
  });
  it("changes with each of: lead, document, send id, email number", async () => {
    const k = await sendIdempotencyKey(args);
    const others = await Promise.all([
      sendIdempotencyKey({ ...args, leadId: OTHER }), sendIdempotencyKey({ ...args, documentIds: ["d2"] }),
      sendIdempotencyKey({ ...args, sendGroup: "s2" }), sendIdempotencyKey({ ...args, partNo: 2 }),
    ]);
    for (const o of others) expect(o).not.toBe(k);
    expect(new Set([k, ...others]).size).toBe(5);
  });
  it("changes with test mode and with the exact To and CC lists (review of #1289: a test email and a live email never share a key)", async () => {
    const k = await sendIdempotencyKey(args);
    const others = await Promise.all([
      sendIdempotencyKey({ ...args, testMode: true }),
      sendIdempotencyKey({ ...args, to: ["owner@example.com"] }),
      sendIdempotencyKey({ ...args, cc: [] }),
      sendIdempotencyKey({ ...args, cc: ["a@x.example"] }),
      sendIdempotencyKey({ ...args, testMode: true, to: ["owner@example.com"], cc: [] }),   // what a real test email looks like
    ]);
    for (const o of others) expect(o).not.toBe(k);
    expect(new Set([k, ...others]).size).toBe(6);
  });
  it("recipient order and letter case do not matter, and a missing flag is not a test", async () => {
    expect(await sendIdempotencyKey({ ...args, cc: ["B@X.example", "a@x.example"] })).toBe(await sendIdempotencyKey(args));
    expect(await sendIdempotencyKey({ ...args, to: [" ALIAS@mastercare.example "] })).toBe(await sendIdempotencyKey(args));
  });
  it("does not depend on the order or letter case of ids, and several documents are one stable key", async () => {
    expect(await sendIdempotencyKey({ ...args, documentIds: ["B", "a"] })).toBe(await sendIdempotencyKey({ ...args, documentIds: ["A", "b"] }));
    expect(await sendIdempotencyKey({ ...args, leadId: LEAD.toUpperCase() })).toBe(await sendIdempotencyKey(args));
  });
  it("cannot be forged by moving a separator between fields", async () => {
    const a = await sendIdempotencyKey({ ...args, leadId: "a", documentIds: ["b|c"], sendGroup: "d", partNo: 1 });
    const b = await sendIdempotencyKey({ ...args, leadId: "a", documentIds: ["b"], sendGroup: "c|d", partNo: 1 });
    expect(a).not.toBe(b);
  });
});
