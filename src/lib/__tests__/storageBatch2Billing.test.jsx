// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import fs from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SIGN_ON_READ_BUCKETS, clearSignedUrlCache } from "@/lib/storageUrls";
import { ENFORCED_READ_GATES } from "@/lib/storageReadAccess";
import { openableAttachmentUrls, isBillingDocumentLink } from "@/hooks/useCanReadBillingDocuments";
import StorageLink from "@/components/ui/StorageLink";
import PaymentAttachmentLinks from "@/components/billing/PaymentAttachmentLinks";
import PaymentPaperclip from "@/components/billing/PaymentPaperclip";
import ExistingAttachmentRow from "@/components/billing/ExistingAttachmentRow";
import InvoiceAttachmentsButton from "@/components/billing/InvoiceAttachmentsButton";
import ReceiptLink from "@/components/billing/ReceiptLink";
import CollectionEffortTimeline, { EffortAttachments } from "@/components/collections/CollectionEffortTimeline";
import W9StatusCard from "@/components/vendor/W9StatusCard";

// Storage lockdown stage 2a (billing-documents), code half. The migration that makes the bucket private is a separate pull
// request. No database, no network: Storage, the login and the data layer are mocked.

const auth = { current: null };
vi.mock("@/lib/AuthContext", () => ({
  useAuth: () => {
    if (!auth.current) throw new Error("useAuth must be used within an AuthProvider");
    return auth.current;
  },
}));
const createSignedUrl = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { storage: { from: () => ({ createSignedUrl }) } },
}));
const efforts = { rows: [] };
const invokeFn = vi.fn();
vi.mock("@/api/base44Client", () => {
  const base44 = {
    entities: { CollectionEffort: { filter: async () => efforts.rows } },
    functions: { invoke: (...a) => invokeFn(...a) },
  };
  return { base44, default: base44 };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const BASE = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public";
const B = `${BASE}/billing-documents`;

// The real stored shapes in the bucket. The collections one carries a %20 and a literal +, which must reach
// createSignedUrl decoded (a space and a +).
const SHAPES = [
  { name: "invoice-attachments", url: `${B}/invoice-attachments/inv-1/1700000000000.pdf`, path: "invoice-attachments/inv-1/1700000000000.pdf" },
  { name: "payment-proofs", url: `${B}/payment-proofs/pay-9/1700000000000-0.jpg`, path: "payment-proofs/pay-9/1700000000000-0.jpg" },
  { name: "receipts", url: `${B}/receipts/tx-7/1700000000000-0.png`, path: "receipts/tx-7/1700000000000-0.png" },
  { name: "collections (%20 and +)", url: `${B}/collections/case-3/Dispute%20letter+scan%201.pdf`, path: "collections/case-3/Dispute letter+scan 1.pdf" },
  { name: "vendor-w9", url: `${B}/vendor-w9/v-1/1700000000000-0.pdf`, path: "vendor-w9/v-1/1700000000000-0.pdf" },
];

const SEATS = {
  executive_director: { fr: "executive_director", user: { role: "user" }, finance: true },
  app_manager: { fr: "app_manager", user: { role: "user" }, finance: true },
  office_manager: { fr: "office_manager", user: { role: "user" }, finance: true },
  accounting_manager: { fr: "accounting_manager", user: { role: "user", department: "accounting", departments: ["accounting"] }, finance: true },
  resident_services_coordinator: { fr: "resident_services_coordinator", user: { role: "user" }, finance: true },
  team_lead_compliance_manager: {
    fr: "compliance_manager",
    user: { role: "user", tab_access: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"] },
    finance: false,
  },
  placement_agent: { fr: "placement_agent", user: { role: "user", department: "placement", departments: ["placement"], tab_access: [] }, finance: false },
  home_director: { fr: "home_director", user: { role: "user" }, finance: false },
  caregiver: { fr: "caregiver", user: { role: "user" }, finance: false },
  it_department: { fr: "it_department", user: { role: "user" }, finance: false },
};
const FINANCE = Object.entries(SEATS).filter(([, s]) => s.finance);
const NON_FINANCE = Object.entries(SEATS).filter(([, s]) => !s.finance);
const loginAs = (s) => {
  auth.current = { actualUser: s.user, actualFunctionalRole: s.fr, actualAdditionalRoles: s.add || [] };
};

let mounted = [];
async function mount(el) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
  });
  mounted.push({ host, root });
  return host;
}
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  });
}
async function click(node, init = {}) {
  const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  await act(async () => {
    node.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 0));
  });
  return ev;
}

let tab;
let openSpy;
beforeEach(() => {
  // The hide rule is a switch that ships OFF (see "SWITCH OFF" at the end). Every test above that section is about the
  // rule once it is ON, which is how stage 2b leaves it.
  ENFORCED_READ_GATES.add("billing-documents");
  clearSignedUrlCache();
  createSignedUrl.mockReset();
  invokeFn.mockReset();
  efforts.rows = [];
  tab = { location: { href: "" }, close: vi.fn() };
  openSpy = vi.spyOn(window, "open").mockImplementation(() => tab);
  auth.current = null;
});
afterEach(async () => {
  ENFORCED_READ_GATES.clear();
  for (const m of mounted) await act(async () => m.root.unmount());
  mounted = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const signedFor = (p) => `https://signed.example/${encodeURIComponent(p)}?token=t`;
const signOk = () => createSignedUrl.mockImplementation(async (p) => ({ data: { signedUrl: signedFor(p) }, error: null }));

// ---------------------------------------------------------------------------------------------------------------------
// 1. Source guards
// ---------------------------------------------------------------------------------------------------------------------

// Every file this PR changed or added to show a billing-documents link, and what each must use.
const SCREENS = [
  { file: "src/lib/storageUrls.js", has: [/'billing-documents', \/\/ storage lockdown stage 2a/] },
  { file: "src/hooks/useCanReadBillingDocuments.js", has: [/canReadBillingDocuments/, /actualFunctionalRole/] },
  { file: "src/components/billing/PaymentAttachmentLinks.jsx", has: [/import StorageLink/, /<StorageLink\b/, /useCanReadBillingDocuments/] },
  { file: "src/components/billing/PaymentPaperclip.jsx", has: [/import StorageLink/, /<StorageLink\b/, /useCanReadBillingDocuments/] },
  { file: "src/components/billing/ExistingAttachmentRow.jsx", has: [/import StorageLink/, /<StorageLink\b/, /import SignedImage/, /<SignedImage\b/, /useCanOpenStoredFile/] },
  { file: "src/components/billing/ReceiptLink.jsx", has: [/import StorageLink/, /<StorageLink\b/, /useCanOpenStoredFile/] },
  { file: "src/components/billing/PaymentHistory.jsx", has: [/import PaymentAttachmentLinks/, /<PaymentAttachmentLinks\b/] },
  { file: "src/components/billing/BillingActivityTab.jsx", has: [/import PaymentPaperclip/, /<PaymentPaperclip\b/] },
  { file: "src/components/billing/EditPaymentDialog.jsx", has: [/import ExistingAttachmentRow/, /<ExistingAttachmentRow\b/] },
  { file: "src/components/billing/InvoiceAttachmentsButton.jsx", has: [/import StorageLink/, /<StorageLink\b/, /useCanReadBillingDocuments/, /if \(!canReadBillingDocs\) return null/] },
  { file: "src/components/billing/InvoiceFormDialog.jsx", has: [/import StorageLink/, /<StorageLink\b/] },
  { file: "src/components/collections/CollectionEffortTimeline.jsx", has: [/import StorageLink/, /<StorageLink\b/, /useCanReadBillingDocuments/, /<EffortAttachments\b/] },
  { file: "src/components/transactions/EditCodingModal.jsx", has: [/import ReceiptLink/, /<ReceiptLink\b/] },
  { file: "src/pages/ExpenseCoding.jsx", has: [/import ReceiptLink/, /<ReceiptLink\b/] },
  { file: "src/pages/ReceiptsReview.jsx", has: [/import ReceiptLink/, /<ReceiptLink\b/] },
  { file: "src/pages/CodedTransactions.jsx", has: [/import ReceiptLink/, /<ReceiptLink\b/] },
  { file: "src/components/mobile/finance/CodeTransactionSheet.jsx", has: [/import SignedImage/, /<SignedImage\b/, /useCanOpenStoredFile/] },
  { file: "src/components/vendor/W9StatusCard.jsx", has: [/openStorageFile/, /useCanOpenStoredFile/, /canOpenW9 &&/] },
];

// Files another pull request owns (resident-documents / discharge-paperwork etc.). They are NOT checked here.
const OWNED_BY_OTHER_PR = [
  "src/components/residents/", "src/components/compliance/", "src/components/documents/", "src/components/security/",
  "src/components/notes/", "src/components/assessment/", "src/components/activation/", "src/components/bedlease/",
  "src/components/communications/", "src/components/carehome/",
  "src/components/billing/PniTab.jsx", "src/components/billing/PniTransactionDialog.jsx",
  "src/components/billing/BillingProfileSection.jsx", "src/components/billing/HoldEventDialog.jsx",
  "src/components/billing/HoldHistory.jsx", "src/components/billing/IncomeSetupSection.jsx",
  "src/components/billing/WrapPacketSection.jsx", "src/components/billing/SbaStatusSection.jsx",
  "src/components/alerts/RevisedSbaResolveDialog.jsx", "src/pages/Documents.jsx", "src/pages/Tasks.jsx",
];
const isOwnedByOther = (rel) =>
  OWNED_BY_OTHER_PR.some((p) => (p.endsWith("/") ? rel.startsWith(p) : rel === p)) || /^src\/components\/finance\/LIC.*Report\.jsx$/.test(rel);

function listJsx() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "__tests__" && e.name !== "node_modules") walk(p); continue; }
      if (p.endsWith(".jsx")) out.push(path.relative(ROOT, p));
    }
  };
  walk(path.join(ROOT, "src"));
  return out;
}

// The text of every `<tag ... attr={ EXPR }` in a source string (brace-balanced, so template literals with ${} survive).
function attrExpressions(src, tag, attr) {
  const out = [];
  const re = new RegExp(`<${tag}\\b[^>]*?\\b${attr}=\\{`, "gs");
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length;
    let depth = 1;
    let j = i;
    while (j < src.length && depth) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") depth--;
      j++;
    }
    out.push(src.slice(i, j - 1).trim());
  }
  return out;
}

describe("screens use StorageLink / SignedImage / openStorageFile", () => {
  for (const { file, has } of SCREENS) {
    it(`${file}`, () => {
      const src = read(file);
      for (const re of has) expect(src, String(re)).toMatch(re);
    });
  }

  it("billing-documents is first in the set, with the stage comment, and nothing else was disturbed", () => {
    const src = read("src/lib/storageUrls.js");
    expect(src).toMatch(/new Set\(\[\n  'billing-documents', \/\/ storage lockdown stage 2a\n  'ivr-audio',/);
  });

  it("WRITE paths are untouched: every uploader still stores a public-shaped link", () => {
    for (const f of [
      "src/components/billing/InvoiceAttachmentsButton.jsx",
      "src/components/billing/InvoiceFormDialog.jsx",
      "src/components/billing/CreateLegacyInvoiceDialog.jsx",
      "src/components/collections/LogContactDialog.jsx",
      "src/components/transactions/EditCodingModal.jsx",
      "src/components/mobile/finance/CodeTransactionSheet.jsx",
      "src/components/vendor/W9StatusCard.jsx",
      "src/pages/ExpenseCoding.jsx",
      "src/pages/ReceiptsReview.jsx",
      "src/pages/ReceiptSubmission.jsx",
      "src/pages/MobilePostPayment.jsx",
      "src/pages/PortalSubmissionQueue.jsx",
    ]) {
      expect(read(f), f).toMatch(/getPublicUrl\(/);
    }
    expect(read("src/lib/supabaseStorageClient.js")).toMatch(/getPublicFileUrl\(BUCKETS\.BILLING_DOCUMENTS, path\)/);
  });

  it("no .jsx file that touches a billing link column renders it through a raw <a href> or <img src> (other PR's files excluded)", () => {
    const COLUMNS = /attachment_urls|receipt_urls?\b|w9_url|attachmentUrls/;
    // Raw anchors/images that are fine in those files: in-page "#anchor" links, and local blob: previews of a file that
    // was just picked (never a stored link).
    const OK_HREF = /^`#/;
    const OK_SRC = /^(item\.preview|r\.preview|receiptPreview)$/;
    const hits = [];
    let filesChecked = 0;
    for (const rel of listJsx()) {
      if (isOwnedByOther(rel)) continue;
      const src = read(rel);
      if (!COLUMNS.test(src)) continue;
      filesChecked++;
      for (const e of attrExpressions(src, "a", "href")) if (!OK_HREF.test(e)) hits.push(`${rel}: <a href={${e}}>`);
      for (const e of attrExpressions(src, "img", "src")) if (!OK_SRC.test(e)) hits.push(`${rel}: <img src={${e}}>`);
      for (const m of src.matchAll(/window\.open\(([^)]*)\)/g)) {
        // an in-app route is fine; a stored link is not
        if (!/^`\//.test(m[1].trim())) hits.push(`${rel}: window.open(${m[1]})`);
      }
    }
    expect(filesChecked).toBeGreaterThan(15); // the scan really covered the screens that touch these columns
    expect(hits).toEqual([]);
  });

  it("no .jsx file at all (other PR's excluded) puts a billing link COLUMN straight into an anchor, image or window.open", () => {
    const COL = /(attachment_urls|receipt_urls?|w9_url)/;
    const hits = [];
    for (const rel of listJsx()) {
      if (isOwnedByOther(rel)) continue;
      const src = read(rel);
      for (const e of attrExpressions(src, "a", "href")) if (COL.test(e)) hits.push(`${rel}: href ${e}`);
      for (const e of attrExpressions(src, "img", "src")) if (COL.test(e)) hits.push(`${rel}: src ${e}`);
      for (const m of src.matchAll(/window\.open\(([^)]*)\)/g)) if (COL.test(m[1])) hits.push(`${rel}: window.open(${m[1]})`);
    }
    expect(hits).toEqual([]);
  });

  it("the guard itself catches a raw anchor (self-test, so it cannot silently pass on everything)", () => {
    const bad = `<a href={row.raw.attachment_urls[0]} target="_blank">x</a>\n<img\n src={vendor.w9_url} />`;
    expect(attrExpressions(bad, "a", "href")).toEqual(["row.raw.attachment_urls[0]"]);
    expect(attrExpressions(bad, "img", "src")).toEqual(["vendor.w9_url"]);
    expect(attrExpressions("<a className=\"x\" href={`#${f(c.id)}`}>", "a", "href")).toEqual(["`#${f(c.id)}`"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. Which buckets are signed
// ---------------------------------------------------------------------------------------------------------------------

describe("which buckets are signed on read", () => {
  it("billing-documents is", () => {
    expect(SIGN_ON_READ_BUCKETS.has("billing-documents")).toBe(true);
  });
  it("resident-photos is (private-buckets PR B4)", () => {
    expect(SIGN_ON_READ_BUCKETS.has("resident-photos")).toBe(true);
  });
  it("care-home-files is (private-buckets PR B3)", () => {
    expect(SIGN_ON_READ_BUCKETS.has("care-home-files")).toBe(true);
  });
  for (const b of ["communication-attachments"]) {
    it(`${b} is not (a later stage owns it)`, () => {
      expect(SIGN_ON_READ_BUCKETS.has(b)).toBe(false);
    });
  }
});

describe("openableAttachmentUrls / isBillingDocumentLink", () => {
  const ext = "https://example.com/a.pdf";
  it("a reader gets every non-blank link; a non-reader only the links that are not in billing-documents", () => {
    const urls = [SHAPES[0].url, ext, "", null, SHAPES[3].url];
    expect(openableAttachmentUrls(urls, true)).toEqual([SHAPES[0].url, ext, SHAPES[3].url]);
    expect(openableAttachmentUrls(urls, false)).toEqual([ext]);
    expect(openableAttachmentUrls(undefined, true)).toEqual([]);
    expect(openableAttachmentUrls("x", false)).toEqual([]);
  });
  it("only a billing-documents link on THIS project counts", () => {
    expect(isBillingDocumentLink(SHAPES[1].url)).toBe(true);
    expect(isBillingDocumentLink(`${BASE}/resident-documents/r/f.pdf`)).toBe(false);
    expect(isBillingDocumentLink("https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/public/billing-documents/x.pdf")).toBe(false);
    expect(isBillingDocumentLink("blob:abc")).toBe(false);
    expect(isBillingDocumentLink("")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. Click to open, per seat type and per stored path shape (StorageLink with the real stored shapes)
// ---------------------------------------------------------------------------------------------------------------------

describe("click to open a billing-documents link, per seat and per stored path shape", () => {
  for (const [seatName, s] of FINANCE) {
    for (const shape of SHAPES) {
      it(`${seatName} / ${shape.name}: renders, and a plain click signs the decoded path (3600 s) in a new tab`, async () => {
        loginAs(s);
        signOk();
        const host = await mount(<StorageLink value={shape.url}>Open</StorageLink>);
        const a = host.querySelector("a");
        expect(a).toBeTruthy();
        expect(a.getAttribute("href")).toBe(shape.url);
        expect(createSignedUrl).not.toHaveBeenCalled(); // never signed at render
        const ev = await click(a);
        expect(ev.defaultPrevented).toBe(true);
        expect(openSpy).toHaveBeenCalledWith("", "_blank");
        expect(createSignedUrl).toHaveBeenCalledTimes(1);
        expect(createSignedUrl).toHaveBeenCalledWith(shape.path, 3600);
        expect(tab.location.href).toBe(signedFor(shape.path));
      });
    }
  }
  for (const [seatName, s] of NON_FINANCE) {
    for (const shape of SHAPES) {
      it(`${seatName} / ${shape.name}: nothing is rendered and nothing is signed`, async () => {
        loginAs(s);
        signOk();
        const host = await mount(<StorageLink value={shape.url}>Open</StorageLink>);
        expect(host.innerHTML).toBe("");
        expect(createSignedUrl).not.toHaveBeenCalled();
        expect(openSpy).not.toHaveBeenCalled();
      });
    }
  }
});

describe("FALLBACK: when signing does not work the tab lands on the ORIGINAL stored link", () => {
  for (const shape of SHAPES) {
    it(`${shape.name}: signing returns an error`, async () => {
      loginAs(SEATS.accounting_manager);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      createSignedUrl.mockResolvedValue({ data: null, error: new Error("denied") });
      const host = await mount(<StorageLink value={shape.url}>Open</StorageLink>);
      await click(host.querySelector("a"));
      expect(createSignedUrl).toHaveBeenCalledWith(shape.path, 3600);
      expect(tab.location.href).toBe(shape.url);
      expect(tab.close).not.toHaveBeenCalled();
    });
    it(`${shape.name}: signing throws`, async () => {
      loginAs(SEATS.office_manager);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      createSignedUrl.mockRejectedValue(new Error("network"));
      const host = await mount(<StorageLink value={shape.url}>Open</StorageLink>);
      await click(host.querySelector("a"));
      expect(tab.location.href).toBe(shape.url);
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. The REAL changed components, per seat type
// ---------------------------------------------------------------------------------------------------------------------

describe("PaymentAttachmentLinks (Payment History: single payment and split check)", () => {
  const urls = [SHAPES[1].url, SHAPES[3].url];
  for (const [seatName, s] of FINANCE) {
    it(`${seatName}: heading, two labelled links, each signs at click`, async () => {
      loginAs(s);
      signOk();
      const host = await mount(<PaymentAttachmentLinks urls={urls} />);
      expect(host.textContent).toContain("Attachments:");
      const anchors = [...host.querySelectorAll("a")];
      expect(anchors.map((a) => a.textContent)).toEqual(["Check Image 1", "Check Image 2"]);
      expect(createSignedUrl).not.toHaveBeenCalled();
      await click(anchors[1]);
      expect(createSignedUrl).toHaveBeenCalledWith(SHAPES[3].path, 3600);
      expect(tab.location.href).toBe(signedFor(SHAPES[3].path));
    });
  }
  for (const [seatName, s] of NON_FINANCE) {
    it(`${seatName}: the whole block, heading included, is gone`, async () => {
      loginAs(s);
      const host = await mount(<PaymentAttachmentLinks urls={urls} />);
      expect(host.innerHTML).toBe("");
      expect(createSignedUrl).not.toHaveBeenCalled();
    });
  }
  it("a non-reader still sees an old external link (the block shows, with the stored order and label)", async () => {
    loginAs(SEATS.caregiver);
    const host = await mount(<PaymentAttachmentLinks urls={[SHAPES[1].url, "https://example.com/old.pdf"]} />);
    const anchors = [...host.querySelectorAll("a")];
    expect(anchors).toHaveLength(1);
    expect(anchors[0].textContent).toBe("Check Image 2");
    expect(anchors[0].getAttribute("href")).toBe("https://example.com/old.pdf");
  });
  it("empty or missing list renders nothing", async () => {
    loginAs(SEATS.executive_director);
    expect((await mount(<PaymentAttachmentLinks urls={[]} />)).innerHTML).toBe("");
    expect((await mount(<PaymentAttachmentLinks urls={undefined} />)).innerHTML).toBe("");
  });
});

describe("PaymentPaperclip (Billing Activity)", () => {
  const urls = [SHAPES[1].url, SHAPES[2].url];
  for (const [seatName, s] of FINANCE) {
    it(`${seatName}: shows the count, a click opens the FIRST attachment signed, and the click does not bubble to the row`, async () => {
      loginAs(s);
      signOk();
      const rowClick = vi.fn();
      const host = await mount(<div onClick={rowClick}><PaymentPaperclip urls={urls} /></div>);
      const a = host.querySelector("a");
      expect(a.textContent).toBe("(2)");
      expect(a.getAttribute("title")).toBe("2 attachment(s)");
      await click(a);
      expect(createSignedUrl).toHaveBeenCalledWith(SHAPES[1].path, 3600);
      expect(rowClick).not.toHaveBeenCalled();
    });
  }
  for (const [seatName, s] of NON_FINANCE) {
    it(`${seatName}: no paperclip and no count`, async () => {
      loginAs(s);
      const host = await mount(<PaymentPaperclip urls={urls} />);
      expect(host.innerHTML).toBe("");
      expect(host.querySelector("svg")).toBeNull();
      expect(createSignedUrl).not.toHaveBeenCalled();
    });
  }
});

describe("ExistingAttachmentRow (Edit Payment dialog)", () => {
  for (const [seatName, s] of FINANCE) {
    it(`${seatName}: link signs at click; an image thumbnail is signed for display; remove still works`, async () => {
      loginAs(s);
      signOk();
      const onRemove = vi.fn();
      const host = await mount(<ExistingAttachmentRow url={SHAPES[1].url} label="Check Image" onRemove={onRemove} />); // .jpg => thumbnail
      await settle();
      const img = host.querySelector("img");
      expect(img).toBeTruthy();
      expect(img.getAttribute("src")).toBe(signedFor(SHAPES[1].path));
      const a = host.querySelector("a");
      expect(a.getAttribute("href")).toBe(SHAPES[1].url);
      // The thumbnail already signed this file; the click reuses that cached link, so Storage is asked only once.
      await click(a);
      expect(createSignedUrl).toHaveBeenCalledTimes(1);
      expect(createSignedUrl).toHaveBeenCalledWith(SHAPES[1].path, 3600);
      expect(tab.location.href).toBe(signedFor(SHAPES[1].path));
      await click(host.querySelector('button[title="Remove attachment"]'));
      expect(onRemove).toHaveBeenCalledTimes(1);
    });
  }
  for (const [seatName, s] of NON_FINANCE) {
    it(`${seatName}: label only, no link, no image, nothing signed; remove still works`, async () => {
      loginAs(s);
      signOk();
      const onRemove = vi.fn();
      const host = await mount(<ExistingAttachmentRow url={SHAPES[1].url} label="Check Image" onRemove={onRemove} />);
      await settle();
      expect(host.querySelector("a")).toBeNull();
      expect(host.querySelector("img")).toBeNull();
      expect(host.textContent).toContain("Check Image");
      expect(createSignedUrl).not.toHaveBeenCalled();
      await click(host.querySelector('button[title="Remove attachment"]'));
      expect(onRemove).toHaveBeenCalledTimes(1);
    });
  }
});

describe("InvoiceAttachmentsButton (the paperclip on every invoice row)", () => {
  const invoice = { id: "inv-1", number: "LLC01-INV-2026-0001", attachment_urls: [SHAPES[0].url, SHAPES[3].url] };
  for (const [seatName, s] of FINANCE) {
    it(`${seatName}: button with count; the dialog lists the files and each link signs at click`, async () => {
      loginAs(s);
      signOk();
      const host = await mount(<InvoiceAttachmentsButton invoice={invoice} residentId="r1" />);
      const btn = host.querySelector("button");
      expect(btn).toBeTruthy();
      expect(btn.textContent).toBe("2");
      await click(btn);
      await settle();
      const links = [...document.body.querySelectorAll("a[href]")];
      expect(links.map((a) => a.getAttribute("href"))).toEqual([SHAPES[0].url, SHAPES[3].url]);
      expect(document.body.textContent).toContain("Upload receipt, PDF, or document");
      expect(createSignedUrl).not.toHaveBeenCalled();
      await click(links[1]);
      expect(createSignedUrl).toHaveBeenCalledWith(SHAPES[3].path, 3600);
      expect(tab.location.href).toBe(signedFor(SHAPES[3].path));
    });
  }
  for (const [seatName, s] of NON_FINANCE) {
    it(`${seatName}: the whole button (paperclip, count, dialog, upload) is hidden`, async () => {
      loginAs(s);
      const host = await mount(<InvoiceAttachmentsButton invoice={invoice} residentId="r1" />);
      expect(host.innerHTML).toBe("");
      expect(document.body.querySelector("button")).toBeNull();
      expect(createSignedUrl).not.toHaveBeenCalled();
    });
  }
});

describe("EffortAttachments and the real CollectionEffortTimeline (Collections)", () => {
  const rowsWith = (urls) => [{ id: "e1", contact_date: "2026-11-02", contact_method: "phone", outcome: "spoke_to_rp", attachment_urls: urls }];

  for (const [seatName, s] of FINANCE) {
    it(`${seatName}: timeline shows the evidence links and each signs at click (%20 and + decoded)`, async () => {
      loginAs(s);
      signOk();
      efforts.rows = rowsWith([SHAPES[3].url, SHAPES[2].url]);
      const host = await mount(<CollectionEffortTimeline collectionCaseId="case-3" />);
      await settle();
      const anchors = [...host.querySelectorAll("a")];
      expect(anchors).toHaveLength(2);
      expect(createSignedUrl).not.toHaveBeenCalled();
      await click(anchors[0]);
      expect(createSignedUrl).toHaveBeenCalledWith(SHAPES[3].path, 3600);
      expect(tab.location.href).toBe(signedFor(SHAPES[3].path));
    });
  }
  for (const [seatName, s] of NON_FINANCE) {
    it(`${seatName}: the timeline still renders the effort, with no evidence row and no link`, async () => {
      loginAs(s);
      efforts.rows = rowsWith([SHAPES[3].url, SHAPES[2].url]);
      const host = await mount(<CollectionEffortTimeline collectionCaseId="case-3" />);
      await settle();
      expect(host.textContent).toContain("Nov 2, 2026");
      expect(host.textContent).toContain("Phone");
      expect(host.querySelector("a")).toBeNull();
      expect(host.querySelector("svg.lucide-paperclip")).toBeNull();
      expect(createSignedUrl).not.toHaveBeenCalled();
    });
  }
  it("EffortAttachments: not an array, or empty, renders nothing", async () => {
    loginAs(SEATS.executive_director);
    expect((await mount(<EffortAttachments urls={null} />)).innerHTML).toBe("");
    expect((await mount(<EffortAttachments urls={[]} />)).innerHTML).toBe("");
    expect((await mount(<EffortAttachments urls={{ 0: "x" }} />)).innerHTML).toBe("");
  });
});

describe("ReceiptLink (Expense Coding, Receipts Review, Coded Transactions, Edit Coding modal)", () => {
  const url = SHAPES[2].url;
  for (const [seatName, s] of FINANCE) {
    it(`${seatName}: View Receipt signs at click`, async () => {
      loginAs(s);
      signOk();
      const host = await mount(<ReceiptLink url={url} className="k" fallback={<span>Receipt on file</span>}>View Receipt</ReceiptLink>);
      const a = host.querySelector("a");
      expect(a.textContent).toBe("View Receipt");
      expect(a.className).toBe("k");
      await click(a);
      expect(createSignedUrl).toHaveBeenCalledWith(SHAPES[2].path, 3600);
      expect(tab.location.href).toBe(signedFor(SHAPES[2].path));
    });
  }
  for (const [seatName, s] of NON_FINANCE) {
    it(`${seatName}: no link; the plain "Receipt on file" text stands in so the badge is not empty`, async () => {
      loginAs(s);
      const host = await mount(<ReceiptLink url={url} fallback={<span>Receipt on file</span>}>View Receipt</ReceiptLink>);
      expect(host.querySelector("a")).toBeNull();
      expect(host.textContent).toBe("Receipt on file");
      expect(createSignedUrl).not.toHaveBeenCalled();
    });
  }
  it("with no fallback a non-reader gets nothing; a blank url renders nothing for everyone; an old external receipt keeps its link", async () => {
    loginAs(SEATS.caregiver);
    expect((await mount(<ReceiptLink url={url}>View</ReceiptLink>)).innerHTML).toBe("");
    expect((await mount(<ReceiptLink url="">View</ReceiptLink>)).innerHTML).toBe("");
    const host = await mount(<ReceiptLink url="https://example.com/old-receipt.pdf">View</ReceiptLink>);
    expect(host.querySelector("a").getAttribute("href")).toBe("https://example.com/old-receipt.pdf");
  });
  it("FALLBACK: a failed signature lands on the stored receipt link", async () => {
    loginAs(SEATS.accounting_manager);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    createSignedUrl.mockResolvedValue({ data: null, error: new Error("denied") });
    const host = await mount(<ReceiptLink url={url}>View</ReceiptLink>);
    await click(host.querySelector("a"));
    expect(tab.location.href).toBe(url);
  });
});

describe("W9StatusCard (Vendors): the View button is PIN-gated, and opens through openStorageFile", () => {
  const vendor = (w9_url) => ({ id: "v-1", tax_id_type: "ein", w9_url, w9_received_at: "2026-01-05", w9_expires_at: "2027-01-31" });
  const viewButton = (host) => [...host.querySelectorAll("button")].find((b) => /View/.test(b.textContent) && b.getAttribute("title")?.startsWith("PIN required"));

  for (const [seatName, s] of FINANCE) {
    it(`${seatName}: View is offered; after a correct PIN the W-9 opens through a freshly signed link`, async () => {
      loginAs(s);
      signOk();
      invokeFn.mockResolvedValue({ data: {} });
      const host = await mount(<W9StatusCard vendor={vendor(SHAPES[4].url)} />);
      await click(viewButton(host));
      const input = document.body.querySelector('input[type="password"]');
      expect(input).toBeTruthy();
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        setter.call(input, "135790");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const go = [...document.body.querySelectorAll("button")].find((b) => /View W-9/.test(b.textContent));
      expect(go.disabled).toBe(false);
      expect(createSignedUrl).not.toHaveBeenCalled(); // not before the PIN is right
      await click(go);
      await settle();
      expect(invokeFn).toHaveBeenCalledWith("verifySSNPin", { pin: "135790", vendor_id: "v-1" });
      expect(createSignedUrl).toHaveBeenCalledWith(SHAPES[4].path, 3600);
      expect(tab.location.href).toBe(signedFor(SHAPES[4].path));
    });
  }
  for (const [seatName, s] of NON_FINANCE) {
    it(`${seatName}: a billing-documents W-9 has no View button (the "on file" line stays)`, async () => {
      loginAs(s);
      const host = await mount(<W9StatusCard vendor={vendor(SHAPES[4].url)} />);
      expect(viewButton(host)).toBeUndefined();
      expect(host.textContent).toContain("W-9 document on file");
    });
  }
  it("an old W-9 link outside billing-documents (base44 era) keeps its View button for everyone and opens with window.open", async () => {
    loginAs(SEATS.caregiver);
    invokeFn.mockResolvedValue({ data: {} });
    const old = "https://example.com/files/w9-old.pdf";
    const host = await mount(<W9StatusCard vendor={vendor(old)} />);
    expect(viewButton(host)).toBeTruthy();
    await click(viewButton(host));
    const input = document.body.querySelector('input[type="password"]');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(input, "135790");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click([...document.body.querySelectorAll("button")].find((b) => /View W-9/.test(b.textContent)));
    await settle();
    expect(openSpy).toHaveBeenCalledWith(old, "_blank", "noopener,noreferrer");
    expect(createSignedUrl).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// SWITCH OFF: the state before stage 2b (the code PR shipped in it). Fully behavior-neutral: every seat sees every billing link, every
// whole-affordance (paperclip, count, "Attachments:" block, invoice button, W-9 View) is shown. Stage 2b adds
// 'billing-documents' to ENFORCED_READ_GATES; nothing else changes the rule.
// ---------------------------------------------------------------------------------------------------------------------
describe("SWITCH OFF (the state before stage 2b): the hide does not apply to any seat", () => {
  beforeEach(() => {
    ENFORCED_READ_GATES.clear();
  });

  it("the shipped source enforces billing-documents (stage 2b) and nothing else", () => {
    const src = read("src/lib/storageReadAccess.js").split("\n").filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//")).join("\n");
    expect(src).toMatch(/export const ENFORCED_READ_GATES = new Set\(\['billing-documents'\]\);/);
  });

  for (const [seatName, s] of Object.entries(SEATS)) {
    it(`${seatName}: PaymentPaperclip, PaymentAttachmentLinks, InvoiceAttachmentsButton, EffortAttachments, ReceiptLink and ExistingAttachmentRow all render`, async () => {
      loginAs(s);
      signOk();
      const urls = [SHAPES[1].url, SHAPES[2].url];
      expect((await mount(<PaymentPaperclip urls={urls} />)).querySelector("a")?.textContent).toBe("(2)");
      expect((await mount(<PaymentAttachmentLinks urls={urls} />)).textContent).toContain("Attachments:");
      const invoice = { id: "inv-1", number: "X", attachment_urls: [SHAPES[0].url] };
      expect((await mount(<InvoiceAttachmentsButton invoice={invoice} residentId="r1" />)).querySelector("button")).toBeTruthy();
      expect((await mount(<EffortAttachments urls={[SHAPES[3].url]} />)).querySelector("a")).toBeTruthy();
      const rl = await mount(<ReceiptLink url={SHAPES[2].url} fallback={<span>Receipt on file</span>}>View Receipt</ReceiptLink>);
      expect(rl.querySelector("a")?.textContent).toBe("View Receipt");
      // a PDF, so there is no image thumbnail (a thumbnail is signed when it is rendered, by design)
      const row = await mount(<ExistingAttachmentRow url={SHAPES[0].url} label="Check Image 1" onRemove={() => {}} />);
      expect(row.querySelector("a")).toBeTruthy();
      expect(createSignedUrl).not.toHaveBeenCalled(); // nothing is signed at render
    });

    it(`${seatName}: a click on a billing link still opens it signed (the bucket is in the signed set)`, async () => {
      loginAs(s);
      signOk();
      const host = await mount(<ReceiptLink url={SHAPES[1].url}>View</ReceiptLink>);
      await click(host.querySelector("a"));
      expect(createSignedUrl).toHaveBeenCalledWith(SHAPES[1].path, 3600);
      expect(tab.location.href).toBe(signedFor(SHAPES[1].path));
    });
  }

  it("no AuthProvider (a static render) also shows the link while the switch is off", async () => {
    auth.current = null;
    const host = await mount(<PaymentPaperclip urls={[SHAPES[1].url]} />);
    expect(host.querySelector("a")).toBeTruthy();
  });
});
