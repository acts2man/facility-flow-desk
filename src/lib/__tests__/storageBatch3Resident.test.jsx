// @vitest-environment jsdom
import React, { act } from "react";
import fs from "node:fs";
import path from "node:path";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  SIGN_ON_READ_BUCKETS,
  clearSignedUrlCache,
  needsSigning,
  resolveStorageUrl,
} from "@/lib/storageUrls";
import { fetchStoredFile } from "@/lib/storageFetch";
import StorageLink from "@/components/ui/StorageLink";
import SensitiveDocLink from "@/components/security/SensitiveDocLink";
import ResidentDocumentsSection from "@/components/residents/ResidentDocumentsSection";
import ResidentDocumentsTab from "@/components/residents/ResidentDocumentsTab";
import MobileDocumentsTab from "@/components/mobile/residents/tabs/DocumentsTab";
import LIC602Section from "@/components/compliance/LIC602Section";
import LIC603Section from "@/components/compliance/LIC603Section";
import LIC625Section from "@/components/compliance/LIC625Section";
import NoteCard from "@/components/notes/NoteCard";
import CustomRateBanner from "@/components/residents/CustomRateBanner";
import LeadDocumentsSection from "@/components/assessment/LeadDocumentsSection";
import WrapPacketChecklist from "@/components/assessment/WrapPacketChecklist";
import HoldHistory from "@/components/billing/HoldHistory";
import { Button } from "@/components/ui/button";
import { WRAP_PACKET_DOCS } from "@/lib/wrapPacket";

// Storage lockdown stage 3a (code half): resident-documents. (discharge-paperwork was split out on 2026-11-28; see its own PR.)
// No database, no network: Storage, the login and the entity layer are mocked. What is REAL here: StorageLink,
// SensitiveDocLink, openStorageFile, resolveStorageUrl, and the changed screens listed in REAL_SCREENS.

const h = vi.hoisted(() => ({
  auth: { current: null },
  rows: {},
  buckets: [],
  invoke: vi.fn(),
  view: vi.fn(),
}));
// Cheema / SS Card open through the sensitive-doc-access edge function (migration 20261216003000 locks the
// stored file in storage), so the sensitive branch never signs the stored link itself.
vi.mock("@/lib/pinLockedDocsApi", async (importOriginal) => ({
  ...(await importOriginal()),
  viewPinLockedDoc: (...a) => h.view(...a),
}));

vi.mock("@/lib/AuthContext", () => ({
  useAuth: () => {
    if (!h.auth.current) throw new Error("useAuth must be used within an AuthProvider");
    return h.auth.current;
  },
}));
const createSignedUrl = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    storage: {
      from: (bucket) => {
        h.buckets.push(bucket);
        return { createSignedUrl };
      },
    },
  },
}));
vi.mock("@/api/base44Client", () => {
  const entities = new Proxy(
    {},
    {
      get: (_t, name) => ({
        filter: async () => h.rows[name] || [],
        list: async () => h.rows[name] || [],
      }),
    },
  );
  const base44 = { entities, functions: { invoke: (...a) => h.invoke(...a) }, auth: { me: async () => null } };
  return { base44, default: base44 };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// some changed components (mobile DocumentsTab) use JSX without importing React; vitest transforms JSX classically
globalThis.React = React;

const BASE = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public";
const RETIRED = "https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/public";
const UUID = "0b8c8b8e-1111-4222-8333-444455556666";
// Real stored shapes: <uuid>/<ts>-<name>.<ext>, one with a %20 and one with a +; discharge-paperwork uses misc/.
const RD_URL = `${BASE}/resident-documents/${UUID}/1731000000000-Care%20Plan+v2.pdf`;
const RD_PATH = `${UUID}/1731000000000-Care Plan+v2.pdf`;
const RD_URL_B = `${BASE}/resident-documents/${UUID}/1731000000001-income_packet.pdf`;
const RD_PATH_B = `${UUID}/1731000000001-income_packet.pdf`;
const DP_URL = `${BASE}/discharge-paperwork/misc/1731000000002-x.pdf`;
const DP_PATH = "misc/1731000000002-x.pdf";
const SIGNED = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/sign/x?token=T1";
// the wrap-packet document type the checklist shows first (shared list)
const WRAP_KEY = WRAP_PACKET_DOCS[0].type;
const RETIRED_URL = `${RETIRED}/resident-documents/${UUID}/1700000000000-old.pdf`;

// Every seat type that exists live (Storage policy app_buckets_all: any signed-in login may read) plus caregiver and IT.
const SEATS = {
  executive_director: { fr: "executive_director", user: { role: "user" } },
  app_manager: { fr: "app_manager", user: { role: "user" } },
  office_manager: { fr: "office_manager", user: { role: "user" } },
  accounting_manager: { fr: "accounting_manager", user: { role: "user", department: "accounting", departments: ["accounting"] } },
  resident_services_coordinator: { fr: "resident_services_coordinator", user: { role: "user" } },
  placement_agent: { fr: "placement_agent", user: { role: "user", department: "placement", departments: ["placement"], tab_access: [] } },
  team_lead_compliance_manager: { fr: "compliance_manager", user: { role: "user", tab_access: ["Documents", "Residents"] } },
  home_director: { fr: "home_director", user: { role: "user" } },
  caregiver: { fr: "caregiver", user: { role: "user" } },
  it_department: { fr: "it_department", user: { role: "user" } },
};
const loginAs = (s) => {
  h.auth.current = { actualUser: s.user, actualFunctionalRole: s.fr, actualAdditionalRoles: s.add || [] };
};

let mounted = [];
function withQuery(el) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return <QueryClientProvider client={qc}>{el}</QueryClientProvider>;
}
async function mount(el) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(el);
  });
  // let react-query resolve and re-render
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  mounted.push({ host, root });
  return host;
}
async function click(node, init = {}) {
  const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  await act(async () => {
    node.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 0));
  });
  return ev;
}
const linkByText = (host, text) =>
  [...host.querySelectorAll("a")].find((a) => (a.textContent || "").includes(text));

let tab;
let openSpy;
beforeEach(() => {
  clearSignedUrlCache();
  createSignedUrl.mockReset();
  createSignedUrl.mockResolvedValue({ data: { signedUrl: SIGNED }, error: null });
  h.buckets.length = 0;
  h.rows = {};
  h.invoke.mockReset();
  h.view.mockReset();
  tab = { location: { href: "" }, close: vi.fn() };
  openSpy = vi.spyOn(window, "open").mockImplementation(() => tab);
  h.auth.current = null;
});
afterEach(async () => {
  for (const m of mounted) await act(async () => m.root.unmount());
  mounted = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------------------------
// 1. Which source files were converted, and a repo-wide guard
// ---------------------------------------------------------------------------------------------------------------
const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// file -> what it must use. `link` = StorageLink, `open` = openStorageFile, `img` = SignedImage, `fetch` = fetchStoredFile.
const SCREENS = [
  ["src/components/security/SensitiveDocLink.jsx", ["link"]],
  ["src/components/residents/ResidentDocumentsSection.jsx", ["link"]],
  ["src/components/residents/TransportationTab.jsx", ["link"]],
  ["src/components/residents/CustomRateBanner.jsx", ["link"]],
  ["src/components/compliance/LIC602Section.jsx", ["link"]],
  ["src/components/compliance/LIC603Section.jsx", ["link"]],
  ["src/components/compliance/LIC625Section.jsx", ["link"]],
  ["src/components/finance/LIC602Report.jsx", ["link"]],
  ["src/components/finance/LIC603Report.jsx", ["link"]],
  ["src/components/finance/LIC625Report.jsx", ["link"]],
  ["src/components/documents/AdmissionAgreement604Generator.jsx", ["link"]],
  ["src/components/documents/MasterCareECMReferralGenerator.jsx", ["link"]],
  ["src/components/documents/DementiaAssessmentGenerator.jsx", ["img"]],
  ["src/components/documents/HeavyCareAssessmentGenerator.jsx", ["img"]],
  ["src/components/documents/MentalHealthAssessmentGenerator.jsx", ["img"]],
  ["src/components/documents/RCFEPlacementEvaluationGenerator.jsx", ["img"]],
  ["src/components/billing/PniTab.jsx", ["link", "open"]],
  ["src/components/billing/PniTransactionDialog.jsx", ["link", "img"]],
  ["src/components/billing/BillingProfileSection.jsx", ["link"]],
  ["src/components/billing/HoldHistory.jsx", ["link"]],
  ["src/components/billing/IncomeSetupSection.jsx", ["link"]],
  ["src/components/billing/WrapPacketSection.jsx", ["link"]],
  ["src/components/assessment/LeadDocumentsSection.jsx", ["link"]],
  ["src/components/assessment/WrapPacketChecklist.jsx", ["link"]],
  ["src/components/notes/NoteCard.jsx", ["link"]],
  ["src/components/insurance/InsuranceWorkflowPanel.jsx", ["link"]],
  ["src/pages/Documents.jsx", ["open"]],
  ["src/pages/TrelloFileMigration.jsx", ["link"]],
  ["src/lib/pniStatement.js", ["fetch"]],
];
const IMPORT_FOR = {
  link: /import StorageLink from ["']@\/components\/ui\/StorageLink["']/,
  open: /import \{[^}]*\bopenStorageFile\b[^}]*\} from ["']@\/lib\/storageUrls["']/,
  img: /import SignedImage from ["']@\/components\/ui\/SignedImage["']/,
  fetch: /import \{[^}]*\bfetchStoredFile\b[^}]*\} from ["']@\/lib\/storageFetch["']/,
};
const USE_FOR = {
  link: /<StorageLink\b/,
  open: /\bopenStorageFile\(/,
  img: /<SignedImage\b/,
  fetch: /\bfetchStoredFile\(/,
};

describe("source guard: every converted screen uses the shared helpers", () => {
  for (const [file, kinds] of SCREENS) {
    for (const k of kinds) {
      it(`${file} imports and uses ${k}`, () => {
        const src = read(file);
        expect(src).toMatch(IMPORT_FOR[k]);
        expect(src).toMatch(USE_FOR[k]);
      });
    }
  }

  it("pniStatement.js no longer does a raw fetch of a stored receipt", () => {
    const src = read("src/lib/pniStatement.js");
    expect(src).not.toMatch(/\bfetch\(url\)/);
    expect(src).toMatch(/fetchStoredFile\(url\)/);
  });

  it("SensitiveDocLink keeps no raw window.open of the stored link (PIN gate itself is unchanged)", () => {
    const src = read("src/components/security/SensitiveDocLink.jsx");
    expect(src).not.toMatch(/window\.open\(fileUrl/);
    expect(src).toMatch(/getSSNPinStatus/);
    // Cheema / SS Card: the server checks the PIN and signs (sensitive-doc-access); the stored link is never opened.
    expect(src).toMatch(/viewPinLockedDoc\(documentId, pin\)/);
    expect(src).not.toMatch(/verifySSNPin|openStorageFile/);
  });

  // The files other PRs own (billing-documents, care-home-files, communications, resident photos) and the places where
  // a raw anchor is correct for a reason written next to it.
  const OTHER_PRS = [
    /^src\/components\/billing\/(BillingActivityTab|PaymentHistory|InvoiceAttachmentsButton|InvoiceFormDialog|CreateLegacyInvoiceDialog|EditPaymentDialog|InvoiceList|StatementsTab)\.jsx$/,
    /^src\/components\/(collections|transactions|mobile\/finance|vendor|communications|carehome)\//,
    /^src\/pages\/(CodedTransactions|ReceiptsReview|ExpenseCoding|MobileExpenseCoding|PortalSubmissionQueue|MobilePostPayment|ReceiptSubmission|FinanceDashboard|DailyOperations|AlertCenter|Tasks|Residents)\.jsx$/,
    /^src\/lib\/(paymentDisplay|paymentAttachmentLabel|sourceOfTruth)\.js$/,
    /^src\/hooks\/useFinanceAlerts\.js$/,
    /^src\/components\/AlertBadge\.jsx$/,
  ];
  const ALLOWED_RAW = {
    // staff documents are care-home-files (a later stage), not resident-documents
    "src/components/workforce/StaffDocumentsTab.jsx": "staff documents live in care-home-files (later stage)",
    // the shared component's own doc comment
    "src/components/ui/StorageLink.jsx": "doc comment only",
  };
  const COLUMNS =
    "file_url|document_url|pdf_url|receipt_url|loa_document_url|discharge_document_url|pcs_form_file_url|rate_exception_document_url|attachment_url";
  const RAW_HREF = new RegExp(`href=\\{[^}]*\\b(${COLUMNS})\\b[^}]*\\}`);
  const RAW_OPEN = new RegExp(`window\\.open\\([^)]*\\b(${COLUMNS})\\b`);

  function walk(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "__tests__" || e.name === "node_modules") continue;
        walk(p, out);
      } else if (/\.(jsx?|tsx?)$/.test(e.name)) out.push(p);
    }
    return out;
  }

  it("no raw href / window.open of a stored resident-document column anywhere else in src", () => {
    const offenders = [];
    for (const abs of walk(path.join(ROOT, "src"))) {
      const rel = path.relative(ROOT, abs).split(path.sep).join("/");
      if (OTHER_PRS.some((re) => re.test(rel)) || ALLOWED_RAW[rel]) continue;
      const lines = fs.readFileSync(abs, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // comments
        if (RAW_HREF.test(line) || RAW_OPEN.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("the allowed raw-anchor exceptions still exist (so the list cannot rot silently)", () => {
    for (const rel of Object.keys(ALLOWED_RAW)) expect(fs.existsSync(path.join(ROOT, rel))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 2. Bucket membership
// ---------------------------------------------------------------------------------------------------------------
describe("SIGN_ON_READ_BUCKETS for stage 3a", () => {
  it("resident-documents is signed on read", () => {
    expect(SIGN_ON_READ_BUCKETS.has("resident-documents")).toBe(true);
  });
  it("discharge-paperwork IS signed on read (private-buckets PR B1: it joins the set together with its migration)", () => {
    expect(SIGN_ON_READ_BUCKETS.has("discharge-paperwork")).toBe(true);
  });
  it("resident-photos IS signed on read (private-buckets PR B4)", () => {
    expect(SIGN_ON_READ_BUCKETS.has("resident-photos")).toBe(true);
  });
  it("care-home-files IS signed on read (private-buckets PR B3)", () => {
    expect(SIGN_ON_READ_BUCKETS.has("care-home-files")).toBe(true);
  });
  it("communication-attachments is not (other stage)", () => {
    for (const b of ["communication-attachments"]) {
      expect(SIGN_ON_READ_BUCKETS.has(b)).toBe(false);
    }
  });
  it("the stored shapes are recognised as needing a signature", () => {
    expect(needsSigning(RD_URL)).toBe(true);
    expect(needsSigning(DP_URL)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 3. Click-to-open per seat type (real StorageLink and real SensitiveDocLink)
// ---------------------------------------------------------------------------------------------------------------
describe.each(Object.entries(SEATS))("seat %s", (_name, seat) => {
  it("StorageLink: resident-documents link opens a new tab via createSignedUrl(decodedPath, 3600)", async () => {
    loginAs(seat);
    const host = await mount(<StorageLink value={RD_URL}>Open doc</StorageLink>);
    const a = linkByText(host, "Open doc");
    expect(a).toBeTruthy();
    expect(a.getAttribute("href")).toBe(RD_URL);
    await click(a);
    expect(createSignedUrl).toHaveBeenCalledTimes(1);
    expect(createSignedUrl).toHaveBeenCalledWith(RD_PATH, 3600);
    expect(h.buckets).toEqual(["resident-documents"]);
    expect(openSpy).toHaveBeenCalledWith("", "_blank");
    expect(tab.location.href).toBe(SIGNED);
  });

  it("StorageLink: a discharge-paperwork link opens signed (createSignedUrl(misc/..., 3600)) like every private bucket", async () => {
    loginAs(seat);
    const host = await mount(<StorageLink value={DP_URL}>Open discharge</StorageLink>);
    const ev = await click(linkByText(host, "Open discharge"));
    expect(ev.defaultPrevented).toBe(true);
    expect(createSignedUrl).toHaveBeenCalledWith(DP_PATH, 3600);
    expect(h.buckets).toEqual(["discharge-paperwork"]);
    expect(tab.location.href).toBe(SIGNED);
  });

  it("SensitiveDocLink (ordinary document type): plain click signs and opens a new tab", async () => {
    loginAs(seat);
    const host = await mount(
      <SensitiveDocLink documentType="poi_charity_letter" documentId="d1" residentId="r1" fileUrl={RD_URL} title="Open it">
        Open sensitive-wrapper doc
      </SensitiveDocLink>,
    );
    await click(linkByText(host, "Open sensitive-wrapper doc"));
    expect(createSignedUrl).toHaveBeenCalledWith(RD_PATH, 3600);
    expect(tab.location.href).toBe(SIGNED);
  });

  it("ResidentDocumentsSection row (real component): opens via createSignedUrl", async () => {
    loginAs(seat);
    h.rows.CareHomeFile = [
      { id: "f1", file_name: "Migrated.pdf", file_url: RD_URL, file_type: "application/pdf", card_title_or_source_group: "Docs" },
    ];
    const host = await mount(withQuery(<ResidentDocumentsSection residentId="r1" />));
    await click(linkByText(host, "Migrated.pdf"));
    expect(createSignedUrl).toHaveBeenCalledWith(RD_PATH, 3600);
    expect(tab.location.href).toBe(SIGNED);
  });

  it("Resident Documents tab (real component): a resident-documents row and a discharge-paperwork row both open signed", async () => {
    loginAs(seat);
    h.rows.ResidentDocument = [
      { id: "d1", document_name: "Care plan", document_type: "poi_charity_letter", file_url: RD_URL, created_date: "2026-11-01T00:00:00Z" },
      { id: "d2", document_name: "Discharge x", document_type: "discharge", file_url: DP_URL, created_date: "2026-11-02T00:00:00Z" },
    ];
    const host = await mount(withQuery(<ResidentDocumentsTab residentId="r1" />));
    await click(linkByText(host, "Care plan"));
    expect(createSignedUrl).toHaveBeenLastCalledWith(RD_PATH, 3600);
    createSignedUrl.mockClear();
    await click(linkByText(host, "Discharge x"));
    expect(createSignedUrl).toHaveBeenLastCalledWith(DP_PATH, 3600);
  });

  it("mobile Documents tab (real component): open icon signs at click", async () => {
    loginAs(seat);
    h.rows.ResidentDocument = [
      { id: "d1", file_name: "Mobile doc", document_name: "Mobile doc", document_type: "poi_charity_letter", file_url: RD_URL, created_date: "2026-11-01T00:00:00Z" },
    ];
    const host = await mount(withQuery(<MobileDocumentsTab resident={{ id: "r1" }} />));
    const a = host.querySelector('a[title="Open Mobile doc"]');
    expect(a).toBeTruthy();
    await click(a);
    expect(createSignedUrl).toHaveBeenCalledWith(RD_PATH, 3600);
    expect(tab.location.href).toBe(SIGNED);
  });

  for (const [n, Section, entity] of [
    ["602", LIC602Section, "LIC602Record"],
    ["603", LIC603Section, "LIC603Record"],
    ["625", LIC625Section, "LIC625Record"],
  ]) {
    it(`LIC ${n} section (real component): signed document opens`, async () => {
      loginAs(seat);
      h.rows[entity] = [
        { id: "l1", resident_id: "r1", expiration_date: "2030-01-01", status: "valid", document_url: RD_URL, created_date: "2026-11-01T00:00:00Z" },
      ];
      const host = await mount(withQuery(<Section residentId="r1" />));
      await click(linkByText(host, "View"));
      expect(createSignedUrl).toHaveBeenCalledWith(RD_PATH, 3600);
      expect(tab.location.href).toBe(SIGNED);
    });
  }

  it("NoteCard attachments (real component): attachment link signs at click", async () => {
    loginAs(seat);
    const note = {
      id: "n1", note_type: "care", body: "hello", author_user_id: "u1", author_role: "caregiver",
      created_date: "2026-11-01T00:00:00Z", attachments: [RD_URL, DP_URL],
    };
    const host = await mount(
      <NoteCard note={note} userMap={{}} followUp={null} onOpenFollowUp={() => {}} onDelete={() => {}} onStartEdit={() => {}} onCancelEdit={() => {}} onSaveEdit={() => {}} onAddFollowUp={() => {}} onTogglePin={() => {}} />,
    );
    await click(linkByText(host, "Attachment 1"));
    expect(createSignedUrl).toHaveBeenLastCalledWith(RD_PATH, 3600);
    createSignedUrl.mockClear();
    await click(linkByText(host, "Attachment 2")); // a discharge-paperwork link: signed too
    expect(createSignedUrl).toHaveBeenLastCalledWith(DP_PATH, 3600);
  });

  it("Custom rate banner approval document (real component): signs at click", async () => {
    loginAs(seat);
    h.rows.BillingProfile = [
      { id: "b1", status: "active", rate_exception: true, rate_amount: 1000, rate_type: "monthly", rate_exception_document_url: RD_URL_B, payer_name: "Private" },
    ];
    const host = await mount(withQuery(<CustomRateBanner residentId="r1" />));
    await click(host.querySelector('button[aria-label="Show custom rate details"]'));
    await click(linkByText(host, "Approval document"));
    expect(createSignedUrl).toHaveBeenCalledWith(RD_PATH_B, 3600);
    expect(tab.location.href).toBe(SIGNED);
  });

  it("Lead documents + wrap packet checklist (real components): signed at click", async () => {
    loginAs(seat);
    h.rows.LeadDocument = [
      { id: "ld1", lead_id: "l1", document_type: "other", document_name: "Lead other doc", file_url: RD_URL },
      { id: "ld2", lead_id: "l1", document_type: WRAP_KEY, document_name: "Wrap doc", file_url: RD_URL_B },
    ];
    const host = await mount(
      withQuery(
        <>
          <LeadDocumentsSection leadId="l1" />
          <WrapPacketChecklist leadId="l1" />
        </>,
      ),
    );
    await click(linkByText(host, "Lead other doc"));
    expect(createSignedUrl).toHaveBeenLastCalledWith(RD_PATH, 3600);
    await click(linkByText(host, "Wrap doc"));
    expect(createSignedUrl).toHaveBeenLastCalledWith(RD_PATH_B, 3600);
  });

  it("Hold history discharge document (real component): a discharge-paperwork link opens signed", async () => {
    loginAs(seat);
    h.rows.ResidentHoldEvent = [
      {
        id: "e1", resident_id: "r1", status: "returned", hold_type: "hospital", hold_start: "2026-10-01",
        discharge_document_url: DP_URL, discharge_doc_uploaded_at: "2026-10-05T00:00:00Z",
      },
    ];
    const host = await mount(withQuery(<HoldHistory residentId="r1" resident={{ id: "r1" }} billingProfiles={[]} />));
    const ev = await click(linkByText(host, "View Discharge Document"));
    expect(ev.defaultPrevented).toBe(true);
    expect(createSignedUrl).toHaveBeenCalledWith(DP_PATH, 3600);
  });
});


// ---------------------------------------------------------------------------------------------------------------
// 4. Sensitive document types: the PIN gate is unchanged, only the final open signs
// ---------------------------------------------------------------------------------------------------------------
describe("SensitiveDocLink sensitive branch (cheema_packet / social_security_card)", () => {
  async function typePin(host) {
    const input = document.body.querySelector('input[type="password"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    await act(async () => {
      setter.call(input, "123456");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  for (const [name, seat] of Object.entries(SEATS)) {
    it(`${name}: after a correct PIN the server's signed link opens; the stored link is never signed in the browser`, async () => {
      loginAs(seat);
      h.invoke.mockImplementation(async (fn) => {
        if (fn === "getSSNPinStatus") return { data: { can_access: true, has_pin: true, locked: false } };
        return { data: {} };
      });
      h.view.mockResolvedValue({ success: true, signed_url: SIGNED, expires_in: 60 });
      const host = await mount(
        <SensitiveDocLink documentType="cheema_packet" documentId="d9" residentId="r1" fileUrl={RD_URL}>
          Open cheema
        </SensitiveDocLink>,
      );
      const btn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Open cheema"));
      expect(btn).toBeTruthy();
      expect(host.querySelector("a")).toBeNull(); // still a button, never a bare link to the file
      await click(btn);
      expect(createSignedUrl).not.toHaveBeenCalled(); // the PIN comes first
      await typePin(host);
      const submit = [...document.body.querySelectorAll("button")].find((b) => b.textContent.trim() === "Submit");
      await click(submit);
      expect(h.view).toHaveBeenCalledWith("d9", "123456");
      expect(createSignedUrl).not.toHaveBeenCalled();
      expect(tab.location.href).toBe(SIGNED);
    });
  }

  it("a wrong PIN opens nothing and signs nothing", async () => {
    loginAs(SEATS.executive_director);
    h.invoke.mockImplementation(async (fn) => {
      if (fn === "getSSNPinStatus") return { data: { can_access: true, has_pin: true, locked: false } };
      return { data: {} };
    });
    h.view.mockResolvedValue({ success: false, error: "INVALID_PIN", attempts_remaining: 4 });
    const host = await mount(
      <SensitiveDocLink documentType="social_security_card" documentId="d9" residentId="r1" fileUrl={RD_URL}>
        Open ssn
      </SensitiveDocLink>,
    );
    await click([...host.querySelectorAll("button")].find((b) => b.textContent.includes("Open ssn")));
    await typePin(host);
    await click([...document.body.querySelectorAll("button")].find((b) => b.textContent.trim() === "Submit"));
    expect(createSignedUrl).not.toHaveBeenCalled();
    // The blank tab opened inside the click is closed again; nothing is navigated.
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe("");
    expect(document.body.textContent).toMatch(/Incorrect PIN\. 4 attempts remaining/);
  });
});

describe("SensitiveDocLink with no stored link", () => {
  it("renders the same inert anchor as before (the row does not disappear)", async () => {
    loginAs(SEATS.caregiver);
    const host = await mount(
      <SensitiveDocLink documentType="poi_charity_letter" documentId="d1" residentId="r1" fileUrl={null}>
        No link row
      </SensitiveDocLink>,
    );
    const a = linkByText(host, "No link row");
    expect(a).toBeTruthy();
    expect(a.hasAttribute("href")).toBe(false);
    expect(createSignedUrl).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 5. Fallback: signing fails -> the tab goes to the ORIGINAL stored link
// ---------------------------------------------------------------------------------------------------------------
describe("fallback to the stored link", () => {
  it("createSignedUrl returns an error: tab.location.href is the original stored link", async () => {
    loginAs(SEATS.executive_director);
    createSignedUrl.mockResolvedValue({ data: null, error: new Error("denied") });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const host = await mount(<StorageLink value={RD_URL}>Open doc</StorageLink>);
    await click(linkByText(host, "Open doc"));
    expect(tab.location.href).toBe(RD_URL);
    expect(tab.close).not.toHaveBeenCalled();
  });

  it("createSignedUrl throws: tab.location.href is the original stored link", async () => {
    loginAs(SEATS.home_director);
    createSignedUrl.mockRejectedValue(new Error("network down"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const host = await mount(<StorageLink value={RD_URL}>Open resident document</StorageLink>);
    await click(linkByText(host, "Open resident document"));
    expect(tab.location.href).toBe(RD_URL);
  });

  it("SensitiveDocLink ordinary type falls back the same way", async () => {
    loginAs(SEATS.caregiver);
    createSignedUrl.mockRejectedValue(new Error("boom"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const host = await mount(
      <SensitiveDocLink documentType="x" documentId="d" residentId="r" fileUrl={RD_URL}>Open fb</SensitiveDocLink>,
    );
    await click(linkByText(host, "Open fb"));
    expect(tab.location.href).toBe(RD_URL);
  });

  it("modified clicks (ctrl/cmd/middle) are left to the browser: no signing, href is the stored link", async () => {
    loginAs(SEATS.executive_director);
    const host = await mount(<StorageLink value={RD_URL}>Open doc</StorageLink>);
    const a = linkByText(host, "Open doc");
    await click(a, { ctrlKey: true });
    await click(a, { button: 1 });
    expect(createSignedUrl).not.toHaveBeenCalled();
    expect(a.getAttribute("href")).toBe(RD_URL);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 6. Retired-project URLs are never signed
// ---------------------------------------------------------------------------------------------------------------
describe("retired project links (host qepeuszaemuuurlpnjfl)", () => {
  it("is not signed, needs no signing, and resolves to the stored value", async () => {
    expect(needsSigning(RETIRED_URL)).toBe(false);
    expect(await resolveStorageUrl(RETIRED_URL)).toBe(RETIRED_URL);
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  for (const [name, seat] of Object.entries(SEATS)) {
    it(`${name}: StorageLink renders a plain anchor, click makes no signing call and does not open a blank tab`, async () => {
      loginAs(seat);
      const host = await mount(<StorageLink value={RETIRED_URL}>Old doc</StorageLink>);
      const a = linkByText(host, "Old doc");
      expect(a.getAttribute("href")).toBe(RETIRED_URL);
      const ev = await click(a);
      expect(ev.defaultPrevented).toBe(false);
      expect(createSignedUrl).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();
    });
  }

  it("a real screen (Resident Documents tab) with a retired link keeps the plain anchor", async () => {
    loginAs(SEATS.executive_director);
    h.rows.ResidentDocument = [
      { id: "d1", document_name: "Old retired", document_type: "poi_charity_letter", file_url: RETIRED_URL, created_date: "2026-11-01T00:00:00Z" },
    ];
    const host = await mount(withQuery(<ResidentDocumentsTab residentId="r1" />));
    const a = linkByText(host, "Old retired");
    expect(a.getAttribute("href")).toBe(RETIRED_URL);
    await click(a);
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it("fetchStoredFile on a retired link is a single plain fetch", async () => {
    const f = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", f);
    await fetchStoredFile(RETIRED_URL);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith(RETIRED_URL, undefined);
    expect(createSignedUrl).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 7. Button asChild + StorageLink (PniTab "View" button composition)
// ---------------------------------------------------------------------------------------------------------------
describe("Button asChild around StorageLink (PniTab ready-statement View button)", () => {
  it("keeps the button classes on the anchor and signs at click", async () => {
    loginAs(SEATS.accounting_manager);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const host = await mount(
      <Button asChild size="sm" variant="outline" className="border-amber-300">
        <StorageLink value={RD_URL} target="_blank" rel="noopener noreferrer">View statement</StorageLink>
      </Button>,
    );
    const a = linkByText(host, "View statement");
    expect(a.className).toContain("border-amber-300");
    await click(a);
    expect(createSignedUrl).toHaveBeenCalledWith(RD_PATH, 3600);
    expect(tab.location.href).toBe(SIGNED);
    // no React "function components cannot be given refs" warning
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(/cannot be given refs|Function components/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 8. fetchStoredFile (receipt images embedded in the PNI statement PDF)
// ---------------------------------------------------------------------------------------------------------------
describe("fetchStoredFile", () => {
  const okRes = (tag) => ({ ok: true, status: 200, tag });
  const badRes = (status) => ({ ok: false, status });
  afterEach(() => vi.unstubAllGlobals());

  it("signs first and fetches the signed link (one fetch)", async () => {
    const f = vi.fn().mockResolvedValue(okRes("signed"));
    vi.stubGlobal("fetch", f);
    const r = await fetchStoredFile(RD_URL, { headers: { a: "b" } });
    expect(createSignedUrl).toHaveBeenCalledWith(RD_PATH, 3600);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith(SIGNED, { headers: { a: "b" } });
    expect(r.tag).toBe("signed");
  });

  it("signed fetch not ok -> retried once with the ORIGINAL stored link", async () => {
    const f = vi.fn().mockResolvedValueOnce(badRes(403)).mockResolvedValueOnce(okRes("original"));
    vi.stubGlobal("fetch", f);
    const r = await fetchStoredFile(RD_URL);
    expect(f.mock.calls.map((c) => c[0])).toEqual([SIGNED, RD_URL]);
    expect(r.tag).toBe("original");
  });

  it("signed fetch throws -> retried once with the original stored link", async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(okRes("original"));
    vi.stubGlobal("fetch", f);
    const r = await fetchStoredFile(RD_URL);
    expect(f.mock.calls.map((c) => c[0])).toEqual([SIGNED, RD_URL]);
    expect(r.tag).toBe("original");
  });

  it("signing fails -> a single fetch of the original link (nothing to retry)", async () => {
    createSignedUrl.mockResolvedValue({ data: null, error: new Error("denied") });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = vi.fn().mockResolvedValue(okRes("original"));
    vi.stubGlobal("fetch", f);
    const r = await fetchStoredFile(RD_URL);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith(RD_URL, undefined);
    expect(r.tag).toBe("original");
  });

  it("both fail (not ok): the caller gets the original link's not-ok response, like a plain fetch", async () => {
    const f = vi.fn().mockResolvedValueOnce(badRes(403)).mockResolvedValueOnce(badRes(404));
    vi.stubGlobal("fetch", f);
    const r = await fetchStoredFile(RD_URL);
    expect(r).toEqual({ ok: false, status: 404 });
  });

  it("both fail (throw): the original link's error propagates", async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError("first")).mockRejectedValueOnce(new TypeError("second"));
    vi.stubGlobal("fetch", f);
    await expect(fetchStoredFile(RD_URL)).rejects.toThrow("second");
  });

  it("a public (unsigned) bucket is one plain fetch with no signing", async () => {
    const f = vi.fn().mockResolvedValue(okRes("plain"));
    vi.stubGlobal("fetch", f);
    const plain = `${BASE}/some-unlisted-public-bucket/a/b.png`;
    const r = await fetchStoredFile(plain);
    expect(createSignedUrl).not.toHaveBeenCalled();
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith(plain, undefined);
    expect(r.tag).toBe("plain");
  });
});

// The MasterCare move-in email: send-mc-notification (an edge function, no login) downloads attachment_url itself, so the
// wizard must hand it a signed link once discharge-paperwork is private. discharge-paperwork is in SIGN_ON_READ_BUCKETS (PR B1),
// so resolveStorageUrl hands the edge function a signed link. Source-level check; too heavy to mount.
describe("activation wizard: the MasterCare email attachment link is signed before it is sent", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "src/components/activation/ActivationSteps.jsx"), "utf8");
  it("imports resolveStorageUrl and awaits it for attachment_url", () => {
    expect(src).toMatch(/import \{ resolveStorageUrl \} from "@\/lib\/storageUrls"/);
    expect(src).toMatch(/attachment_url:\s*await resolveStorageUrl\(draft\.discharge_paperwork_url\)/);
    expect(src).not.toMatch(/attachment_url:\s*draft\.discharge_paperwork_url/);
  });
});
