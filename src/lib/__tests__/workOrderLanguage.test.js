import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { jobHeading, collectTranslatable, makeTranslator, STRINGS } from "@/lib/workOrderLanguage";
import { buildWorkOrderPdf } from "@/lib/vendorWorkOrderPdf";
import { groupJobsByHome } from "@/lib/vendorRouting";
import { parseTranslations, validateTexts } from "../../../supabase/functions/_shared/translateWorkOrder.ts";

const job = { task_id: "a", facility_id: "f9", home_number: "9", home_name: "Oak", home_address: "1 Oak St, Sacramento CA", home_phone: "555-1212",
  item_label: "Anything else in the bathrooms that needs maintenance?", note: "Wall painting needed", photo_paths: [] };

describe("job heading", () => {
  it("leads with what needs fixing, not the walkthrough question", () => {
    expect(jobHeading(job)).toEqual({ headline: "Wall painting needed", details: "", area: job.item_label });
  });
  it("puts extra lines in details and keeps a hand-made request's title", () => {
    expect(jobHeading({ ...job, note: "Door needs to be repainted\nSecond bathroom" })).toMatchObject({ headline: "Door needs to be repainted", details: "Second bathroom" });
    expect(jobHeading({ kind: "request", item_label: "Fix gate", note: "Latch broken" })).toEqual({ headline: "Fix gate", details: "Latch broken", area: "" });
  });
  it("falls back to the label with no note, and shortens a very long first line", () => {
    expect(jobHeading({ item_label: "Fridge temperature", note: "" }).headline).toBe("Fridge temperature");
    const long = jobHeading({ item_label: "X", note: "word ".repeat(60) });
    expect(long.headline.length).toBeLessThan(120);
    expect(long.details.length).toBeGreaterThan(200);
  });
});

describe("translation plumbing", () => {
  it("collects each distinct text once and translates by lookup", () => {
    const homes = groupJobsByHome([job, { ...job, task_id: "b", note: "Wall painting needed" }]);
    const texts = collectTranslatable(homes, { specialty: "painter" });
    expect(texts).toEqual(["painter", "Wall painting needed", job.item_label]);
    const t = makeTranslator(texts, ["pintor", "Se necesita pintar la pared", "Área"]);
    expect(t("Wall painting needed")).toBe("Se necesita pintar la pared");
    expect(t("unknown")).toBe("unknown");
  });
  it("edge function helpers accept only a clean list and an exact-length JSON answer", () => {
    expect(validateTexts(["a", " b "])).toEqual(["a", "b"]);
    expect(validateTexts([])).toBeNull();
    expect(validateTexts([1])).toBeNull();
    expect(validateTexts(["x".repeat(1501)])).toBeNull();
    expect(parseTranslations('```json\n["uno","dos"]\n```', 2)).toEqual(["uno", "dos"]);
    expect(parseTranslations('["uno"]', 2)).toBeNull();
    expect(parseTranslations("nope", 1)).toBeNull();
  });
  it("the function is gated and declared", () => {
    const fn = readFileSync("supabase/functions/translate-work-order/index.ts", "utf8");
    expect(fn).toContain("maintenance__can_route");
    expect(fn.indexOf("maintenance__can_route")).toBeLessThan(fn.indexOf("api.anthropic.com"));
    expect(readFileSync("supabase/config.toml", "utf8")).toMatch(/\[functions\.translate-work-order\]\s+verify_jwt = true/);
  });
});

describe("PDF", () => {
  const homes = groupJobsByHome([job]);
  it("English: header names the home, address and the fix; the question is only the area", () => {
    const out = buildWorkOrderPdf({ orderNo: 3, vendor: { name: "Jose" }, homes, dateText: "Dec 22, 2026" }).output();
    expect(out).toContain("Maintenance work order #3");
    expect(out).toContain("Home #9 Oak");
    expect(out).toContain("1 Oak St, Sacramento CA");
    expect(out).toContain("1. Wall painting needed");
    expect(out).toContain("Area: Anything else in the bathrooms");
  });
  it("Spanish: translated text, Spanish labels, English original kept", () => {
    const tr = (s) => ({ "Wall painting needed": "Se necesita pintar la pared" }[s] || s);
    const out = buildWorkOrderPdf({ orderNo: 3, vendor: { name: "Jose" }, homes, lang: "es", translate: tr, dateText: "22 dic 2026" }).output();
    expect(out).toContain("Orden de trabajo de mantenimiento #3");
    expect(out).toContain("Se necesita pintar la pared");
    expect(out).toContain("Original en ingl");
    expect(out).toContain("Wall painting needed");
    expect(STRINGS.es.jobs(2, 1)).toMatch(/2 trabajos en 1 casa\./);
  });
});
