// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { Toaster } from "@/components/ui/toaster";
import { ToastAction } from "@/components/ui/toast";
import { toast } from "@/components/ui/use-toast";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const has = (t) => document.body.textContent.includes(t);
const click = (el) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const mount = async () => {
  const c = document.createElement("div");
  document.body.appendChild(c);
  await act(async () => { createRoot(c).render(<Toaster />); });
};

describe("Toaster", () => {
  it("the X removes the toast at once", async () => {
    await mount();
    await act(async () => { toast({ title: "Payment posted" }); });
    expect(has("Payment posted")).toBe(true);
    await click(document.body.querySelector('[aria-label="Close"]'));
    expect(has("Payment posted")).toBe(false);
  });

  it("clicking Open or the body runs the action and clears the toast", async () => {
    await mount();
    const open = vi.fn();
    await act(async () => { toast({ title: "New email", action: <ToastAction onClick={open}>Open</ToastAction> }); });
    const openBtn = [...document.body.querySelectorAll("div")].find((d) => d.textContent === "Open");
    await click(openBtn);
    expect(open).toHaveBeenCalledTimes(1);
    expect(has("New email")).toBe(false);

    await act(async () => { toast({ title: "Another email", action: <ToastAction onClick={open}>Open</ToastAction> }); });
    const body = [...document.body.querySelectorAll("div")].find((d) => d.textContent === "Another email");
    await click(body);
    expect(open).toHaveBeenCalledTimes(2);
    expect(has("Another email")).toBe(false);
  });
});
