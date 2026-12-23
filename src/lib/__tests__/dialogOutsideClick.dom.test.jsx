// @vitest-environment jsdom
// Owner 2026-12-17: no pop-up closes because of a click outside it (MARs, holds, transportation lost work).
import { describe, it, expect } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function outsideClick() {
  for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    document.body.dispatchEvent(new MouseEvent(t, { bubbles: true }));
  }
}

describe("shared pop-ups ignore outside clicks", () => {
  it("Dialog stays open", async () => {
    const host = document.createElement("div"); document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(
      <Dialog defaultOpen><DialogContent><DialogTitle>T</DialogTitle><DialogDescription>d</DialogDescription><input id="n" /></DialogContent></Dialog>); });
    await act(async () => { outsideClick(); });
    expect(document.getElementById("n")).not.toBeNull();
    await act(async () => { root.unmount(); });
  });
  it("Sheet stays open", async () => {
    const host = document.createElement("div"); document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(
      <Sheet defaultOpen><SheetContent><SheetTitle>T</SheetTitle><SheetDescription>d</SheetDescription><input id="s" /></SheetContent></Sheet>); });
    await act(async () => { outsideClick(); });
    expect(document.getElementById("s")).not.toBeNull();
    await act(async () => { root.unmount(); });
  });
});
