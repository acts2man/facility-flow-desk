import { describe, it, expect } from "vitest";
import {
  WRAP_PACKET_DOCS, WRAP_PACKET_TYPES, WRAP_PACKET_REQUIRED_TYPES,
  allWrapDocsPresentInDraft, requiredWrapDocsPresent, wrapDocsFromDraft,
} from "@/lib/wrapPacket";
import { LEAD_WRAP_REQUIRED } from "@/lib/leadWrapPacket";

// Owner decision 2026-12-15: residents follow the same rule as the lead-card Wrap packet.
describe("resident Wrap packet: required vs optional", () => {
  it("requires only the LIC 602A, Rate Justification and POI", () => {
    expect(WRAP_PACKET_REQUIRED_TYPES).toEqual(["lic_602", "rate_justification", "poi_charity_letter"]);
  });
  it("matches the lead card's required list", () => {
    expect([...WRAP_PACKET_REQUIRED_TYPES].sort()).toEqual([...LEAD_WRAP_REQUIRED].sort());
  });
  it("keeps the Scorecard and discharge paperwork as optional upload slots", () => {
    expect(WRAP_PACKET_TYPES).toEqual(expect.arrayContaining(["mc_scorecard", "discharge_paperwork"]));
    for (const t of ["mc_scorecard", "discharge_paperwork"]) {
      expect(WRAP_PACKET_DOCS.find((d) => d.type === t).required).toBe(false);
    }
  });
  it("lets the wizard send with only the three required files", () => {
    const draft = { lic602_url: "a", rate_justification_url: "b", proof_income_url: "c" };
    expect(allWrapDocsPresentInDraft(draft)).toBe(true);
    expect(allWrapDocsPresentInDraft({ lic602_url: "a", rate_justification_url: "b" })).toBe(false);
    expect(wrapDocsFromDraft({ ...draft, discharge_paperwork_url: "d" }).map((d) => d.document_type))
      .toEqual(["lic_602", "rate_justification", "poi_charity_letter", "discharge_paperwork"]);
  });
  it("judges resident rows by the required types only, ignoring rows with no file", () => {
    const rows = [
      { document_type: "lic_602", file_url: "x" },
      { document_type: "rate_justification", file_url: "x" },
      { document_type: "poi_charity_letter", file_url: "x" },
    ];
    expect(requiredWrapDocsPresent(rows)).toBe(true);
    expect(requiredWrapDocsPresent([...rows.slice(0, 2), { document_type: "poi_charity_letter", file_url: null }])).toBe(false);
  });
});
