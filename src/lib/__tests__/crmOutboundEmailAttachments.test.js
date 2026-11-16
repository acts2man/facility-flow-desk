import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  logOutboundMessage,
  buildOutboundAttachmentRows,
  parseStorageUrl,
  attachmentFilenameFromUrl,
} from "@/lib/crmOutboundEmail";
import * as edge from "../../../supabase/functions/_shared/outboundAttachments.ts";

const BASE = "https://abc.supabase.co/storage/v1/object/public/communication-attachments";
const U1 = `${BASE}/attachments/1783439594346-PNI_Statement_Echols_2026-07-07.pdf`;
const U2 = `${BASE}/attachments/1783447117271-ACH_info%20-%20Edward.png`;
const EXT = "https://example.com/files/report.pdf?x=1";

const emailData = { from_email: "a@x.com", to: "b@y.com", subject: "S" };

function fakeClient({ attachmentFails = false } = {}) {
  const calls = [];
  return {
    calls,
    entities: {
      CommunicationMessage: {
        create: vi.fn(async (d) => { calls.push("message"); return { id: "m-1", ...d }; }),
      },
      CommunicationAttachment: {
        bulkCreate: vi.fn(async (rows) => {
          calls.push("attachments");
          if (attachmentFails) throw new Error("boom");
          return rows;
        }),
      },
    },
  };
}

describe("outbound attachment row builder", () => {
  it("one row per URL with message_id, filename, bucket-relative storage_path, status", () => {
    const rows = buildOutboundAttachmentRows("m-1", [U1, U2], {
      [U1]: { size: 4356156, content_type: "application/pdf" },
    });
    expect(rows).toEqual([
      { message_id: "m-1", filename: "PNI_Statement_Echols_2026-07-07.pdf",
        storage_path: "attachments/1783439594346-PNI_Statement_Echols_2026-07-07.pdf",
        size: 4356156, content_type: "application/pdf", download_status: "downloaded" },
      { message_id: "m-1", filename: "ACH_info - Edward.png",
        storage_path: "attachments/1783447117271-ACH_info - Edward.png",
        size: null, content_type: null, download_status: "downloaded" },
    ]);
  });

  it("storage_path never includes the bucket name (matches inbound rows)", () => {
    expect(parseStorageUrl(U1)).toEqual({
      bucket: "communication-attachments",
      path: "attachments/1783439594346-PNI_Statement_Echols_2026-07-07.pdf",
    });
  });

  it("a non-storage URL gets no path and is marked external", () => {
    const [row] = buildOutboundAttachmentRows("m-1", [EXT]);
    expect(row.storage_path).toBeNull();
    expect(row.download_status).toBe("external");
    expect(row.filename).toBe("report.pdf");
  });

  it("no message id, no urls, or junk entries produce no rows", () => {
    expect(buildOutboundAttachmentRows("", [U1])).toEqual([]);
    expect(buildOutboundAttachmentRows("m-1", [])).toEqual([]);
    expect(buildOutboundAttachmentRows("m-1", undefined)).toEqual([]);
    expect(buildOutboundAttachmentRows("m-1", [null, "", 5])).toEqual([]);
  });

  it("a malformed %-escape does not throw", () => {
    expect(attachmentFilenameFromUrl(`${BASE}/attachments/1-100%.pdf`)).toBe("100%.pdf");
  });

  it("frontend and edge-function helpers agree on every input", () => {
    const info = { [U1]: { size: 9, content_type: "application/pdf" } };
    const urls = [U1, U2, EXT, `${BASE}/attachments/1-100%.pdf`];
    expect(edge.buildOutboundAttachmentRows("m-1", urls, info))
      .toEqual(buildOutboundAttachmentRows("m-1", urls, info));
    for (const u of urls) expect(edge.parseStorageUrl(u)).toEqual(parseStorageUrl(u));
  });
});

describe("logOutboundMessage with attachments", () => {
  it("inserts the attachment rows AFTER the message row, in the same call", async () => {
    const c = fakeClient();
    const msg = await logOutboundMessage(c, "t-1", emailData, "hi", null, { attachmentUrls: [U1, U2] });
    expect(c.calls).toEqual(["message", "attachments"]);
    expect(c.entities.CommunicationMessage.create.mock.calls[0][0].attachment_count).toBe(2);
    const rows = c.entities.CommunicationAttachment.bulkCreate.mock.calls[0][0];
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.message_id === msg.id)).toBe(true);
  });

  it("no attachments: no attachment writes, attachment_count 0 (unchanged behaviour)", async () => {
    const c = fakeClient();
    await logOutboundMessage(c, "t-1", emailData, "hi");
    expect(c.entities.CommunicationAttachment.bulkCreate).not.toHaveBeenCalled();
    expect(c.entities.CommunicationMessage.create.mock.calls[0][0].attachment_count).toBe(0);
  });

  it("a failing attachment insert never fails the send and still returns the message", async () => {
    const c = fakeClient({ attachmentFails: true });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const msg = await logOutboundMessage(c, "t-1", emailData, "hi", null, { attachmentUrls: [U1] });
    expect(msg.id).toBe("m-1");
    spy.mockRestore();
  });

  it("never updates or deletes any existing row", async () => {
    const c = fakeClient();
    await logOutboundMessage(c, "t-1", emailData, "hi", null, { attachmentUrls: [U1] });
    expect(Object.keys(c.entities.CommunicationAttachment)).toEqual(["bulkCreate"]);
    expect(Object.keys(c.entities.CommunicationMessage)).toEqual(["create"]);
  });
});

describe("crm-send-messages source (live v68 + attachment step)", () => {
  const src = readFileSync("supabase/functions/crm-send-messages/index.ts", "utf8");
  it("writes attachment rows only after the message insert, inside the thread branch", () => {
    const msgAt = src.indexOf('.from("communication_message").insert(');
    const attAt = src.indexOf('.from("communication_attachment").insert(');
    expect(msgAt).toBeGreaterThan(-1);
    expect(attAt).toBeGreaterThan(msgAt);
  });
  it("only ever inserts into communication_attachment (no update/delete)", () => {
    expect(src).not.toMatch(/communication_attachment"\)\s*\.(update|delete|upsert)/);
  });
  it("is wrapped so an attachment failure cannot fail the request", () => {
    expect(src).toMatch(/outbound attachment rows failed/);
  });
  it("the response shape is unchanged", () => {
    expect(src).toMatch(/ok: true, resend_id: sent\.id, sandbox: SANDBOX, bypass_sandbox: BYPASS, attachments: attachmentUrls\.length/);
  });
});
