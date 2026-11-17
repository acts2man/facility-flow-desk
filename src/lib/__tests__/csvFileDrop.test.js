import { describe, it, expect } from "vitest";
import { dragHasFiles, isCsvFileName, pickDroppedCsv } from "@/lib/csvFileDrop";

const f = (name) => ({ name, size: 10 });

describe("csvFileDrop", () => {
  it("recognises file drags only", () => {
    expect(dragHasFiles({ types: ["Files"] })).toBe(true);
    expect(dragHasFiles({ types: ["text/plain"] })).toBe(false);
    expect(dragHasFiles(null)).toBe(false);
  });

  it("accepts .csv by extension, any case", () => {
    expect(isCsvFileName("chase.csv")).toBe(true);
    expect(isCsvFileName("CHASE.CSV")).toBe(true);
    expect(isCsvFileName("chase.xlsx")).toBe(false);
    expect(isCsvFileName("chase.csv.pdf")).toBe(false);
    expect(isCsvFileName(undefined)).toBe(false);
  });

  it("returns the file for exactly one csv", () => {
    const file = f("bank.csv");
    expect(pickDroppedCsv([file])).toEqual({ file });
  });

  it("refuses non-csv, multiple and empty drops with a message", () => {
    expect(pickDroppedCsv([f("statement.pdf")]).error).toMatch(/not a \.csv file/);
    expect(pickDroppedCsv([f("a.csv"), f("b.csv")]).error).toMatch(/one \.csv file at a time/);
    expect(pickDroppedCsv([]).error).toMatch(/Nothing was dropped/);
    expect(pickDroppedCsv([f("x.pdf")]).file).toBeUndefined();
  });
});
