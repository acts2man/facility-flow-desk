// PCP & Transportation tab: how a medicare_no_pcp resident renders, with and
// without a chosen doctor. Node environment (renderToString, no jsdom), like
// weeklyInsuranceCheckRow.render.test.jsx.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";

vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

vi.mock("@/api/base44Client", () => ({ base44: { entities: {}, auth: { me: async () => ({}) } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ actualUser: { role: "admin" }, actualFunctionalRole: "app_manager" }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries() {} }) }));
vi.mock("@/components/alerts/PCPBypassReviewedBanner", () => ({ default: () => null }));

import PCPSection from "@/components/residents/PCPSection";

const base = { id: "r1", first_name: "Test", last_name: "Resident", pcp_status: "medicare_no_pcp", cheema_pcp: false };

describe("PCPSection — Medicare", () => {
  it("shows the status and the chosen doctor when one is entered", () => {
    const html = renderToString(<PCPSection resident={{ ...base, current_pcp_name: "Dr. Lee", current_pcp_phone: "916-555-0100", pcp_address: "1 Main St" }} />);
    expect(html).toContain("Medicare - No PCP required");
    expect(html).toContain("Chosen doctor");
    for (const v of ["Dr. Lee", "916-555-0100", "1 Main St"]) expect(html).toContain(v);
  });

  it("shows the status alone when no doctor is entered", () => {
    const html = renderToString(<PCPSection resident={base} />);
    expect(html).toContain("Medicare - No PCP required");
    expect(html).not.toContain("Chosen doctor");
  });

  it("never shows bypass, appointment or MotivCare wording for Medicare", () => {
    const html = renderToString(<PCPSection resident={{ ...base, current_pcp_name: "Dr. Lee" }} />);
    expect(html).not.toMatch(/Bypass|Appointment|MotivCare|Schedule/);
  });
});
