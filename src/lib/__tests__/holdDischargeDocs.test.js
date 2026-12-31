import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { dischargeUrlsOf, appendDischargeUrls, addedAtFromUrl, buildAddDischargeUpdate } from "@/lib/holdDischargeDocs";

const base = "https://x.supabase.co/storage/v1/object/public/resident-documents/abc/";
const a = `${base}1798678438148-fax_one.pdf`;
const b = `${base}1798678490392-fax_two.pdf`;
const c = `${base}1798700000000-new%20paper.pdf`;

describe("discharge documents on a hold", () => {
  it("reads one legacy file or the list", () => {
    expect(dischargeUrlsOf({ discharge_document_url: a })).toEqual([a]);
    expect(dischargeUrlsOf({ discharge_document_url: a, discharge_document_urls: [a, b] })).toEqual([a, b]);
    expect(dischargeUrlsOf({})).toEqual([]);
  });
  it("appends and never drops or reorders existing files", () => {
    expect(appendDischargeUrls({ discharge_document_url: a }, [b])).toEqual([a, b]);
    expect(appendDischargeUrls({ discharge_document_urls: [a, b] }, [c, a])).toEqual([a, b, c]);
  });
  it("the update touches only the list column", () => {
    const upd = buildAddDischargeUpdate({ discharge_document_url: a }, [b]);
    expect(Object.keys(upd)).toEqual(["discharge_document_urls"]);
  });
  it("reads when a file was added from its name", () => {
    expect(addedAtFromUrl(c).getTime()).toBe(1798700000000);
    expect(addedAtFromUrl(`${base}notimestamp.pdf`)).toBeNull();
    expect(addedAtFromUrl(null)).toBeNull();
  });
  it("the screen offers it on returned holds and the overseer list turns it on", () => {
    const hh = fs.readFileSync("src/components/billing/HoldHistory.jsx", "utf8");
    expect(hh).toContain("Add discharge document");
    expect(hh).toContain('event.status === "returned"');
    expect(hh).not.toMatch(/ResidentHoldEvent\.delete\([^)]*discharge/);
    const ov = fs.readFileSync("src/components/residents/OverseerResidentView.jsx", "utf8");
    expect(ov).toMatch(/<HoldHistory[^>]*readOnly canAddDischargeDocs/);
  });
});
