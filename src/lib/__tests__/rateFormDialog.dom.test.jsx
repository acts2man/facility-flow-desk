// @vitest-environment jsdom
// The lead admission packet card: picking the rate form opens the rate form dialog first, and its answers go to
// the edge function as rate_form; "Generate it blank instead" sends no rate_form.
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const calls = vi.hoisted(() => ({ invoke: [] }));

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/hooks/useActor", () => ({ useActor: () => ({ user: { full_name: "Tester" } }) }));
vi.mock("@/hooks/useLeadDocuments", () => ({ useLeadDocuments: () => ({ documents: [] }) }));
vi.mock("@/components/ui/StorageLink", () => ({ default: ({ children }) => <span>{children}</span> }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    functions: {
      invoke: async (_name, { body }) => {
        calls.invoke.push(body);
        if (body.preview) return { data: { success: true, preview: true, blocker: null, variant: "private_pay" }, error: null };
        return { data: { success: true, results: [{ form: "rate_disclosure", status: "generated" }] }, error: null };
      },
    },
  },
}));

import LeadAdmissionPacketCard from "@/components/leads/LeadAdmissionPacketCard";

let root;
let host;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  calls.invoke.length = 0;
  document.body.innerHTML = "";
});

async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <LeadAdmissionPacketCard leadId="lead-1" lead={{ id: "lead-1", expected_move_in_date: "2027-01-04", target_facility_id: "f1" }} />
      </QueryClientProvider>,
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

const byText = (re) => [...document.querySelectorAll("button, label")].find((b) => re.test(b.textContent));
const setInput = async (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("LeadAdmissionPacketCard + rate form dialog", () => {
  it("asks the rate form questions before generating, and sends the answers", async () => {
    await mount();
    await act(async () => byText(/Rate Disclosure & Change Addendum/).querySelector("button").click());
    await act(async () => byText(/^Generate selected/).click());
    expect(document.body.textContent).toContain("Packet details");
    expect(document.body.textContent).not.toContain("Rate form (Private Pay)");
    await act(async () => byText(/^Double \(shared\)$/).click());
    await act(async () => byText(/^Eating$/i).querySelector("button").click());
    await setInput(document.querySelector("#packet-name"), "Jane Sample");
    await act(async () => byText(/^Fill in and continue$/).click());
    // Dialog is open; nothing generated yet.
    expect(document.body.textContent).toContain("Rate form (Private Pay)");
    expect(calls.invoke.filter((b) => !b.preview)).toHaveLength(0);
    // Effective date defaults to the expected move-in date; type the new resident portion.
    const dateInputs = [...document.querySelectorAll('input[type="date"]')];
    expect(dateInputs.map((i) => i.value)).toContain("2027-01-04");
    const amount = [...document.querySelectorAll('input[placeholder="0.00"]')][0];
    await setInput(amount, "4800");
    await act(async () => byText(/^Fill in and generate$/).click());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const sent = calls.invoke.filter((b) => !b.preview);
    expect(sent).toHaveLength(1);
    expect(sent[0].forms).toEqual(["lic_604", "rate_disclosure"]);
    // The first step's answers survive the second.
    expect(sent[0].packet_details).toMatchObject({ room_type: "double", adl: ["eating"], responsible_party: { name: "Jane Sample" } });
    expect(sent[0].rate_form).toMatchObject({
      type: "initial",
      effective_date: "2027-01-04",
      responsible_party: "Jane Sample",
      new: { resident_amount: "4800", resident_per: "month" },
      previous: null,
    });
  });

  it("shows what is missing instead of sending, and can generate it blank", async () => {
    await mount();
    await act(async () => byText(/Full admissions packet/).click());
    await act(async () => byText(/^Leave the choices blank$/).click());
    await act(async () => byText(/^Fill in and generate$/).click());
    expect(document.body.textContent).toContain("New rate: enter the resident's portion.");
    expect(calls.invoke.filter((b) => !b.preview)).toHaveLength(0);
    await act(async () => byText(/^Generate it blank instead$/).click());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const sent = calls.invoke.filter((b) => !b.preview);
    expect(sent).toHaveLength(1);
    expect(sent[0].forms).toHaveLength(5);
    expect(sent[0]).not.toHaveProperty("rate_form");
  });

  it("does not open the dialog when the rate form is not picked", async () => {
    await mount();
    await act(async () => byText(/^Generate selected/).click());
    await setInput(document.querySelector("#packet-name"), "Jane Sample");
    await act(async () => byText(/^Double \(shared\)$/).click());
    await act(async () => byText(/^Leave the choices blank$/).click());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(document.body.textContent).not.toContain("Rate form (");
    const sent = calls.invoke.filter((b) => !b.preview);
    expect(sent).toHaveLength(1);
    // Left for the overseer: only the responsible party is sent, never the choices.
    expect(Object.keys(sent[0].packet_details)).toEqual(["responsible_party"]);
    expect(sent[0].packet_details.responsible_party.name).toBe("Jane Sample");
  });
});
