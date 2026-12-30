// Admission packet from a lead: server rules (supabase/functions/_shared/leadAdmissionPacket.ts), the client list,
// and the safety properties of the edge function's lead path, read from its text.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { functions: { invoke: vi.fn() } } }));

import {
  leadPacketBlocker,
  deriveLeadVariant,
  leadAsSubject,
  leadDocumentPath,
} from "../../../supabase/functions/_shared/leadAdmissionPacket.ts";
import { PACKET_FORMS, orderedForms, variantLabel, PACKET_DOCUMENT_TYPES } from "@/lib/leadAdmissionPacket";

const read = (p) => fs.readFileSync(path.resolve(process.cwd(), p), "utf8");
const fn = read("supabase/functions/generate-admission-document/index.ts");

const LEAD = { id: "L1", first_name: "Ann", last_name: "Lee", status: "decision", target_facility_id: "F1", expected_move_in_date: "2027-01-05" };

describe("leadPacketBlocker", () => {
  it("allows an open lead with a home", () => expect(leadPacketBlocker(LEAD)).toBeNull());
  it("needs a lead", () => expect(leadPacketBlocker(null)).toMatch(/not found/));
  it("needs the home", () => expect(leadPacketBlocker({ ...LEAD, target_facility_id: null })).toMatch(/Pick the home/));
  it("does not need the expected move-in date (dates print blank)", () => {
    expect(leadPacketBlocker({ ...LEAD, expected_move_in_date: null })).toBeNull();
    expect(leadPacketBlocker({ ...LEAD, expected_move_in_date: "  " })).toBeNull();
  });
  it("refuses a converted lead", () =>
    expect(leadPacketBlocker({ ...LEAD, converted_resident_id: "R1" })).toMatch(/already a resident/));
  it("refuses a closed lead", () => expect(leadPacketBlocker({ ...LEAD, status: "closed_lost" })).toMatch(/closed/));
});

describe("deriveLeadVariant", () => {
  it("program payer -> program_funded, high", () => {
    const v = deriveLeadVariant([{ canonical: "mastercare_long_term", alias: "MasterCare Long-Term" }]);
    expect(v).toMatchObject({ variant: "program_funded", confidence: "high" });
  });
  it("private pay only -> private_pay", () => {
    expect(deriveLeadVariant([{ canonical: "private_pay_full_private_pay", alias: "PP" }]).variant).toBe("private_pay");
  });
  it("program + resident's portion -> program_funded", () => {
    expect(deriveLeadVariant([{ canonical: "mastercare_long_term" }, { canonical: "private_pay" }]).variant).toBe("program_funded");
  });
  it("no payer -> program_funded, low, says Not known when marked", () => {
    const v = deriveLeadVariant([], true);
    expect(v).toMatchObject({ variant: "program_funded", confidence: "low" });
    expect(v.reason).toMatch(/Not known yet/);
  });
  it("charity only -> low confidence", () => {
    expect(deriveLeadVariant([{ canonical: "charity" }]).confidence).toBe("low");
  });
});

describe("leadAsSubject / leadDocumentPath", () => {
  it("uses the expected move-in date as the admission date", () => {
    const s = leadAsSubject({ ...LEAD, date_of_birth: "1940-02-03", expected_move_in_date: "2027-01-05" });
    expect(s).toMatchObject({ first_name: "Ann", last_name: "Lee", date_of_birth: "1940-02-03", move_in_date: "2027-01-05" });
  });
  it("stores under the lead's folder", () => {
    expect(leadDocumentPath("L1", "lic_604a", "Ann_Lee", 5)).toBe("L1/5-lic_604a_Ann_Lee.docx");
  });
});

describe("client list matches the edge function", () => {
  it("every form key and document type is a FORM_HANDLERS entry", () => {
    for (const f of PACKET_FORMS) {
      const re = new RegExp(`${f.key}: \\{\\s*form_type: "${f.key}",\\s*document_type: "${f.document_type}"`);
      expect(fn).toMatch(re);
    }
    expect(PACKET_DOCUMENT_TYPES).toHaveLength(5);
  });
  it("orders forms like the packet and drops unknown keys", () => {
    expect(orderedForms(["house_rules", "x", "lic_604"])).toEqual(["lic_604", "house_rules"]);
  });
  it("labels variants", () => {
    expect(variantLabel("private_pay")).toBe("Private Pay");
    expect(variantLabel("program_funded")).toBe("Program-Funded");
  });
});

describe("edge function lead path", () => {
  const lead = fn.slice(fn.indexOf("async function handleLead"), fn.indexOf("Deno.serve("));
  it("asks the database can_access_pipeline() with the caller's token before the service client", () => {
    expect(fn).toMatch(/userClient\.rpc\("can_access_pipeline"\)/);
    expect(lead.indexOf("callerCanUsePipeline(req")).toBeGreaterThan(-1);
    expect(lead.indexOf("callerCanUsePipeline(req")).toBeLessThan(lead.indexOf("createClient(supabaseUrl, serviceKey)"));
  });
  it("saves to generated_form only, never to lead_document or resident_document (owner rule 2026-12-30)", () => {
    expect(lead).toMatch(/saveGeneratedForm\(supa, \{ lead_id: leadId \}/);
    expect(lead).not.toMatch(/from\("lead_document"\)\s*\.insert/);
    expect(lead).not.toMatch(/resident_document/);
  });
  it("is reached only with a lead_id and no resident_id", () => {
    expect(fn).toMatch(/if \(payload\?\.lead_id && !payload\?\.resident_id\) return await handleLead\(req, payload\);/);
  });
  it("is declared in config.toml with verify_jwt on, so a merge deploys it", () => {
    expect(read("supabase/config.toml")).toMatch(/\[functions\.generate-admission-document\]\s*\nverify_jwt = true/);
  });
});
