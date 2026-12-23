// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SIGN_ON_READ_BUCKETS, clearSignedUrlCache } from "@/lib/storageUrls";
import {
  canOpenStoredFile, canReadBillingDocuments, READ_GATED_BUCKETS, ENFORCED_READ_GATES, isReadGateEnforced,
} from "@/lib/storageReadAccess";
import StorageLink from "@/components/ui/StorageLink";

// Shared plumbing for the storage lockdown code PRs (billing-documents; resident-documents + discharge-paperwork).
// Click-to-open per seat type, the fallback to the stored link when signing fails, and the hide rule for
// billing-documents. No database, no network: Storage and the login are mocked.

// The gates enforced AS SHIPPED. Tests that need the other state change the set and afterEach puts it back.
const SHIPPED_GATES = [...ENFORCED_READ_GATES];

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

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const BASE = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public";
const BILLING = `${BASE}/billing-documents/payment-proofs/p1/1700-0.pdf`;
// user-profile-photos is signed on read since batch 1 and has no narrower read rule: a stand-in for "a signed bucket
// that every signed-in login may open", which is how resident-documents and the others behave.
const OPEN_SIGNED = `${BASE}/user-profile-photos/u1/profile-1.jpg`;
const UNSIGNED = `${BASE}/zz-test-bucket/a/b.pdf`;

// One entry per seat type that exists live (6 primary roles on 9 active logins, 2026-11-28) plus the other seats.
const SEATS = {
  executive_director: { fr: "executive_director", user: { role: "user" }, finance: true },
  app_manager: { fr: "app_manager", user: { role: "user" }, finance: true },
  office_manager: { fr: "office_manager", user: { role: "user" }, finance: true },
  accounting_manager: { fr: "accounting_manager", user: { role: "user", department: "accounting", departments: ["accounting"] }, finance: true },
  resident_services_coordinator: { fr: "resident_services_coordinator", user: { role: "user" }, finance: true },
  additional_accounting_role: { fr: "home_director", add: ["accounting_manager"], user: { role: "user" }, finance: true },
  finance_tab_grant: { fr: "home_admin", user: { role: "user", tab_access: ["Finance"] }, finance: true },
  platform_admin_no_role: { fr: null, user: { role: "admin" }, finance: true },
  team_lead: {
    fr: "compliance_manager",
    user: { role: "user", tab_access: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"] },
    finance: false,
  },
  placement_agent: { fr: "placement_agent", user: { role: "user", department: "placement", departments: ["placement"], tab_access: [] }, finance: false },
  home_director: { fr: "home_director", user: { role: "user" }, finance: false },
  caregiver: { fr: "caregiver", user: { role: "user" }, finance: false },
  it_department: { fr: "it_department", user: { role: "user" }, finance: false },
};
const loginAs = (s) => {
  auth.current = { actualUser: s.user, actualFunctionalRole: s.fr, actualAdditionalRoles: s.add || [] };
};

let mounted = [];
async function mount(el) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(el);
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

let tab;
let openSpy;
beforeEach(() => {
  clearSignedUrlCache();
  createSignedUrl.mockReset();
  tab = { location: { href: "" }, close: vi.fn() };
  openSpy = vi.spyOn(window, "open").mockImplementation(() => tab);
  auth.current = null;
});
afterEach(async () => {
  ENFORCED_READ_GATES.clear(); // every test starts from the shipped state
  SHIPPED_GATES.forEach((b) => ENFORCED_READ_GATES.add(b));
  for (const m of mounted) await act(async () => m.root.unmount());
  mounted = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("buckets still public after the code PRs (later stages pin their own line away)", () => {
  // One line per bucket so each later stage deletes exactly its own line.
  // Every bucket of the private-buckets plan is flipped now (B2 was the last); the list stays as the place a future stage would use.
  const NOT_FLIPPED_YET = [];
  it("no bucket of the private-buckets plan is left public", () => {
    for (const b of ["communication-attachments", "care-home-files", "resident-photos", "discharge-paperwork"]) {
      expect(SIGN_ON_READ_BUCKETS.has(b)).toBe(true);
    }
  });
  for (const b of NOT_FLIPPED_YET) {
    it(`${b} is not signed on read yet`, () => {
      expect(SIGN_ON_READ_BUCKETS.has(b)).toBe(false);
    });
  }
});

describe("who may open a stored file (storageReadAccess)", () => {
  it("billing-documents is the only bucket with a narrower read rule", () => {
    expect(Object.keys(READ_GATED_BUCKETS)).toEqual(["billing-documents"]);
  });

  it("THE SWITCH IS ON for billing-documents, and for nothing else, as shipped (stage 2b)", () => {
    expect(SHIPPED_GATES).toEqual(["billing-documents"]);
    expect(isReadGateEnforced("billing-documents")).toBe(true);
    expect(isReadGateEnforced("resident-documents")).toBe(false);
  });

  for (const [name, s] of Object.entries(SEATS)) {
    it(`${name}: switch OFF => every seat opens billing-documents links (behavior-neutral)`, () => {
      ENFORCED_READ_GATES.clear();
      const seat = {
        functionalRole: s.fr, platformRole: s.user.role, additionalRoles: s.add || [],
        tabAccess: s.user.tab_access || [], departments: s.user.departments || [], department: s.user.department || null,
      };
      expect(canOpenStoredFile(BILLING, seat)).toBe(true);
      expect(canOpenStoredFile(OPEN_SIGNED, seat)).toBe(true);
    });

    it(`${name}: switch ON => billing-documents ${s.finance ? "opens" : "is hidden"}, every other bucket opens`, () => {
      ENFORCED_READ_GATES.add("billing-documents");
      const seat = {
        functionalRole: s.fr, platformRole: s.user.role, additionalRoles: s.add || [],
        tabAccess: s.user.tab_access || [], departments: s.user.departments || [], department: s.user.department || null,
      };
      expect(canReadBillingDocuments(seat)).toBe(s.finance);
      expect(canOpenStoredFile(BILLING, seat)).toBe(s.finance);
      expect(canOpenStoredFile(OPEN_SIGNED, seat)).toBe(true);
      expect(canOpenStoredFile(`${BASE}/resident-documents/r/f.pdf`, seat)).toBe(true);
    });
  }

  it("never hides what is not one of our Storage links", () => {
    const nobody = { functionalRole: "caregiver" };
    for (const v of ["https://example.com/a.pdf", "blob:abc", "", null, undefined,
      "https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/public/billing-documents/x.pdf"]) {
      expect(canOpenStoredFile(v, nobody)).toBe(true);
    }
  });
});

describe("<StorageLink> click to open, per seat type", () => {
  for (const [name, s] of Object.entries(SEATS)) {
    it(`${name}: a signed bucket opens in a new tab through a freshly signed link`, async () => {
      loginAs(s);
      createSignedUrl.mockResolvedValue({ data: { signedUrl: "https://signed.example/u1/profile-1.jpg?token=t" }, error: null });
      const host = await mount(<StorageLink value={OPEN_SIGNED}>Open</StorageLink>);
      const a = host.querySelector("a");
      expect(a.getAttribute("href")).toBe(OPEN_SIGNED); // the stored link stays as the href
      expect(a.getAttribute("target")).toBe("_blank");
      expect(createSignedUrl).not.toHaveBeenCalled(); // nothing is signed at render
      const ev = await click(a);
      expect(ev.defaultPrevented).toBe(true);
      expect(openSpy).toHaveBeenCalledWith("", "_blank");
      expect(createSignedUrl).toHaveBeenCalledWith("u1/profile-1.jpg", 3600);
      expect(tab.location.href).toBe("https://signed.example/u1/profile-1.jpg?token=t");
    });

    it(`${name}: switch OFF => a billing-documents link is shown`, async () => {
      ENFORCED_READ_GATES.clear();
      loginAs(s);
      const host = await mount(<StorageLink value={BILLING}>Receipt</StorageLink>);
      expect(host.querySelector("a")).toBeTruthy();
    });

    it(`${name}: switch ON => billing-documents is ${s.finance ? "shown and opens signed" : "not rendered at all"}`, async () => {
      ENFORCED_READ_GATES.add("billing-documents");
      loginAs(s);
      createSignedUrl.mockResolvedValue({ data: { signedUrl: "https://signed.example/p?token=t" }, error: null });
      const host = await mount(<StorageLink value={BILLING}>Receipt</StorageLink>);
      if (!s.finance) {
        expect(host.innerHTML).toBe("");
        expect(createSignedUrl).not.toHaveBeenCalled();
        return;
      }
      const a = host.querySelector("a");
      expect(a).toBeTruthy();
      // billing-documents joins SIGN_ON_READ_BUCKETS in the billing PR. Without it the link is the plain stored link.
      if (SIGN_ON_READ_BUCKETS.has("billing-documents")) {
        await click(a);
        expect(createSignedUrl).toHaveBeenCalledWith("payment-proofs/p1/1700-0.pdf", 3600);
        expect(tab.location.href).toBe("https://signed.example/p?token=t");
      } else {
        const ev = await click(a);
        expect(ev.defaultPrevented).toBe(false);
        expect(openSpy).not.toHaveBeenCalled();
      }
    });
  }

  it("FALLBACK: if signing fails the tab goes to the ORIGINAL stored link and a warning is logged", async () => {
    loginAs(SEATS.executive_director);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    createSignedUrl.mockResolvedValue({ data: null, error: new Error("denied") });
    const host = await mount(<StorageLink value={OPEN_SIGNED}>Open</StorageLink>);
    await click(host.querySelector("a"));
    expect(tab.location.href).toBe(OPEN_SIGNED);
    expect(tab.close).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it("FALLBACK: a signer that throws is handled the same way", async () => {
    loginAs(SEATS.placement_agent);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    createSignedUrl.mockRejectedValue(new Error("network"));
    const host = await mount(<StorageLink value={OPEN_SIGNED}>Open</StorageLink>);
    await click(host.querySelector("a"));
    expect(tab.location.href).toBe(OPEN_SIGNED);
  });

  it("a bucket that is not signed on read is the plain old anchor: no interception, no request", async () => {
    loginAs(SEATS.caregiver);
    const host = await mount(<StorageLink value={UNSIGNED}>Open</StorageLink>);
    const a = host.querySelector("a");
    expect(a.getAttribute("href")).toBe(UNSIGNED);
    const ev = await click(a);
    expect(ev.defaultPrevented).toBe(false);
    expect(openSpy).not.toHaveBeenCalled();
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it("a ctrl/cmd/shift/middle click is left to the browser (it opens the stored href)", async () => {
    loginAs(SEATS.executive_director);
    const host = await mount(<StorageLink value={OPEN_SIGNED}>Open</StorageLink>);
    const a = host.querySelector("a");
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      const ev = await click(a, init);
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("a blank value renders nothing; extra props reach the anchor; the caller's onClick still runs", async () => {
    loginAs(SEATS.executive_director);
    const onClick = vi.fn();
    expect((await mount(<StorageLink value="">x</StorageLink>)).innerHTML).toBe("");
    expect((await mount(<StorageLink value={null}>x</StorageLink>)).innerHTML).toBe("");
    createSignedUrl.mockResolvedValue({ data: { signedUrl: "https://signed.example/z" }, error: null });
    const host = await mount(<StorageLink value={OPEN_SIGNED} className="k" title="t" onClick={onClick}>Open</StorageLink>);
    const a = host.querySelector("a");
    expect(a.className).toBe("k");
    expect(a.getAttribute("title")).toBe("t");
    await click(a);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("outside a login (no provider): switch OFF shows a billing-documents link", async () => {
    ENFORCED_READ_GATES.clear();
    auth.current = null;
    expect((await mount(<StorageLink value={BILLING}>x</StorageLink>)).querySelector("a")).toBeTruthy();
  });

  it("outside a login (no provider) with the switch ON a billing-documents link is hidden and every other link still shows", async () => {
    ENFORCED_READ_GATES.add("billing-documents");
    auth.current = null;
    expect((await mount(<StorageLink value={BILLING}>x</StorageLink>)).innerHTML).toBe("");
    expect((await mount(<StorageLink value={UNSIGNED}>x</StorageLink>)).querySelector("a")).toBeTruthy();
  });
});
