import { describe, it, expect } from "vitest";
import { replacedByNewer } from "@/lib/facilityDocumentsData";

const d = (id, exp, over = {}) => ({ id, document_type: "statement_of_information", entity_id: null, staff_id: null, expiration_date: exp, ...over });

describe("replacedByNewer", () => {
  it("returns the newer document of the same type", () => {
    const old = d("a", "2026-04-30"), next = d("b", "2028-04-30");
    expect(replacedByNewer(old, [old, next])).toBe(next);
    expect(replacedByNewer(next, [old, next])).toBeNull();
  });
  it("ignores other types, other records, other workers, archived and undated documents", () => {
    const old = d("a", "2026-04-30");
    expect(replacedByNewer(old, [d("b", "2028-04-30", { document_type: "ein_letter" })])).toBeNull();
    expect(replacedByNewer(old, [d("b", "2028-04-30", { entity_id: "x" })])).toBeNull();
    expect(replacedByNewer(old, [d("b", "2028-04-30", { staff_id: "s" })])).toBeNull();
    expect(replacedByNewer(old, [d("b", "2028-04-30", { is_archived: true })])).toBeNull();
    expect(replacedByNewer(old, [d("b", null)])).toBeNull();
    expect(replacedByNewer(d("c", null), [d("b", "2028-04-30")])).toBeNull();
  });
});
