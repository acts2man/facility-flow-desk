import { describe, it, expect } from "vitest";
import { groupAttachmentUrls, groupResidentPayments } from "@/lib/paymentDisplay";

// A split check (e.g. Check #1448) is one physical check applied to several
// invoices. The posting flow stamps the SAME uploaded image on every row of the
// split, so the group header must show that image once — not once per child row.
describe("groupAttachmentUrls", () => {
  it("dedupes the same check image carried on every row of a split", () => {
    const rows = [
      { id: "a", attachment_urls: ["https://x/check1448.jpg"] },
      { id: "b", attachment_urls: ["https://x/check1448.jpg"] },
    ];
    expect(groupAttachmentUrls(rows)).toEqual(["https://x/check1448.jpg"]);
  });

  it("keeps distinct images (front/back) in first-seen order", () => {
    const rows = [
      { id: "a", attachment_urls: ["https://x/front.jpg", "https://x/back.jpg"] },
      { id: "b", attachment_urls: ["https://x/front.jpg"] },
    ];
    expect(groupAttachmentUrls(rows)).toEqual(["https://x/front.jpg", "https://x/back.jpg"]);
  });

  it("unions images when only one row of the split carries one", () => {
    const rows = [
      { id: "a", attachment_urls: [] },
      { id: "b", attachment_urls: ["https://x/check1448.jpg"] },
    ];
    expect(groupAttachmentUrls(rows)).toEqual(["https://x/check1448.jpg"]);
  });

  it("returns nothing for a split with no attachments (no empty label block)", () => {
    expect(groupAttachmentUrls([{ id: "a" }, { id: "b", attachment_urls: null }])).toEqual([]);
    expect(groupAttachmentUrls()).toEqual([]);
  });

  it("ignores blank/whitespace URLs and trims", () => {
    const rows = [
      { id: "a", attachment_urls: ["", "  ", " https://x/check.jpg "] },
      { id: "b", attachment_urls: ["https://x/check.jpg"] },
    ];
    expect(groupAttachmentUrls(rows)).toEqual(["https://x/check.jpg"]);
  });

  it("feeds off the grouped item's payments — Check #1448, applied + held cash", () => {
    const payments = [
      { id: "a", resident_id: "r1", payment_date: "2026-08-04", reference_number: "1448", amount: 1200, attachment_urls: ["https://x/1448.jpg"] },
      { id: "b", resident_id: "r1", payment_date: "2026-08-04", reference_number: "1448", amount: 300, attachment_urls: ["https://x/1448.jpg"] },
    ];
    const [item] = groupResidentPayments(payments);
    expect(item.type).toBe("group");
    expect(groupAttachmentUrls(item.payments)).toEqual(["https://x/1448.jpg"]);
  });
});
