import { describe, expect, it } from "vitest";
import { safePdfName } from "@/lib/packetPdf";

describe("safePdfName", () => {
  it("makes a plain file name", () => {
    expect(safePdfName("Terri Camba admission packet")).toBe("Terri_Camba_admission_packet");
    expect(safePdfName("A/B:C*?")).toBe("ABC");
    expect(safePdfName("")).toBe("Admission_packet");
  });
});
