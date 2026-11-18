// The note dialog on Placement Payouts. The Radix dialog renders in a portal that
// static rendering skips, so the dialog primitive is mocked to render inline; the
// markup below is what NoteDialog itself produces. Typing cannot be simulated with
// renderToString, so the "enabled once a note is typed" half is covered by the
// pure helper (noteBlocksSubmit) in placementPayouts.test.js.
import { describe, it, expect, beforeAll, vi } from "vitest";
import React from "react";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
vi.mock("@/components/PayrollAccessGuard", () => ({ default: ({ children }) => children }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }) => (open ? React.createElement("div", { "data-dialog": true }, children) : null),
  DialogContent: ({ children }) => React.createElement("div", null, children),
  DialogHeader: ({ children }) => React.createElement("div", null, children),
  DialogTitle: ({ children }) => React.createElement("h2", null, children),
  DialogFooter: ({ children }) => React.createElement("div", null, children),
}));

let renderToString, NoteDialog;
beforeAll(async () => {
  const win = {
    location: { href: "http://localhost/placement-payouts", search: "", pathname: "/placement-payouts" },
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  win.self = win; win.top = win;
  globalThis.window = win;
  ({ renderToString } = await import("react-dom/server"));
  ({ NoteDialog } = await import("@/pages/PlacementPayouts"));
});

const draw = (kind) =>
  renderToString(React.createElement(NoteDialog, { state: { kind, row: { id: "x", resident_name: "Fee Person" } }, onClose() {}, onSubmit() {} }))
    .replace(/<!-- -->/g, "");
const submitButton = (html) => (html.match(/<button[^>]*data-testid="note-submit"[^>]*>/) || [""])[0];
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("note dialog", () => {
  it("Re-price: the note is required and the button starts disabled", () => {
    const html = draw("reprice");
    expect(text(html)).toContain("Note — required (why is it being re-priced?)");
    expect(submitButton(html)).toMatch(/\sdisabled=""/);
    expect(text(html)).toContain("Re-price");
    expect(text(html)).toContain("The old and new amounts are logged with your note.");
  });

  it.each(["confirm", "restore", "feepaid", "unpay"])("%s: the note stays optional and the button is enabled", (kind) => {
    const html = draw(kind);
    expect(text(html)).toContain("Note (optional)");
    expect(submitButton(html)).not.toMatch(/\sdisabled=""/);
  });
});
