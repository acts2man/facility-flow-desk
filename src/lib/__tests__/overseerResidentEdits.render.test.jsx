// Overseer resident Documents / Compliance / Contacts / PCP & Transportation tabs, server-rendered with a stubbed
// data layer (node environment, renderToString, like pcpSectionMedicare.render.test.jsx).
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";

vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

const DATA = vi.hoisted(() => ({ byKey: {} }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }) => ({ data: DATA.byKey[queryKey[0]], isLoading: false }),
  useMutation: () => ({ mutate() {}, isPending: false }),
  useQueryClient: () => ({ invalidateQueries() {} }),
}));
vi.mock("@/api/base44Client", () => ({ base44: { entities: {}, auth: { me: async () => ({}) } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ actualUser: { role: "user" }, actualFunctionalRole: "home_overseer", user: { role: "user" }, functionalRole: "home_overseer" }) }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { from: () => ({}) } }));
vi.mock("@/lib/supabaseStorageClient", () => ({ uploadFileToSupabase: async () => ({}) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast() {} }) }));
vi.mock("@/components/ui/StorageLink", () => ({ default: ({ children, value }) => <a href={value}>{children}</a> }));
vi.mock("@/components/alerts/PCPBypassReviewedBanner", () => ({ default: () => null }));

import OverseerDocumentsTab from "@/components/overseer/resident/OverseerDocumentsTab";
import OverseerComplianceTab from "@/components/overseer/resident/OverseerComplianceTab";
import OverseerContactsTab from "@/components/overseer/resident/OverseerContactsTab";
import OverseerTransportTab, { OverseerPcpView, OverseerAppointmentsView } from "@/components/overseer/resident/OverseerTransportTab";

const resident = { id: "res-1", first_name: "Test", last_name: "Resident" };
const fut = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }; // eslint-disable-line no-restricted-syntax

describe("OverseerDocumentsTab", () => {
  it("lists visible documents and never a locked or hidden one, and offers no Upload (B2: read-only)", () => {
    DATA.byKey = {
      "resident-docs": [
        { id: 1, document_type: "lic_602", document_name: "Physician report visible.pdf", file_url: "https://x/a.pdf" },
        { id: 2, document_type: "ach_cc_form", document_name: "SECRET-ACH.pdf", file_url: "" },
        { id: 3, document_type: "rate_justification", document_name: "RATELETTER.pdf", file_url: "https://x/b.pdf" },
        { id: 4, document_type: "poi_charity_letter", document_name: "POILETTER.pdf", file_url: "https://x/c.pdf" },
        { id: 5, document_type: "payee_application", document_name: "SSAAPP.pdf", file_url: "https://x/d.pdf" },
        { id: 6, document_type: "social_security_card", document_name: "SSNCARD.pdf", file_url: "https://x/e.pdf" },
        { id: 7, document_type: "cheema_packet", document_name: "CHEEMA.pdf", file_url: "https://x/f.pdf" },
        { id: 8, document_type: "tb_test", document_name: "TB visible.pdf", file_url: "https://x/g.pdf" },
      ],
      "resident-documents": [{ id: 9, file_name: "Migrated visible.pdf", section_name: "Medical", file_url: "https://x/h.pdf" },
        { id: 10, file_name: "Rate Justification old.pdf", section_name: "Billing", file_url: "https://x/i.pdf" }],
      "resident-document-has-month-year": false,
    };
    const html = renderToString(<OverseerDocumentsTab resident={resident} />);
    expect(html).toContain("Physician report visible.pdf");
    expect(html).toContain("TB visible.pdf");
    expect(html).toContain("Migrated visible.pdf");
    expect(html).toMatch(/Documents \((<!-- -->)?3/);
    for (const bad of ["SECRET-ACH", "RATELETTER", "POILETTER", "SSAAPP", "SSNCARD", "CHEEMA", "Rate Justification", "POI / Charity", "ACH / Credit", "Locked", "Social Security"]) {
      expect(html, bad).not.toContain(bad);
    }
    expect(html).not.toMatch(/<\/svg>Upload/);
    expect(html).not.toMatch(/\$\d/);
  });
  it("shows an empty state when everything is hidden", () => {
    DATA.byKey = { "resident-docs": [{ id: 1, document_type: "ach_cc_form", document_name: "x" }], "resident-documents": [] };
    expect(renderToString(<OverseerDocumentsTab resident={resident} />)).toContain("No documents on file.");
  });
});

describe("OverseerComplianceTab", () => {
  it("shows LIC 602, 603 and 625 with Renew + Upload and Update Date, and nothing else from the compliance screen", () => {
    const rec = { id: "r", expiration_date: fut(100), status: "active" };
    DATA.byKey = { lic602: [rec], lic603: [rec], lic625: [rec] };
    const html = renderToString(<OverseerComplianceTab resident={resident} />);
    for (const n of ["602", "603", "625"]) expect(html).toContain(`LIC ${n} Status`);
    expect((html.match(/<\/svg>Renew \+ Upload/g) || []).length).toBe(3);
    expect((html.match(/<\/svg>Update Date/g) || []).length).toBe(3);
    for (const bad of ["Wrap Packet", "Admission Packet", "Intake", "Documents", "LIC 601", "Billing", "Verify"]) expect(html, bad).not.toContain(bad);
  });
  it("with no record offers only Add (no Renew) for each of the three", () => {
    DATA.byKey = { lic602: [], lic603: [], lic625: [] };
    const html = renderToString(<OverseerComplianceTab resident={resident} />);
    expect((html.match(/<\/svg>Add/g) || []).length).toBe(3);
    expect(html).not.toContain("Renew + Upload");
  });
  it("shows an expired record as Expired", () => {
    const rec = { id: "r", expiration_date: "2020-01-01", status: "expired" };
    DATA.byKey = { lic602: [rec], lic603: [], lic625: [] };
    expect(renderToString(<OverseerComplianceTab resident={resident} />)).toContain("Expired");
  });
});

describe("OverseerContactsTab", () => {
  it("lists contacts with edit and add controls", () => {
    DATA.byKey = { "resident-contacts": [{ id: "c1", name: "Pat Example", relationship: "Daughter", phone: "916-555-0100", email: "pat@example.com", type: "family" }], "resident-contact-has-notes": false };
    const html = renderToString(<OverseerContactsTab resident={resident} />);
    expect(html).toContain("Pat Example");
    expect(html).toContain("916-555-0100");
    expect(html).toContain("Add");
    expect(html).not.toMatch(/billing|\$\d/i);
  });
});

describe("OverseerTransportTab", () => {
  const appts = [
    { id: "a1", appointment_date: "2026-12-20", appointment_time: "10:00", destination: "Clinic A", status: "scheduled", transport_mode: "ambulatory", ambulatory_status: "ambulatory" },
    { id: "a2", appointment_date: "2026-12-22", destination: "Clinic B", status: "scheduled", driver_id: "d1", ride_total: 123.45, who_pays: "home", payout_status: "owed", driver_other_rate: 55 },
  ];
  it("shows PCP, ZIP and appointments, with no dollar, payer, driver-rate or payout control", () => {
    DATA.byKey = { "transportation-appointments": appts, "transportation-profile": [{ id: "p", motivcare_zip_on_record: "95814" }] };
    const html = renderToString(<OverseerTransportTab resident={{ ...resident, pcp_status: "existing", current_pcp_name: "Dr Example" }} />);
    expect(html).toContain("Dr Example");
    expect(html).toContain("95814");
    expect(html).toContain("Clinic A");
    expect(html).toContain("Clinic B");
    expect(html).toContain("Add Appointment");
    expect(html).toContain("Ride with our driver");
    for (const bad of ["123.45", "$", "Driver rates", "Set payer", "Payer", "Paid by", "payout", "Owed"]) expect(html, bad).not.toContain(bad);
  });
  it("PCP view: Edit shown only when an edit handler is given; Medicare and bypass render", () => {
    expect(renderToString(<OverseerPcpView resident={{ pcp_status: "medicare_no_pcp" }} />)).not.toContain("Edit");
    expect(renderToString(<OverseerPcpView resident={{ pcp_status: "medicare_no_pcp" }} onEdit={() => {}} />)).toContain("Edit");
    expect(renderToString(<OverseerPcpView resident={{ pcp_status: "override", pcp_override_reason_category: "hospice" }} />)).toContain("Hospice");
    expect(renderToString(<OverseerPcpView resident={{}} />)).toContain("No PCP information");
  });
  it("only plain MotiveCare appointments get an edit button", () => {
    const html = renderToString(<OverseerAppointmentsView appointments={appts} onEdit={() => {}} />);
    expect((html.match(/Edit appointment/g) || []).length).toBe(1);
  });
});
