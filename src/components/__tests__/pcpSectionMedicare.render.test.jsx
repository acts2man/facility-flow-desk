// medicare_no_pcp on screen: the PCP & Transportation tab display, the Edit
// Primary Care Physician dialog's form (PCPEditForm) and the activation
// wizard's PCP step (PCPStep), in both wizard modes. Node environment
// (renderToString, no jsdom), like weeklyInsuranceCheckRow.render.test.jsx.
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
vi.mock("@/lib/supabaseStorageClient", () => ({ uploadFileToSupabase: async () => ({}) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast() {} }) }));

import PCPSection, { PCPEditForm } from "@/components/residents/PCPSection";
import { PCPStep } from "@/components/activation/ActivationSteps";

// The opening tag of the <input> whose id is `id`, or undefined.
const inputTag = (html, id) => [...html.matchAll(/<input [^>]*>/g)].map((m) => m[0]).find((t) => t.includes(`id="${id}"`));
const inputsWithValue = (html, v) => [...html.matchAll(/<input [^>]*>/g)].map((m) => m[0]).filter((t) => t.includes(`value="${v}"`));
const noop = () => {};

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

const doctor = { current_pcp_name: "Dr. Lee", current_pcp_phone: "916-555-0100", pcp_address: "1 Main St" };

describe("Edit PCP dialog form — Medicare", () => {
  it("offers the Medicare radio, checked when chosen", () => {
    const html = renderToString(<PCPEditForm pcpForm={{ pcp_status: "medicare_no_pcp", ...doctor }} setPcpForm={noop} />);
    const radio = inputTag(html, "pcp_edit_medicare_no_pcp");
    expect(radio).toBeDefined();
    expect(radio).toContain('type="radio"');
    expect(radio).toContain('checked=""');
    expect(html).toContain("Medicare - No PCP required");
  });

  it("shows the optional chosen-doctor inputs holding the form values, and no date or bypass inputs", () => {
    const html = renderToString(<PCPEditForm pcpForm={{ pcp_status: "medicare_no_pcp", ...doctor }} setPcpForm={noop} />);
    expect(html).toContain("Chosen doctor (optional)");
    for (const v of Object.values(doctor)) expect(inputsWithValue(html, v)).toHaveLength(1);
    expect(html).not.toMatch(/type="date"|type="time"|Bypass Reason|<select/);
  });

  it("the Medicare radio is offered while another status is chosen", () => {
    const html = renderToString(<PCPEditForm pcpForm={{ pcp_status: "existing" }} setPcpForm={noop} />);
    expect(inputTag(html, "pcp_edit_medicare_no_pcp")).not.toContain('checked=""');
  });
});

describe("Activation wizard PCP step — Medicare", () => {
  for (const mode of ["new_move_in", "existing_resident_import"]) {
    it(`${mode}: offers the Medicare radio and renders the optional doctor inputs with the draft values`, () => {
      const html = renderToString(<PCPStep draft={{ activation_mode: mode, pcp_choice: "medicare_no_pcp", ...doctor }} onDraftChange={noop} showErrors />);
      const radio = inputTag(html, "pcp_medicare_no_pcp");
      expect(radio).toBeDefined();
      expect(radio).toContain('checked=""');
      expect(html).toContain("Chosen doctor (optional)");
      for (const v of Object.values(doctor)) expect(inputsWithValue(html, v)).toHaveLength(1);
    });

    it(`${mode}: blank Medicare step shows no appointment field and no required error`, () => {
      const html = renderToString(<PCPStep draft={{ activation_mode: mode, pcp_choice: "medicare_no_pcp" }} onDraftChange={noop} showErrors />);
      expect(html).toContain("Chosen doctor (optional)");
      expect(html).not.toMatch(/Appointment|>Required<\/p>|Category is required|Please select a PCP option/);
    });
  }
});

describe("PCPSection — Medicare notes", () => {
  it("shows the note under the Medicare status", () => {
    const html = renderToString(<PCPSection resident={{ ...base, pcp_notes: "Prior PCP Dr. Lee" }} />);
    expect(html).toContain("Notes");
    expect(html).toContain("Prior PCP Dr. Lee");
  });

  it("shows no Notes label when the note is blank", () => {
    const html = renderToString(<PCPSection resident={{ ...base, pcp_notes: "  " }} />);
    expect(html).not.toContain(">Notes<");
  });

  it("dialog form shows a Notes box for Medicare when the column exists, not otherwise", () => {
    const f = { pcp_status: "medicare_no_pcp", pcp_notes: "hello", current_pcp_name: "", current_pcp_phone: "", pcp_address: "" };
    expect(renderToString(<PCPEditForm pcpForm={f} setPcpForm={noop} />)).toContain("hello");
    expect(renderToString(<PCPEditForm pcpForm={f} setPcpForm={noop} hasNotesColumn={false} />)).not.toContain("hello");
  });
});
