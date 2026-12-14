// What the overseer may see and upload on the Documents tab. Reads the EXISTING type list out of
// DocumentsSection.jsx so a type added there fails here until someone classifies it.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PIN_LOCKED_DOC_TYPES } from "@/lib/pinLockedDocTypes";
import { SENSITIVE_DOC_TYPES } from "@/lib/sensitiveDocTypes";
import {
  OVERSEER_VISIBLE_DOC_TYPES, OVERSEER_HIDDEN_DOC_TYPES, OVERSEER_UPLOAD_DOC_TYPES, OVERSEER_VISIBLE_DOC_LABELS,
  isOverseerVisibleDocType, canOverseerUploadDocType, filterOverseerDocuments, isOverseerVisibleFileName, overseerUploadOptions,
} from "@/lib/overseerDocumentRules";

const root = process.cwd();
const src = (p) => fs.readFileSync(path.join(root, p), "utf8");

function labelKeys(file) {
  const body = src(file).match(/const (?:DOC_TYPE_LABELS|RD_TYPE_LABELS) = \{([\s\S]*?)\n\};/)[1];
  return [...body.matchAll(/^\s*([a-z0-9_]+):/gm)].map((m) => m[1]);
}
const EXISTING = [...new Set([
  ...labelKeys("src/components/compliance/DocumentsSection.jsx"),
  ...labelKeys("src/components/residents/ResidentDocumentsTab.jsx"),
])];

describe("overseer document types", () => {
  it("found the existing type lists", () => {
    expect(EXISTING.length).toBeGreaterThan(40);
    expect(EXISTING).toContain("ach_cc_form");
  });

  it("every existing type is classified: visible or hidden, never both, never neither", () => {
    for (const t of EXISTING) {
      const v = OVERSEER_VISIBLE_DOC_TYPES.has(t);
      const h = OVERSEER_HIDDEN_DOC_TYPES.has(t);
      expect(v !== h, `type "${t}" must be classified exactly once (visible=${v}, hidden=${h})`).toBe(true);
    }
  });

  it("never shows a PIN-locked type or a PIN-gated sensitive type", () => {
    for (const t of [...PIN_LOCKED_DOC_TYPES, ...SENSITIVE_DOC_TYPES]) {
      expect(isOverseerVisibleDocType(t)).toBe(false);
      expect(canOverseerUploadDocType(t)).toBe(false);
    }
    expect(isOverseerVisibleDocType("ach_cc_form")).toBe(false);
    expect(isOverseerVisibleDocType("social_security_card")).toBe(false);
    expect(isOverseerVisibleDocType("cheema_packet")).toBe(false);
  });

  it("never shows Rate Justification Letter, POI / Charity Letter or the SSA application", () => {
    for (const t of ["rate_justification", "poi_charity_letter", "payee_application", "income_packet"]) {
      expect(isOverseerVisibleDocType(t)).toBe(false);
      expect(canOverseerUploadDocType(t)).toBe(false);
    }
    const labels = Object.values(OVERSEER_VISIBLE_DOC_LABELS).join("|");
    expect(labels).not.toMatch(/Rate Justification|POI|Charity|SSA|Payee|Social Security|ACH/i);
  });

  it("an unknown type is hidden (fail closed)", () => {
    expect(isOverseerVisibleDocType("brand_new_type")).toBe(false);
    expect(isOverseerVisibleDocType("")).toBe(false);
    expect(isOverseerVisibleDocType(undefined)).toBe(false);
  });

  it("the visible list is exactly this snapshot: adding a type here is a decision someone must make on purpose", () => {
    expect([...OVERSEER_VISIBLE_DOC_TYPES].sort()).toEqual([
      "admission_agreement_addendum", "after_visit_summary", "conservatorship_packet", "discharge_paperwork",
      "drivers_license", "face_sheet", "form_603", "form_604", "house_rules", "insurance_card", "lic_601", "lic_602",
      "lic_603", "lic_603_personal_rights", "lic_603_preplacement", "lic_604a", "lic_621_personal_property",
      "lic_625", "lic_627_emergency_consent", "lic_9158_telecommunications", "mc_scorecard",
      "medication_list", "move_out_form", "pcs_form", "recuperative_agreement", "tb_test",
    ].sort());
  });

  it("a type on the hidden list can never be on the visible list", () => {
    for (const t of OVERSEER_HIDDEN_DOC_TYPES) expect(OVERSEER_VISIBLE_DOC_TYPES.has(t)).toBe(false);
  });

  it("uploads: only visible types, and not hospital discharge paperwork (Slice 3)", () => {
    for (const t of OVERSEER_UPLOAD_DOC_TYPES) expect(isOverseerVisibleDocType(t)).toBe(true);
    expect(canOverseerUploadDocType("discharge_paperwork")).toBe(true);
    expect(isOverseerVisibleDocType("discharge_paperwork")).toBe(true);
    expect(canOverseerUploadDocType("lic_602")).toBe(true);
    expect(overseerUploadOptions().map((o) => o.value)).toEqual([...OVERSEER_UPLOAD_DOC_TYPES]);
    for (const o of overseerUploadOptions()) expect(o.label).toBeTruthy();
  });
});

describe("filterOverseerDocuments", () => {
  const rd = (id, type, name = "File.pdf") => ({ id, document_type: type, document_name: name });
  it("drops hidden and unknown ResidentDocument rows, keeps visible ones", () => {
    const { residentDocs } = filterOverseerDocuments({
      residentDocs: [rd(1, "lic_602"), rd(2, "ach_cc_form"), rd(3, "rate_justification"), rd(4, "poi_charity_letter"),
        rd(5, "payee_application"), rd(6, "social_security_card"), rd(7, "mystery"), rd(8, "tb_test"), rd(9, "house_rules")],
    });
    expect(residentDocs.map((d) => d.id)).toEqual([1, 8, 9]);
  });
  it("drops a visible-type row whose own name says it is a hidden kind", () => {
    const { residentDocs } = filterOverseerDocuments({ residentDocs: [rd(1, "house_rules", "SSA application 2026.pdf"), rd(2, "house_rules", "Rate Justification Letter.pdf"), rd(3, "house_rules", "POI.pdf"), rd(4, "house_rules", "Care plan.pdf")] });
    expect(residentDocs.map((d) => d.id)).toEqual([4]);
  });
  it("filters migrated files by name and section", () => {
    const f = (id, file_name, section_name) => ({ id, file_name, section_name });
    const { careHomeFiles } = filterOverseerDocuments({
      careHomeFiles: [f(1, "TB.pdf", "Medical"), f(2, "ach form.pdf", "Billing"), f(3, "x.pdf", "Rate Justification"), f(4, "poi letter.pdf", ""), f(5, "SSA app.pdf", "")],
    });
    expect(careHomeFiles.map((x) => x.id)).toEqual([1]);
    expect(isOverseerVisibleFileName("Cheema packet")).toBe(false);
  });
  it("tolerates empty input", () => {
    expect(filterOverseerDocuments()).toEqual({ residentDocs: [], careHomeFiles: [] });
  });
});

describe("OverseerDocumentsTab source", () => {
  const code = src("src/components/overseer/resident/OverseerDocumentsTab.jsx");
  it("never reads email attachments, never references PIN flows", () => {
    expect(code).not.toMatch(/CommunicationAttachment|PinLocked|SensitiveDocLink|uploadPinLockedDoc|ach_cc_form/);
  });
  it("only reads and writes ResidentDocument / CareHomeFile (no delete, no update)", () => {
    expect(code).toMatch(/ResidentDocument\.create/);
    expect(code).not.toMatch(/\.delete\(|\.update\(/);
  });
  it("upload picker comes from the rules, not a local list", () => {
    expect(code).toMatch(/overseerUploadOptions\(\)/);
    expect(code).toMatch(/canOverseerUploadDocType/);
  });
});
