// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import fs from "node:fs";

const calls = { save: [], attach: [], onsite: [], scanAttach: [], penalty: [] };
vi.mock("@/lib/facilityVisitsApi", () => ({
  listVisitsForHome: vi.fn(async () => []),
  listResponsibleCandidates: vi.fn(async () => []),
  saveVisit: vi.fn(async (args) => { calls.save.push(args); return { ok: true, visit_id: "v-new", citations_saved: 0, civil_penalty_id: args.visit?.civil_penalty?.imposed ? "p-new" : null }; }),
  attachVisitFiles: vi.fn(async (args) => { calls.attach.push(args); return { added: args.files.length, failed: [] }; }),
  listOnsiteCandidates: vi.fn(async () => []),
  listVisitOnsite: vi.fn(async () => []),
  scanVisitReport: vi.fn(async ({ file }) => ({
    ok: true, path: "f1/licensing_visit/r-report.pdf", file,
    read: { isReport: true, visitDate: "2026-12-10", agency: "licensing", inspector: "Pat", cited: true, confidence: "high",
      citations: [{ type: "type_b", section: "87202", title: "Fire", whatItSaid: "No clearance", plan: "Get it", dueDate: "2026-12-20" }] },
  })),
  attachUploadedVisitFiles: vi.fn(async (args) => { calls.scanAttach.push(args); return { added: args.uploads.length, failed: [] }; }),
  listPenaltiesForHome: vi.fn(async () => []),
  attachPenaltyFiles: vi.fn(async (args) => { calls.penalty.push(args); return { added: args.files.length, failed: [] }; }),
  setVisitOnsite: vi.fn(async (visitId, ids) => { calls.onsite.push({ visitId, ids }); return ids.length; }),
}));

const toasts = [];
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: (t) => toasts.push(t.title) }) }));
const { VisitDialog } = await import("@/components/carehome/FacilityVisitsTab");

async function mount(ui) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>); });
  return root;
}

function setValue(el, value) {
  const proto = el.tagName === "SELECT" ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
  el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
}


// Licensing visits must answer the civil penalty question before Save (owner request 2026-12-29).
async function answerPenaltyNo() {
  const sel = [...document.querySelectorAll("select")].find(s => [...s.options].some(o => o.text === "Yes") && [...s.options].some(o => o.text === "No"));
  if (sel) await act(async () => { setValue(sel, "no"); });
}

describe("licensing / ombudsman visit form", () => {
  it("choosing Cited opens a citation box, and picked files upload after Save", async () => {
    const saved = vi.fn();
    await mount(<VisitDialog open onClose={() => {}} facilityId="f1" visit={null} candidates={[]} canRemove canDocs={false} onSaved={saved} />);
    expect(document.body.textContent).not.toContain("Cited for");
    const citedSelect = [...document.querySelectorAll("select")].find(s => [...s.options].some(o => o.value === "yes" && o.text === "Cited"));
    await act(async () => { setValue(citedSelect, "yes"); });
    expect(document.body.textContent).toContain("Cited for");
    expect(document.body.textContent).toContain("Photos and documents");
    expect(document.body.textContent).toContain("Take photo");

    const fileInput = [...document.querySelectorAll('input[type="file"]')].find(i => i.multiple);
    const file = new File(["x"], "report.pdf", { type: "application/pdf" });
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    await act(async () => { fileInput.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(document.body.textContent).toContain("report.pdf");

    // Not cited: saves with no citation and attaches the file to the new visit.
    await act(async () => { setValue(citedSelect, "no"); });
    const date = document.querySelector('input[type="date"]');
    await act(async () => { setValue(date, "2026-12-29"); });
    await answerPenaltyNo();
    const save = [...document.querySelectorAll("button")].find(b => b.textContent === "Save");
    await act(async () => { save.click(); await new Promise(r => setTimeout(r, 10)); });
    expect(calls.save).toHaveLength(1);
    expect(calls.attach).toHaveLength(1);
    expect(calls.attach[0].visitId).toBe("v-new");
    expect(calls.attach[0].files[0].name).toBe("report.pdf");
    expect(saved).toHaveBeenCalled();
  });

  it("Responsible lists only the overseer and the administrators, Type A is due the same day, and on-site picks save", async () => {
    document.body.innerHTML = "";
    calls.save.length = 0; calls.onsite.length = 0;
    const candidates = [
      { user_id: "u-ov", staff_id: null, display_name: "Ov One", role: "overseer" },
      { user_id: null, staff_id: "s-ad", display_name: "Ann Admin", role: "administrator" },
    ];
    const onsite = [
      { staff_id: "s-lic", display_name: "Lee Licensee", shown_as: "licensee" },
      { staff_id: "s-cg", display_name: "Cara Giver", shown_as: "caregiver" },
    ];
    await mount(<VisitDialog open onClose={() => {}} facilityId="f1" visit={null} candidates={candidates} onsiteCandidates={onsite}
      canRemove canDocs={false} onSaved={() => {}} />);
    const selects = () => [...document.querySelectorAll("select")];
    const cited = selects().find(s => [...s.options].some(o => o.value === "yes"));
    await act(async () => { setValue(cited, "yes"); });
    const resp = selects().find(s => [...s.options].some(o => o.value === "u:u-ov"));
    expect([...resp.options].map(o => o.text)).toEqual(["Nobody chosen", "Ov One (Overseer)", "Ann Admin (Administrator, no CRM login)"]);
    expect([...resp.options].some(o => o.value === "__typed__")).toBe(false);

    const reason = selects().find(s => [...s.options].some(o => o.text === "Choose a reason..."));
    await act(async () => { setValue(reason, reason.options[1].value); });
    const viol = () => [...document.querySelectorAll("input")].find(i => i.placeholder === "For example: TB test missing");
    await act(async () => { setValue(viol(), "Fire clearance not posted"); });
    const type = selects().find(s => [...s.options].some(o => o.value === "type_a"));
    await act(async () => { setValue(type, "type_a"); });
    await act(async () => { setValue(resp, "s:s-ad"); });
    const dates = [...document.querySelectorAll('input[type="date"]')];
    await act(async () => { setValue(dates[0], "2026-12-29"); setValue(dates[1], "2027-01-04"); });
    expect(document.body.textContent).toContain("the home's overseer");
    expect(document.body.textContent).toContain("due 01/04/2027 (Type A: the same day)");

    await act(async () => { setValue(type, "type_b"); });
    expect(document.body.textContent).toContain("due 01/03/2027 (the day before)");

    expect(document.body.textContent).toContain("Who was on site during the visit");
    const box = [...document.querySelectorAll('input[type="checkbox"]')][0];
    await act(async () => { box.click(); });
    await answerPenaltyNo();
    const save = [...document.querySelectorAll("button")].find(b => b.textContent === "Save");
    await act(async () => { save.click(); await new Promise(r => setTimeout(r, 10)); });
    expect(calls.save).toHaveLength(1);
    const c = calls.save[0].citations[0];
    expect(c.deficiency_type).toBe("type_b");
    expect(c.violation).toBe("Fire clearance not posted");
    expect(c.responsible_staff_id).toBe("s-ad");
    expect(c.responsible_user_id).toBe("");
    expect(calls.onsite).toEqual([{ visitId: "v-new", ids: ["s-lic"] }]);
  });

  it("a scanned report fills the form, and the report is attached after Save", async () => {
    document.body.innerHTML = "";
    calls.save.length = 0;
    await mount(<VisitDialog open onClose={() => {}} facilityId="f1" visit={null}
      candidates={[{ user_id: "u-ov", staff_id: null, display_name: "Ov One", role: "overseer" }]}
      canRemove canDocs={false} onSaved={() => {}} />);
    expect(document.body.textContent).toContain("Fill from a scanned report");
    const input = [...document.querySelectorAll('input[type="file"]')].find(i => i.accept === "image/*,application/pdf");
    const file = new File(["%PDF"], "report.pdf", { type: "application/pdf" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await new Promise(r => setTimeout(r, 10)); });
    expect(document.querySelector('input[type="date"]').value).toBe("2026-12-10");
    expect(document.body.textContent).toContain("Will be attached: report.pdf");
    const resp = [...document.querySelectorAll("select")].find(s => [...s.options].some(o => o.value === "u:u-ov"));
    await act(async () => { setValue(resp, "u:u-ov"); });
    const viol = [...document.querySelectorAll("input")].find(i => i.placeholder === "For example: TB test missing");
    expect(viol.value).toBe(""); // the scan never guesses the exact violation
    await act(async () => { setValue(viol, "No fire clearance on file"); });
    await answerPenaltyNo();
    const save = [...document.querySelectorAll("button")].find(b => b.textContent === "Save");
    await act(async () => { save.click(); await new Promise(r => setTimeout(r, 10)); });
    expect(calls.save).toHaveLength(1);
    expect(calls.save[0].visit).toMatchObject({ visit_date: "2026-12-10", cited: true, lpa_name: "Pat" });
    expect(calls.save[0].citations[0]).toMatchObject({ regulation_title: "Fire clearance", violation: "No fire clearance on file", deficiency_type: "type_b", poc_due_date: "2026-12-20", responsible_user_id: "u-ov" });
    expect(calls.scanAttach).toEqual([{ visitId: "v-new", uploads: [{ path: "f1/licensing_visit/r-report.pdf", name: "report.pdf", type: "application/pdf", size: 4 }] }]);
  });

  it("a citation without Type A or B is refused before saving", async () => {
    const { citationPayload, citationTaskDue } = await import("@/lib/facilityVisits");
    expect(citationPayload({ choice: "__other__", other: "x", deficiency_type: "" }).error).toMatch(/Type A, Type B or Technical violation/);
    expect(citationTaskDue("type_a", "2027-01-04")).toBe("2027-01-04");
    expect(citationTaskDue("type_b", "2027-01-04")).toBe("2027-01-03");
  });

  it("civil penalty Yes needs an amount, a due date and the notice photo, then saves and attaches it", async () => {
    document.body.innerHTML = "";
    calls.save.length = 0; calls.penalty.length = 0;
    await mount(<VisitDialog open onClose={() => {}} facilityId="f1" visit={null} candidates={[]} canRemove canDocs={false} onSaved={() => {}} />);
    expect(document.body.textContent).toContain("Was a civil penalty imposed?");
    const date = document.querySelector('input[type="date"]');
    await act(async () => { setValue(date, "2026-12-29"); });
    const citedSel = [...document.querySelectorAll("select")].find(s => [...s.options].some(o => o.text === "Cited"));
    await act(async () => { setValue(citedSel, "no"); });
    const save = () => [...document.querySelectorAll("button")].find(b => b.textContent === "Save");
    await act(async () => { save().click(); await new Promise(r => setTimeout(r, 10)); });
    expect(calls.save).toHaveLength(0); // the question was not answered
    expect(toasts).toContain("Say whether a civil penalty was imposed.");
    const pen = [...document.querySelectorAll("select")].find(s => [...s.options].some(o => o.text === "Yes"));
    await act(async () => { setValue(pen, "yes"); });
    const amount = [...document.querySelectorAll("input")].find(i => i.inputMode === "decimal");
    await act(async () => { setValue(amount, "500"); });
    const dates = [...document.querySelectorAll('input[type="date"]')];
    await act(async () => { setValue(dates[dates.length - 1], "2027-01-30"); });
    await act(async () => { save().click(); await new Promise(r => setTimeout(r, 10)); });
    expect(calls.save).toHaveLength(0); // no notice photo yet
    expect(toasts).toContain("Take a photo of the civil penalty notice (or add the file).");
    const notice = [...document.querySelectorAll("label")].find(l => l.textContent.includes("Photo of notice")).querySelector('input[type="file"]');
    expect(notice.multiple).toBe(true);
    const f1 = new File(["a"], "notice1.jpg", { type: "image/jpeg" });
    const f2 = new File(["b"], "notice2.jpg", { type: "image/jpeg" });
    Object.defineProperty(notice, "files", { value: [f1, f2], configurable: true });
    await act(async () => { notice.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => { save().click(); await new Promise(r => setTimeout(r, 10)); });
    expect(calls.save).toHaveLength(1);
    expect(calls.save[0].visit.civil_penalty).toEqual({ imposed: true, amount: "500", due_date: "2027-01-30", notes: "" });
    expect(calls.penalty).toHaveLength(1);
    expect(calls.penalty[0]).toMatchObject({ penaltyId: "p-new", kind: "notice" });
    expect(calls.penalty[0].files.map(f => f.name)).toEqual(["notice1.jpg", "notice2.jpg"]);
  });

  it("the attach call goes through the database function, never a direct table write", () => {
    const api = fs.readFileSync("src/lib/facilityVisitsApi.js", "utf8");
    const part = api.slice(api.indexOf("export async function attachVisitFiles"));
    expect(part).toContain('rpc("facility_visit_attach_document"');
    expect(part).not.toContain('from("facility_document")');
  });
});
