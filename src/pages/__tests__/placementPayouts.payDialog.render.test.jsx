// The Pay dialog and the vendor chooser on Placement Payouts. The Radix dialog
// renders in a portal that static rendering skips, so the dialog primitive is
// mocked to render inline; the React Query cache is seeded under the dialog's own
// key. Typing and clicking can't be simulated with renderToString, so what is
// covered here is what the dialog OFFERS and what is disabled before anything is
// previewed; the SQL behind it is proved by 02_phase_b_rollback_test.sql.
import { describe, it, expect, beforeAll, vi } from "vitest";
import React from "react";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }) => (open ? React.createElement("div", { "data-dialog": true }, children) : null),
  DialogContent: ({ children }) => React.createElement("div", null, children),
  DialogHeader: ({ children }) => React.createElement("div", null, children),
  DialogTitle: ({ children }) => React.createElement("h2", null, children),
  DialogFooter: ({ children }) => React.createElement("div", null, children),
}));

let renderToString, QueryClient, QueryClientProvider, PayDialog, VendorDialog;
beforeAll(async () => {
  const win = {
    location: { href: "http://localhost/placement-payouts", search: "", pathname: "/placement-payouts" },
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  win.self = win; win.top = win;
  globalThis.window = win;
  ({ renderToString } = await import("react-dom/server"));
  ({ QueryClient, QueryClientProvider } = await import("@tanstack/react-query"));
  ({ PayDialog, VendorDialog } = await import("@/components/placement/PlacementPayDialogs"));
});

const OPTIONS = {
  pay_llc: "LLC-0014",
  llcs: [{ llc_id: "LLC-0009", name: "Loving Legacy Senior Care LLC" }, { llc_id: "LLC-0014", name: "Sacramento Senior Placement LLC" }],
  banks: [
    { id: "b-2327", llc_id: "LLC-0014", account_name: "Sacramento Senior Placement LLC ", bank_name: "Chase", last_four: "2327" },
    { id: "b-9009", llc_id: "LLC-0009", account_name: "Operating", bank_name: "Wells Fargo", last_four: "9009" },
  ],
};
const draw = (element, seed) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  client.setQueryData(["placement-pay-options"], OPTIONS);
  for (const [k, v] of seed || []) client.setQueryData(k, v);
  return renderToString(React.createElement(QueryClientProvider, { client }, element)).replace(/<!-- -->/g, "");
};
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const tag = (html, tagName, id) => (html.match(new RegExp(`<${tagName}[^>]*data-testid="${id}"[^>]*>`)) || [""])[0];
const btn = (html, id) => (html.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`)) || [""])[0];

describe("Pay dialog", () => {
  const jose = { kind: "line", id: "l1", payee: "Jose Aranda", amount: 250, mechanism: "contractor" };
  const mike = { kind: "line", id: "l2", payee: "Mike Her", amount: 250, mechanism: "owner_draw" };
  const company = { kind: "company_item", id: "i1", payee: "Pearls Placements for Seniors", amount: 475, mechanism: "contractor" };

  it("Jose: the amount is shown but not editable; paying company fixed to LLC-0014; ACH is the only method", () => {
    const html = draw(React.createElement(PayDialog, { target: jose, onClose() {}, onPaid() {} }));
    const t = text(html);
    expect(t).toContain("Pay Jose Aranda");
    expect(t).toContain("$250.00 — the amount is set by the placement and can't be changed here.");
    expect(t).toContain("1099 contractor payment");
    expect(html).not.toMatch(/type="number"/);
    expect(tag(html, "select", "pay-llc")).toMatch(/\sdisabled=""/);
    const method = html.slice(html.indexOf('data-testid="pay-method"'));
    const options = [...method.slice(0, method.indexOf("</select>")).matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
    expect(options).toEqual(["ach"]);
  });
  it("Mike: an owner draw (not a 1099 payment) with ACH / Check / Zelle", () => {
    const html = draw(React.createElement(PayDialog, { target: mike, onClose() {}, onPaid() {} }));
    expect(text(html)).toContain("Owner draw (not a 1099 payment)");
    const method = html.slice(html.indexOf('data-testid="pay-method"'));
    const options = [...method.slice(0, method.indexOf("</select>")).matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
    expect(options).toEqual(["ach", "check", "zelle"]);
  });
  it("a company: the paying company can be chosen (not fixed)", () => {
    const html = draw(React.createElement(PayDialog, { target: company, onClose() {}, onPaid() {} }));
    expect(tag(html, "select", "pay-llc")).not.toMatch(/\sdisabled=""/);
    expect(text(html)).toContain("Loving Legacy Senior Care LLC (LLC-0009)");
  });
  it("a company: the HOME's company is pre-selected, the home is shown, and every company stays selectable", () => {
    const home = { facility_id: "f1", label: "#30 Main Home", name: "Main Home", llc_id: "LLC-0009", llc_name: "Loving Legacy Senior Care LLC" };
    const html = draw(React.createElement(PayDialog, { target: { ...company, home }, onClose() {}, onPaid() {} }));
    const sel = html.slice(html.indexOf('data-testid="pay-llc"'));
    const llcSelect = sel.slice(0, sel.indexOf("</select>"));
    expect(llcSelect).toMatch(/<option value="LLC-0009"[^>]*selected=""/);
    expect(llcSelect).not.toMatch(/<option value="LLC-0014"[^>]*selected=""/);
    expect(llcSelect).toContain('value="LLC-0014"'); // still selectable
    expect(tag(html, "select", "pay-llc")).not.toMatch(/\sdisabled=""/);
    expect(text(html)).toContain("Resident's home: #30 Main Home · Loving Legacy Senior Care LLC (LLC-0009)");
    expect(text(html)).toContain("pre-selected as the payer");
    expect(html).not.toContain('data-testid="pay-payer-warning"'); // payer = the home's company: no warning
  });
  it("a company with no home found: nothing is pre-selected, the user must choose, and the dialog says the cost is not booked to a home", () => {
    const html = draw(React.createElement(PayDialog, { target: { ...company, home: null }, onClose() {}, onPaid() {} }));
    expect(html).toContain("Choose the paying company…");
    expect(text(html)).toContain("No home found for this resident");
    expect(text(html)).toContain("choose the paying company yourself");
  });
  it("Mike and Jose lines show no home box and stay on LLC-0014", () => {
    const html = draw(React.createElement(PayDialog, { target: { ...mike, home: { llc_id: "LLC-0009", label: "x" } }, onClose() {}, onPaid() {} }));
    expect(html).not.toContain('data-testid="pay-home"');
    const sel = html.slice(html.indexOf('data-testid="pay-llc"'));
    expect(sel.slice(0, sel.indexOf("</select>"))).toMatch(/<option value="LLC-0014"[^>]*selected=""/);
  });
  it("nothing can be confirmed before a preview: Confirm is disabled, Preview needs a bank account", () => {
    const html = draw(React.createElement(PayDialog, { target: jose, onClose() {}, onPaid() {} }));
    expect(btn(html, "pay-confirm-btn")).toMatch(/\sdisabled=""/);
    expect(html).not.toContain('data-testid="pay-preview"');
    expect(html).toContain("Confirm and record payment");
    expect(html).toContain("Preview payment");
  });
  it("closed: renders nothing", () => {
    expect(draw(React.createElement(PayDialog, { target: null, onClose() {}, onPaid() {} }))).not.toContain("pay-dialog");
  });
});

describe("Vendor dialog", () => {
  it("offers search and a name-only create, and says no tax data is entered here", () => {
    const html = draw(React.createElement(VendorDialog, { state: { company: "Care First" }, currentName: null, onClose() {}, onDone() {}, onError() {} }));
    const t = text(html);
    expect(t).toContain("Vendor for Care First");
    expect(t).toContain("Create vendor from this name");
    expect(t).toContain("No tax ID, W-9 or address is entered here.");
    // the only inputs are the search box and the vendor name: nothing for a tax ID, W-9 or address
    expect([...html.matchAll(/<input[^>]*>/g)].length).toBe(2);
    expect(html).not.toMatch(/type="(password|file)"/);
  });
});

describe("Pay dialog: saved per-LLC payment info for an outside company", () => {
  const target = { kind: "company_item", id: "i9", company: "All About Seniors", payee: "All About Seniors", amount: 300, mechanism: "contractor",
    home: { facility_id: "f1", label: "#9 Home", llc_id: "LLC-0009", llc_name: "Loving Legacy Senior Care LLC" } };
  const saved = [
    { id: "m1", llc_id: "LLC-0014", llc_name: "Sacramento Senior Placement LLC", method: "check", details: null, note: null },
    { id: "m2", llc_id: "LLC-0009", llc_name: "Loving Legacy Senior Care LLC", method: "zelle", details: "916-555-0100", note: "text after" },
  ];
  it("lists every saved LLC, the paying company first, with no edit controls", () => {
    const html = draw(React.createElement(PayDialog, { target, onClose() {}, onPaid() {} }),
      [[["placement-company-pay-methods", "all about seniors"], saved]]);
    const t = text(html);
    expect(t).toContain("How to pay All About Seniors, by paying company");
    const box = text(html.slice(html.indexOf('data-testid="company-pay-methods"')));
    expect(box).toContain("Loving Legacy Senior Care LLC (LLC-0009) · paying now");
    expect(box.indexOf("Zelle : 916-555-0100")).toBeGreaterThan(-1);
    expect(box.indexOf("Zelle : 916-555-0100")).toBeLessThan(box.indexOf("Sacramento Senior Placement LLC (LLC-0014)"));
    expect(box).not.toMatch(/\bRemove\b|\bEdit\b|Add a payment method/);
  });
  it("a Mike / Jose line shows no company payment info", () => {
    const html = draw(React.createElement(PayDialog, { target: { kind: "line", id: "l1", payee: "Jose Aranda", amount: 250, mechanism: "contractor" }, onClose() {}, onPaid() {} }));
    expect(html).not.toContain('data-testid="company-pay-methods"');
  });
});

