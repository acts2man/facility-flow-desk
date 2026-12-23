// Renders the desktop Vacancy Tracker bed card for the grey "needs billing
// review" state: On Hold wins over grey (owner 2026-12-18), and the card still lists the reason.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/api/base44Client", () => ({ base44: { entities: {} } }));
vi.mock("@/lib/utils", () => ({ cn: (...a) => a.filter(Boolean).join(" "), isIframe: false }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({}) }));

const { BedCard } = await import("@/pages/Occupancy");

const resident = { id: "r1", first_name: "Pat", last_name: "Example" };
const render = (props) =>
  renderToStaticMarkup(
    React.createElement(MemoryRouter, null,
      React.createElement(BedCard, {
        bed: { id: "b1", status: "occupied", bed_label: "A" },
        assignment: { status: "active" },
        resident,
        roomLabel: "2",
        isRecuperative: false,
        isOnHold: false,
        payerColor: null,
        payerLabel: "",
        residentAlerts: [],
        healthFlags: [],
        ...props,
      })));

describe("BedCard: needs billing review", () => {
  it("hold + review = orange On Hold card that also lists the reason, name shown", () => {
    const html = render({ isOnHold: true, billingReview: "recup_ended" });
    expect(html).not.toContain("background:#d1d5db");
    expect(html).toContain("#f97316");
    expect(html).toContain("Recup Ended");
    expect(html).toContain("On Hold");
    expect(html).toContain("Pat");
    expect(html).toContain("Example");
    expect(html).toContain('href="/residents/r1"');
  });

  it("no profile reason reads No Billing Profile, no hold pill without a hold", () => {
    const html = render({ billingReview: "no_profile" });
    expect(html).toContain("No Billing Profile");
    expect(html).not.toContain("On Hold");
  });

  it("without a reason the hold card is unchanged (orange, On Hold)", () => {
    const html = render({ isOnHold: true });
    expect(html).not.toContain("#d1d5db");
    expect(html).toContain("On Hold");
    expect(html).toContain("#f97316");
  });
});
