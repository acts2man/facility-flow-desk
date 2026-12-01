// The two screens that can send a wrap packet, rendered for each seat. submit-wrap-packet now refuses everyone outside
// five roles (leadership decision: compliance_manager / Team Lead may NOT send), so a seat the gate refuses must not be
// OFFERED the send control: it would only answer with an error toast. Same pattern as the payment receipt change
// (useCanGetPaymentReceipts). Everything else on those screens must stay exactly as it was for that seat.
// Node environment (renderToString, no jsdom), like pcpSectionMedicare.render.test.jsx.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";

vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

// who is "signed in" for the render
const seat = vi.hoisted(() => ({ functionalRole: "executive_director", platformRole: "user", additional: [], tabs: [] }));
const DOCS = ["lic_602", "rate_justification", "poi_charity_letter", "mc_scorecard", "discharge_paperwork"]
  .map((t, i) => ({ id: `d${i}`, document_type: t, document_name: t, file_url: `https://x/${t}.pdf`, uploaded_at: "2026-11-01T00:00:00Z" }));

vi.mock("@/api/base44Client", () => ({ base44: { entities: {}, auth: { me: async () => ({}) } } }));
vi.mock("@/lib/AuthContext", () => ({
  useAuth: () => ({
    actualUser: { role: seat.platformRole, tab_access: seat.tabs },
    actualFunctionalRole: seat.functionalRole,
    actualAdditionalRoles: seat.additional,
    // the "view as" values must NOT decide it: a different, permissive one is set here on purpose
    user: { role: "admin" }, functionalRole: "app_manager",
  }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: DOCS, isLoading: false }),
  useMutation: () => ({ mutate() {}, mutateAsync: async () => ({}), isPending: false }),
  useQueryClient: () => ({ invalidateQueries() {} }),
}));
vi.mock("@/lib/supabaseStorageClient", () => ({ uploadFileToSupabase: async () => ({}) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast() {} }) }));
vi.mock("@/components/ui/StorageLink", () => ({ default: () => null }));

import WrapPacketSection from "@/components/billing/WrapPacketSection";
import { WizardWrapPacketSend } from "@/components/activation/ActivationSteps";

const SEND_BILLING = "Submit Wrap Packet to MasterCare";
const SEND_WIZARD = "Send Wrap Packet to MasterCare";
const ALLOWED = ["app_manager", "executive_director", "office_manager", "accounting_manager", "resident_services_coordinator"];
const REFUSED = ["compliance_manager", "placement_agent", "it_department", "home_director", "home_admin", "caregiver"];

const alias = { canonical: "mastercare_long_term" };
const resident = { id: "r1", first_name: "Ann", last_name: "Webb", wrap_packet_submitted: false };
const draft = { lic602_url: "u", rate_justification_url: "u", proof_income_url: "u", mc_scorecard_url: "u", discharge_paperwork_url: "u" };

const billing = (role, extra = {}) => {
  Object.assign(seat, { functionalRole: role, platformRole: "user", additional: [], tabs: [], ...extra });
  return renderToString(<WrapPacketSection resident={resident} primaryAlias={alias} primaryProfile={{}} onResidentUpdated={() => {}} />);
};
const wizard = (role, extra = {}) => {
  Object.assign(seat, { functionalRole: role, platformRole: "user", additional: [], tabs: [], ...extra });
  return renderToString(<WizardWrapPacketSend resident={resident} draft={draft} selectedAlias={alias} />);
};

describe("resident Billing tab: the send control", () => {
  for (const r of ALLOWED) it(`${r} is offered "${SEND_BILLING}"`, () => expect(billing(r)).toContain(SEND_BILLING));
  for (const r of REFUSED) {
    it(`${r} is NOT offered it, and is told why`, () => {
      const html = billing(r);
      expect(html).not.toContain(SEND_BILLING);
      expect(html).toContain("Sending the wrap packet from the CRM is not available for your role");
    });
  }
  it("a compliance_manager keeps every other control on the card (uploads, outside-CRM acknowledgement, no-record)", () => {
    const html = billing("compliance_manager");
    expect(html).toContain("Mark as Submitted (outside CRM)");
    expect(html).toContain("Mark Resolved");
    expect(html).toContain("Wrap Packet"); // the card itself
  });
  it("the decision uses the REAL login, never the 'view as' one", () => {
    expect(billing("compliance_manager")).not.toContain(SEND_BILLING);   // useAuth also reports app_manager as 'view as'
  });
  it("a platform admin with no role row is offered it (they are app_manager)", () => {
    expect(billing(null, { platformRole: "admin" })).toContain(SEND_BILLING);
  });
  it("an additional role or a tab grant does not bring the control back for a refused primary role", () => {
    expect(billing("compliance_manager", { additional: ["executive_director"] })).not.toContain(SEND_BILLING);
    expect(billing("compliance_manager", { tabs: ["Finance", "Residents"] })).not.toContain(SEND_BILLING);
  });
});

describe("activation wizard Step 6: the send control", () => {
  for (const r of ALLOWED) it(`${r} is offered "${SEND_WIZARD}"`, () => expect(wizard(r)).toContain(SEND_WIZARD));
  for (const r of REFUSED) {
    it(`${r} is NOT offered it, and is told why`, () => {
      const html = wizard(r);
      expect(html).not.toContain(SEND_WIZARD);
      expect(html).toContain("Sending the wrap packet from the CRM is not available for your role");
    });
  }
  it("a compliance_manager still sees the card (the rest of the wizard is untouched)", () => {
    expect(wizard("compliance_manager")).toContain("Wrap Packet");
  });
  it("a non-MasterCare resident still shows nothing, for every seat", () => {
    for (const r of [...ALLOWED, ...REFUSED]) {
      Object.assign(seat, { functionalRole: r, platformRole: "user", additional: [], tabs: [] });
      expect(renderToString(<WizardWrapPacketSend resident={resident} draft={draft} selectedAlias={{ canonical: "private_pay" }} />)).toBe("");
    }
  });
});
