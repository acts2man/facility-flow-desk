// Weekly Insurance Check row (PR 3b): server-rendered markup and the RPC
// arguments the row's answers turn into. Runs under the `node` environment
// (renderToString, no jsdom), like cashNotDepositedReport.render.test.jsx.
// The click-through (ticking boxes one by one, the new browser tab) was run in
// Chromium against the real component; this pins what can be pinned here.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";

// src/lib/utils.js reads window.self / window.top at import time.
vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

const rpc = vi.hoisted(() => ({ calls: [] }));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: (name, args) => { rpc.calls.push({ name, args }); return Promise.resolve({ data: "id", error: null }); },
  },
}));

// CheckRow now reads the signed-in user (for the lapse event's created_by) and
// the API module imports the entity client. Both real modules read browser
// storage and history at import time, which this node test does not have.
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { email: "checker@example.com" } }) }));
vi.mock("@/api/base44Client", () => ({ base44: { entities: {} } }));

import CheckRow from "@/components/insurancecheck/CheckRow";
import { recordCheck } from "@/lib/weeklyInsuranceCheckApi";
import { REQUIRED_BOXES } from "@/lib/weeklyInsuranceCheck";

const RES = "9ed17829-c287-4ec0-9f58-4b3add70c02a";
const row = {
  resident_id: RES, resident_name: "Test Resident", home_name: "#23 Sample Home", week_start: "2026-10-19",
  week_status: "not_checked", date_of_birth: "1950-03-07", medi_cal_cin: "91234567A",
  crm_pcp_status: "existing", crm_pcp_name: "Dr Sample", anthem_start_date: "2026-01-01", anthem_end_date: "9999-12-31",
};

describe("CheckRow markup", () => {
  const html = renderToString(<CheckRow row={row} check={null} names={{}} />);

  it("shows DOB and Medi-Cal number on the row", () => {
    expect(html).toContain("03/07/1950");
    expect(html).toContain("91234567A");
  });

  it("says 'Not on file' when there is no Medi-Cal number", () => {
    const h = renderToString(<CheckRow row={{ ...row, medi_cal_cin: null }} check={null} names={{}} />);
    expect(h).toMatch(/Medi-Cal #:.*Not on file/s);
  });

  it("the Verified active button starts disabled", () => {
    expect(html).toMatch(/<button[^>]*data-testid="wic-save"[^>]*disabled=""|<button[^>]*disabled=""[^>]*data-testid="wic-save"/);
    expect(html).toContain("Verified active as of today");
  });

  it("renders all five required boxes, and no member ID box", () => {
    for (const b of REQUIRED_BOXES) expect(html).toContain(`wic-box-${b.key}`);
    expect(html).not.toMatch(/member id/i);
    expect(html).toContain("01/01/2026 – no end date");
  });

  it("both jump links open the right resident tab in a new browser tab", () => {
    const links = [...html.matchAll(/<a [^>]*>/g)].map((m) => m[0]);
    const ins = links.find((a) => a.includes('data-testid="wic-resident-link"'));
    const pcp = links.find((a) => a.includes('data-testid="wic-pcp-link"'));
    for (const a of [ins, pcp]) {
      expect(a).toContain('target="_blank"');
      expect(a).toContain('rel="noopener noreferrer"');
    }
    expect(ins).toContain(`href="/residents/${RES}?tab=insurance"`);
    expect(pcp).toContain(`href="/residents/${RES}?tab=transportation"`);
  });
});

describe("CheckRow — no PCP follow-up line", () => {
  it("shows it for Medicare and Bypass rows, not for others", () => {
    const med = renderToString(<CheckRow row={{ ...row, crm_pcp_status: "medicare_no_pcp", crm_pcp_name: null }} check={null} names={{}} />);
    expect(med).toContain('data-testid="wic-pcp-no-followup"');
    expect(med).toContain("No PCP follow-up for this resident (Medicare - No PCP required).");
    const byp = renderToString(<CheckRow row={{ ...row, crm_pcp_status: "override", crm_pcp_name: null }} check={null} names={{}} />);
    expect(byp).toContain("No PCP follow-up for this resident (Bypass on file).");
    expect(renderToString(<CheckRow row={row} check={null} names={{}} />)).not.toContain("wic-pcp-no-followup");
  });
});

describe("recordCheck → record_weekly_insurance_check arguments", () => {
  beforeEach(() => { rpc.calls.length = 0; });
  const ALL = Object.fromEntries(REQUIRED_BOXES.map((b) => [b.key, true]));

  it("active sends every box and the PCP answer + note", async () => {
    await recordCheck({ residentId: RES, outcome: "active", screenshotPath: "p", note: "", boxes: ALL, pcpAnswer: "not_verified", pcpNote: " none " });
    expect(rpc.calls[0]).toEqual({
      name: "record_weekly_insurance_check",
      args: {
        p_resident_id: RES, p_outcome: "active", p_screenshot_path: "p", p_note: null,
        p_box_active_coverage: true, p_box_payer_anthem: true, p_box_name_dob_match: true,
        p_box_transaction_line: true, p_box_coverage_dates_match: true,
        p_pcp_answer: "not_verified", p_pcp_note: "none",
      },
    });
  });

  it("'matches' sends no PCP note; an unticked box goes as false", async () => {
    await recordCheck({ residentId: RES, outcome: "active", screenshotPath: "p", boxes: { ...ALL, box_payer_anthem: false }, pcpAnswer: "matches", pcpNote: "x" });
    expect(rpc.calls[0].args.p_pcp_note).toBeNull();
    expect(rpc.calls[0].args.p_box_payer_anthem).toBe(false);
  });

  it("unable_to_verify sends no checklist at all (the database refuses one)", async () => {
    await recordCheck({ residentId: RES, outcome: "unable_to_verify", screenshotPath: "p", note: "down", boxes: ALL, pcpAnswer: "matches" });
    expect(Object.keys(rpc.calls[0].args).sort()).toEqual(["p_note", "p_outcome", "p_resident_id", "p_screenshot_path"]);
  });
});
