import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildOutboundAttachmentRows,
  parseStorageUrl,
  attachmentFilenameFromUrl,
} from "../../../supabase/functions/_shared/outboundAttachments.ts";

const BASE = "https://abc.supabase.co/storage/v1/object";
const PUB = `${BASE}/public/communication-attachments/attachments/1783439594346-PNI_Statement_2026-07-07.pdf`;
const SIGNED = `${BASE}/sign/communication-attachments/attachments/1797305958692-ACH_info%20-%20E.png?token=abc.def`;
const EXT = "https://example.com/files/report.pdf?x=1";

describe("outbound attachment rows (crm-send-messages)", () => {
  it("builds one row per URL: bucket-relative path, recipient-visible filename, size/type when known", () => {
    const rows = buildOutboundAttachmentRows("m-1", [PUB, SIGNED, EXT], {
      [PUB]: { size: 4356, content_type: "application/pdf" },
    });
    expect(rows).toEqual([
      { message_id: "m-1", filename: "PNI_Statement_2026-07-07.pdf", storage_path: "attachments/1783439594346-PNI_Statement_2026-07-07.pdf", size: 4356, content_type: "application/pdf", download_status: "downloaded" },
      { message_id: "m-1", filename: "ACH_info - E.png", storage_path: "attachments/1797305958692-ACH_info - E.png", size: null, content_type: null, download_status: "downloaded" },
      { message_id: "m-1", filename: "report.pdf", storage_path: null, size: null, content_type: null, download_status: "external" },
    ]);
  });

  it("signed links parse to the same bucket and path as public ones", () => {
    expect(parseStorageUrl(SIGNED)).toEqual({ bucket: "communication-attachments", path: "attachments/1797305958692-ACH_info - E.png" });
    expect(parseStorageUrl(EXT)).toBeNull();
  });

  it("strips only the first upload prefix, exactly like the filename Resend is given", () => {
    expect(attachmentFilenameFromUrl(`${BASE}/public/b/attachments/1795621008003-1795620784882-PNI.PDF`)).toBe("1795620784882-PNI.PDF");
    const src = fs.readFileSync(path.join(process.cwd(), "supabase/functions/crm-send-messages/index.ts"), "utf8");
    expect(src).toContain('.replace(/^\\d+-/, "")');
  });

  it("no message id or no URLs -> no rows", () => {
    expect(buildOutboundAttachmentRows("", [PUB])).toEqual([]);
    expect(buildOutboundAttachmentRows("m-1", null)).toEqual([]);
  });

  it("the function writes the rows only after the message row exists, and never fails the send over them", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "supabase/functions/crm-send-messages/index.ts"), "utf8");
    const msg = src.indexOf('.select("id").single()');
    const ins = src.indexOf('from("communication_attachment").insert(rows)');
    expect(msg).toBeGreaterThan(-1);
    expect(ins).toBeGreaterThan(msg);
    expect(src).toContain('console.error("outbound attachment rows failed:"');
  });
});
