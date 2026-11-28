// Renders the REAL BillingContactSelector (server-side, no DOM needed) for each seat and checks whether the
// "Save to Billing Contact Directory" checkbox is on the page. The selector is given exactly what BillingProfileSection
// gives it: canSaveToDirectory = canWriteBillingContacts(<the real login's roles, tabs, departments>).
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// src/lib/utils.js reads window.self at import time (the same stub the other component render tests use).
vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: { BillingContact: { filter: async () => [], list: async () => [] } },
    functions: { invoke: async () => ({ data: {} }) },
  },
}));

import BillingContactSelector from "@/components/billing/BillingContactSelector";
import { canWriteBillingContacts } from "@/lib/billingContactWriteAccess";

const CHECKBOX_LABEL = "Save to Billing Contact Directory";

function render(props) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <BillingContactSelector value={{}} onChange={() => {}} {...props} />
    </QueryClientProvider>,
  );
}

const TEAM_LEAD = {
  functionalRole: "compliance_manager", platformRole: "user", additionalRoles: [],
  tabAccess: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"],
};
const PLACEMENT_AGENT = { functionalRole: "placement_agent", platformRole: "user", additionalRoles: [], tabAccess: [] };
const FINANCE_SEATS = {
  accounting_manager: { functionalRole: "accounting_manager", platformRole: "user", additionalRoles: ["resident_services_coordinator", "placement_agent"], tabAccess: [] },
  app_manager: { functionalRole: "app_manager", platformRole: "admin" },
  executive_director: { functionalRole: "executive_director", platformRole: "admin", additionalRoles: ["operations", "resident_services_coordinator"] },
  office_manager: { functionalRole: "office_manager", platformRole: "user", additionalRoles: ["resident_services_coordinator", "placement_agent", "accounting_manager"] },
};

describe("Save to Billing Contact Directory checkbox, per seat", () => {
  it("a Team Lead never sees it", () => {
    const html = render({ canSaveToDirectory: canWriteBillingContacts(TEAM_LEAD) });
    expect(html).not.toContain(CHECKBOX_LABEL);
    expect(html).not.toContain("save_to_dir");
    expect(html).toContain("This contact will only be linked to this billing profile");
  });

  it("a placement agent never sees it", () => {
    const html = render({ canSaveToDirectory: canWriteBillingContacts(PLACEMENT_AGENT) });
    expect(html).not.toContain(CHECKBOX_LABEL);
    expect(html).not.toContain("save_to_dir");
  });

  it("each finance seat still sees it", () => {
    for (const [name, seat] of Object.entries(FINANCE_SEATS)) {
      const html = render({ canSaveToDirectory: canWriteBillingContacts(seat) });
      expect(html, name).toContain(CHECKBOX_LABEL);
      expect(html, name).toContain('id="save_to_dir"');
    }
  });

  it("a caller that forgets the prop fails closed (checkbox hidden)", () => {
    const html = render({});
    expect(html).not.toContain(CHECKBOX_LABEL);
  });
});
