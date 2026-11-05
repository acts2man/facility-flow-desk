import { describe, it, expect } from "vitest";
import {
  buildTransportRidesCsv,
  safeCsvText,
  TRANSPORT_RIDES_CSV_HEADERS,
} from "@/lib/transportRidesCsvModel";

const base = {
  appointment_date: "2026-05-10",
  appointment_time: "14:30",
  appointment_category: "medical",
  destination: "Dr. Smith",
  status: "scheduled",
};

describe("transportRidesCsvModel", () => {
  it("has the exact header list", () => {
    const { headers } = buildTransportRidesCsv([]);
    expect(headers).toEqual([
      "Ride Date", "Pickup Time", "Appointment Type", "Destination", "Driver", "Status", "Cancelled",
    ]);
    expect(TRANSPORT_RIDES_CSV_HEADERS).toEqual(headers);
  });

  it("returns headers only for empty, null or undefined input", () => {
    for (const input of [[], null, undefined]) {
      const out = buildTransportRidesCsv(input);
      expect(out.rows).toEqual([]);
      expect(out.headers.length).toBe(7);
    }
  });

  it("builds a row with date, time, type, destination, driver and status", () => {
    const drivers = { d1: { id: "d1", display_name: "Ana Driver" } };
    const { rows } = buildTransportRidesCsv([{ ...base, driver_id: "d1" }], drivers);
    expect(rows).toEqual([["05/10/2026", "2:30 PM", "Medical", "Dr. Smith", "Ana Driver", "scheduled", "No"]]);
  });

  it("sets the cancelled flag", () => {
    const { rows } = buildTransportRidesCsv([{ ...base, status: "cancelled" }]);
    expect(rows[0][5]).toBe("cancelled");
    expect(rows[0][6]).toBe("Yes");
  });

  it("excludes financial fields and their values", () => {
    const ride = { ...base, ride_total: 987.65, payout: 123.45, payout_status: "paid", price: 55 };
    const { headers, rows } = buildTransportRidesCsv([ride]);
    const all = [...headers, ...rows.flat()].join("|").toLowerCase();
    expect(all).not.toContain("ride_total");
    expect(all).not.toContain("payout");
    expect(all).not.toContain("price");
    expect(all).not.toContain("987.65");
    expect(all).not.toContain("123.45");
    expect(rows[0].length).toBe(headers.length);
  });

  it("neutralises formula injection in every text cell", () => {
    for (const lead of ["=", "+", "-", "@", "\t", "\r"]) {
      const evil = `${lead}CMD()`;
      const { rows } = buildTransportRidesCsv([
        { ...base, destination: evil, status: evil, driver_id: "d1", appointment_category: "other", other_subtype: "other", other_subtype_text: evil },
      ], { d1: { id: "d1", display_name: evil } });
      const [, , type, dest, driver, status] = rows[0];
      for (const cell of [type, dest, driver, status]) {
        // Upstream label helpers may trim a leading tab/CR; either way the cell
        // must never start with a formula-trigger character.
        expect(cell).not.toMatch(/^[=+\-@\t\r]/);
        expect(cell === `'${evil}` || cell === "CMD()").toBe(true);
        if (!/^\s/.test(evil)) expect(cell).toBe(`'${evil}`);
      }
    }
  });

  it("neutralises formula triggers concealed by leading spaces and Unicode formatting", () => {
    const prefixes = [" ", "  ", "\\t ", "\\r ", "\\n ", "\\u00a0", "\\u2003", "\\u200b", "\\u2060", "\\ufeff"];
    for (const prefix of prefixes) {
      for (const trigger of ["=", "+", "-", "@"]) {
        const text = `${prefix}${trigger}SUM(1,1)`;
        expect(safeCsvText(text)).toBe(`'${text}`);
        const { rows } = buildTransportRidesCsv([{ ...base, destination: text, status: text }]);
        expect(rows[0][3]).toBe(`'${text}`);
        expect(rows[0][5]).toBe(`'${text}`);
      }
    }
    expect(safeCsvText("  Clinic")).toBe("  Clinic");
    expect(safeCsvText("Local Clinic, Suite 2")).toBe("Local Clinic, Suite 2");
  });

  it("preserves commas, quotes and newlines for CSV serialization", () => {
    const value = 'Clinic, "West"\\nSuite 2';
    expect(safeCsvText(value)).toBe(value);
    const { rows } = buildTransportRidesCsv([{ ...base, destination: value }]);
    expect(rows[0][3]).toBe(value);
    expect(safeCsvText(" \\n=SUM(1,1)")).toBe("' \\n=SUM(1,1)");
  });

  it("safeCsvText leaves normal text and null alone", () => {
    expect(safeCsvText("Clinic")).toBe("Clinic");
    expect(safeCsvText(null)).toBe("");
    expect(safeCsvText(undefined)).toBe("");
    expect(safeCsvText("\tx")).toBe("'\tx");
    expect(safeCsvText("\rx")).toBe("'\rx");
  });

  it("keeps date-only values on the same calendar day", () => {
    const { rows } = buildTransportRidesCsv([{ ...base, appointment_date: "2026-01-01" }]);
    expect(rows[0][0]).toBe("01/01/2026");
  });

  it("converts timestamps just after midnight UTC to the previous Pacific day", () => {
    const { rows } = buildTransportRidesCsv([{ ...base, appointment_date: "2026-07-01T00:30:00Z" }]);
    expect(rows[0][0]).toBe("06/30/2026");
  });

  it("converts timestamps just before midnight UTC in winter (PST)", () => {
    const a = buildTransportRidesCsv([{ ...base, appointment_date: "2026-01-01T07:59:00Z" }]);
    const b = buildTransportRidesCsv([{ ...base, appointment_date: "2026-01-01T08:00:00Z" }]);
    expect(a.rows[0][0]).toBe("12/31/2025");
    expect(b.rows[0][0]).toBe("01/01/2026");
  });

  it("handles the spring-forward boundary (2026-03-08)", () => {
    // 07:59Z Mar 8 is still Mar 7 23:59 PST; 08:00Z is Mar 8 00:00 PST.
    const a = buildTransportRidesCsv([{ ...base, appointment_date: "2026-03-08T07:59:00Z" }]);
    const b = buildTransportRidesCsv([{ ...base, appointment_date: "2026-03-08T08:00:00Z" }]);
    // After the change PDT is UTC-7: 06:59Z Mar 9 is Mar 8 23:59 PDT.
    const c = buildTransportRidesCsv([{ ...base, appointment_date: "2026-03-09T06:59:00Z" }]);
    const d = buildTransportRidesCsv([{ ...base, appointment_date: "2026-03-09T07:00:00Z" }]);
    expect(a.rows[0][0]).toBe("03/07/2026");
    expect(b.rows[0][0]).toBe("03/08/2026");
    expect(c.rows[0][0]).toBe("03/08/2026");
    expect(d.rows[0][0]).toBe("03/09/2026");
  });

  it("handles the fall-back boundary (2026-11-01)", () => {
    // PDT (UTC-7) until 09:00Z Nov 1, then PST (UTC-8).
    const a = buildTransportRidesCsv([{ ...base, appointment_date: "2026-11-01T06:59:00Z" }]);
    const b = buildTransportRidesCsv([{ ...base, appointment_date: "2026-11-01T07:00:00Z" }]);
    const c = buildTransportRidesCsv([{ ...base, appointment_date: "2026-11-02T07:59:00Z" }]);
    const d = buildTransportRidesCsv([{ ...base, appointment_date: "2026-11-02T08:00:00Z" }]);
    expect(a.rows[0][0]).toBe("10/31/2026");
    expect(b.rows[0][0]).toBe("11/01/2026");
    expect(c.rows[0][0]).toBe("11/01/2026");
    expect(d.rows[0][0]).toBe("11/02/2026");
  });

  it("keeps date-only values unchanged on DST change days", () => {
    const { rows } = buildTransportRidesCsv([
      { ...base, appointment_date: "2026-03-08" },
      { ...base, appointment_date: "2026-11-01" },
    ]);
    expect(rows[0][0]).toBe("03/08/2026");
    expect(rows[1][0]).toBe("11/01/2026");
  });

  it("leaves date and time blank when missing", () => {
    const { rows } = buildTransportRidesCsv([{ ...base, appointment_date: null, appointment_time: null }]);
    expect(rows[0][0]).toBe("");
    expect(rows[0][1]).toBe("");
  });
});
