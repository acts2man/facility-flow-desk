import { describe, it, expect } from "vitest";
import { classifyPcp, pharmacyLabel, buildPcpPharmacyRows, summarizePcp, summarizePharmacy } from "@/lib/residentsByPcpPharmacy";

const rs = (o) => ({ id: o.id || Math.random().toString(), first_name: "A", last_name: "B", status: "active", ...o });

describe("residentsByPcpPharmacy", () => {
  it("classifies each PCP status", () => {
    expect(classifyPcp(rs({ pcp_status: "cheema" })).kind).toBe("cheema");
    expect(classifyPcp(rs({ pcp_status: "medicare_no_pcp" })).kind).toBe("medicare");
    expect(classifyPcp(rs({ pcp_status: "existing", current_pcp_name: " MEDICARE ELIGIBLE- NO PCP REQUIRED" })).kind).toBe("medicare");
    expect(classifyPcp(rs({ pcp_status: "override" })).kind).toBe("bypass");
    expect(classifyPcp(rs({ pcp_status: "unknown" })).kind).toBe("unknown");
    expect(classifyPcp(rs({})).kind).toBe("none");
    expect(classifyPcp(rs({ pcp_status: "existing", current_pcp_name: "Dr. Cheema" })).kind).toBe("cheema");
  });
  it("groups one doctor typed two ways", () => {
    const rows = buildPcpPharmacyRows({ residents: [
      rs({ pcp_status: "existing", current_pcp_name: " TAKHAR, PARAMJIT" }),
      rs({ pcp_status: "existing", current_pcp_name: "takhar, paramjit " }),
    ] });
    expect(summarizePcp(rows)).toHaveLength(1);
    expect(summarizePcp(rows)[0].count).toBe(2);
  });
  it("pharmacy: listed, write-in, none; ignores soft-deleted and inactive", () => {
    const ph = [{ id: "p1", name: "Galt Pharmacy" }];
    expect(pharmacyLabel({ pharmacy_id: "p1" }, ph)).toBe("Galt Pharmacy");
    expect(pharmacyLabel({ pharmacy_other_name: "CVS" }, ph)).toBe("Other: CVS");
    expect(pharmacyLabel({}, ph)).toBe("Not recorded");
    const rows = buildPcpPharmacyRows({ pharmacies: ph, residents: [
      rs({ pharmacy_id: "p1" }), rs({ is_soft_deleted: true }), rs({ status: "discharged" }),
    ] });
    expect(rows).toHaveLength(1);
    expect(summarizePharmacy(rows)[0]).toEqual({ label: "Galt Pharmacy", count: 1 });
  });
});
