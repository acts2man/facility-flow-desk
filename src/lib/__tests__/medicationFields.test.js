import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  MED_EXTRA_DEFAULTS,
  MED_EXTRA_KEYS,
  MED_INSTRUCTIONS_MAX,
  MED_REFILLS_MAX,
  buildMedFieldsPayload,
  formatTime12,
  medDetailRows,
  medFieldsErrors,
  medFieldsFromRow,
  normalizeTime,
  omitMedExtras,
} from "@/lib/medicationFields";

const migration = fs.readFileSync(path.resolve(process.cwd(), "supabase/migrations/20261204010000_medication_pharmacy_fields.sql"), "utf8");
const rollback = fs.readFileSync(path.resolve(process.cwd(), "supabase/rollbacks/20261204010000_rollback_medication_pharmacy_fields.sql"), "utf8");
const migrationNoComments = migration.replace(/^\s*--.*$/gm, "");

describe("the field list and the migration cannot drift apart", () => {
  const added = [...migrationNoComments.matchAll(/add column if not exists\s+([a-z_]+)\s+([a-z\[\]]+)/g)].map((m) => [m[1], m[2]]);

  it("the migration adds exactly the 11 columns the form sends", () => {
    expect(added.map(([c]) => c).sort()).toEqual([...MED_EXTRA_KEYS].sort());
    expect(MED_EXTRA_KEYS).toHaveLength(11);
  });

  it("the migration's column types fit the form's value types", () => {
    const types = Object.fromEntries(added);
    expect(types).toMatchObject({
      refills: "smallint",
      date_filled: "date",
      expiration_date: "date",
      administration_times: "time[]",
      prn: "boolean",
      prescription_number: "text",
      pharmacy: "text",
      quantity: "text",
      control_custody: "text",
      instructions: "text",
      prn_indication: "text",
    });
  });

  it("the rollback drops exactly the same 11 columns", () => {
    const dropped = [...rollback.matchAll(/drop column if exists\s+([a-z_]+)/g)].map((m) => m[1]);
    expect(dropped.sort()).toEqual([...MED_EXTRA_KEYS].sort());
  });

  it("the constants equal the migration's limits", () => {
    expect(migration).toContain(`char_length(instructions) <= ${MED_INSTRUCTIONS_MAX}`);
    expect(MED_REFILLS_MAX).toBe(32767); // smallint max
    expect(migration).toMatch(/refills is null or refills >= 0/);
  });

  it("the migration sets the two defaults AFTER the add, so existing rows stay NULL", () => {
    expect(migrationNoComments).toMatch(/alter column administration_times set default '\{\}'/);
    expect(migrationNoComments).toMatch(/alter column prn\s+set default false/);
    // no default on the ADD itself
    const addBlock = migrationNoComments.slice(migrationNoComments.indexOf("add column"), migrationNoComments.indexOf(";", migrationNoComments.indexOf("add column")));
    expect(addBlock).not.toMatch(/default/i);
  });

  it("the migration does not touch policies, grants, functions or triggers", () => {
    for (const banned of [/create\s+policy/i, /drop\s+policy/i, /\bgrant\b/i, /\brevoke\b/i, /create\s+(or\s+replace\s+)?function/i, /create\s+trigger/i, /\bupdate\s+public\./i, /\binsert\s+into/i, /\bdelete\s+from/i, /alter\s+table\s+public\.medication\s+(enable|disable)\s+row/i]) {
      expect(migrationNoComments).not.toMatch(banned);
    }
  });

  it("the stamp is the one agreed: later than PR C's 20261204000000 and the live ledger max at the time", () => {
    expect("20261204010000" > "20261204000000").toBe(true);
    expect("20261204010000" > "20261202110000").toBe(true);
  });
});

describe("defaults and blank handling", () => {
  it("every key has a blank default; arrays and booleans are the right kind", () => {
    expect(MED_EXTRA_DEFAULTS).toEqual({
      prescription_number: "", refills: "", pharmacy: "", date_filled: "", expiration_date: "", quantity: "", control_custody: "",
      administration_times: [], instructions: "", prn: false, prn_indication: "",
    });
  });

  it("an all-blank form sends NONE of the new columns", () => {
    expect(buildMedFieldsPayload(MED_EXTRA_DEFAULTS)).toEqual({});
  });

  it("whitespace-only text is blank (not sent), text is trimmed", () => {
    const p = buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, pharmacy: "   ", prescription_number: "  RX-9  ", quantity: "\t30 tabs\n" });
    expect(p).toEqual({ prescription_number: "RX-9", quantity: "30 tabs" });
  });

  it("a missing or null form does not throw and sends nothing", () => {
    expect(buildMedFieldsPayload(undefined)).toEqual({});
    expect(buildMedFieldsPayload(null, null)).toEqual({});
    expect(medFieldsFromRow(null)).toEqual(MED_EXTRA_DEFAULTS);
    expect(medDetailRows(undefined)).toEqual([]);
  });
});

describe("DEPLOY ORDER: a save that touches none of the new fields names none of the new columns", () => {
  const OLD_FIELDS = { medication_name: "Lisinopril", dosage: "10mg", frequency: "Daily", route: "oral", prescribing_physician: "", start_date: "2026-01-05", end_date: "", status: "active" };
  const NULL_ROW = Object.fromEntries(MED_EXTRA_KEYS.map((k) => [k, null])); // a row read AFTER the migration, before anyone edits it
  const NO_COLUMN_ROW = { id: "m1", medication_name: "Lisinopril" }; // a row read BEFORE the migration: the keys do not exist at all

  it("Add: omitMedExtras removes all 11 keys from the form and keeps every old key", () => {
    const form = { ...OLD_FIELDS, ...MED_EXTRA_DEFAULTS, pharmacy: "typed" };
    const rest = omitMedExtras(form);
    for (const k of MED_EXTRA_KEYS) expect(rest, k).not.toHaveProperty(k);
    expect(rest).toEqual(OLD_FIELDS);
    expect(form).toHaveProperty("pharmacy"); // the input is not changed
    expect(omitMedExtras(undefined)).toEqual({});
  });

  it("Add: Add with only the old fields is { ...old fields } and nothing else", () => {
    const form = { ...OLD_FIELDS, ...MED_EXTRA_DEFAULTS };
    expect({ ...omitMedExtras(form), ...buildMedFieldsPayload(form) }).toEqual(OLD_FIELDS);
  });

  it("Add: only the keys that carry a value are sent", () => {
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, pharmacy: "Corner" })).toEqual({ pharmacy: "Corner" });
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, prn: true })).toEqual({ prn: true });
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, administration_times: ["08:00"] })).toEqual({ administration_times: ["08:00"] });
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, date_filled: "2026-12-01" })).toEqual({ date_filled: "2026-12-01" });
  });

  it("0 refills is a value and is sent", () => {
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, refills: "0" })).toEqual({ refills: 0 });
  });

  it("PRN unticked and nothing else typed sends neither prn nor the indication (the database default supplies false)", () => {
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, prn: false, prn_indication: "stale text" })).toEqual({});
  });

  it("Edit: a row read after the migration (all NULL) saved untouched sends nothing new, so it stays NULL (unknown)", () => {
    expect(buildMedFieldsPayload(medFieldsFromRow(NULL_ROW), NULL_ROW)).toEqual({});
  });

  it("Edit: a row read BEFORE the migration (no such keys) saved untouched sends nothing new", () => {
    expect(buildMedFieldsPayload(medFieldsFromRow(NO_COLUMN_ROW), NO_COLUMN_ROW)).toEqual({});
    expect(buildMedFieldsPayload(medFieldsFromRow(NO_COLUMN_ROW), undefined)).toEqual({});
  });

  it("Edit: a row that held a value and is blanked still sends the clear (null / [] / false), and ONLY for that key", () => {
    const row = { ...NULL_ROW, pharmacy: "Corner", refills: 0, administration_times: ["08:00:00"], instructions: "x" };
    const blank = { ...medFieldsFromRow(row), pharmacy: "", refills: "", administration_times: [], instructions: "" };
    expect(buildMedFieldsPayload(blank, row)).toEqual({ pharmacy: null, refills: null, administration_times: [], instructions: null });
  });

  it("Edit: unticking PRN on a PRN row clears prn and its indication together (the CHECK needs both)", () => {
    const row = { ...NULL_ROW, prn: true, prn_indication: "pain" };
    const form = { ...medFieldsFromRow(row), prn: false };
    expect(buildMedFieldsPayload(form, row)).toEqual({ prn: false, prn_indication: null });
  });

  it("Edit: a new row left at prn false stays out of the payload", () => {
    const row = { ...NULL_ROW, prn: false, administration_times: [] };
    expect(buildMedFieldsPayload(medFieldsFromRow(row), row)).toEqual({});
  });

  it("Edit: ticking PRN on a NULL row sends prn true", () => {
    expect(buildMedFieldsPayload({ ...medFieldsFromRow(NULL_ROW), prn: true }, NULL_ROW)).toEqual({ prn: true });
  });

  it("Edit: a row with values, left untouched, sends those same values back (harmless: the columns exist because the row carries them)", () => {
    const row = { ...NULL_ROW, pharmacy: "Corner", refills: 2, date_filled: "2026-11-01", administration_times: ["20:30:00"], prn: true, prn_indication: "pain" };
    expect(buildMedFieldsPayload(medFieldsFromRow(row), row)).toEqual({
      pharmacy: "Corner", refills: 2, date_filled: "2026-11-01", administration_times: ["20:30"], prn: true, prn_indication: "pain",
    });
  });

  it("an invalid form still throws, whatever the original row held", () => {
    expect(() => buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, refills: "-1" }, NULL_ROW)).toThrow(/Refills/);
  });
});

describe("refills", () => {
  const p = (refills) => buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, refills });

  it("0 is a real value (not blank)", () => {
    expect(p("0").refills).toBe(0);
    expect(p(0).refills).toBe(0);
  });

  it("whole numbers become numbers", () => {
    expect(p("3").refills).toBe(3);
    expect(p(" 12 ").refills).toBe(12);
    expect(p("32767").refills).toBe(32767);
  });

  it("negative, fractional, huge or non-numeric refills are refused with a plain message", () => {
    for (const bad of ["-1", "1.5", "32768", "abc", "1e3", "+2"]) {
      expect(() => p(bad), bad).toThrow(/Refills must be a whole number/);
    }
  });
});

describe("instructions", () => {
  it("exactly the cap is accepted, one over is refused", () => {
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, instructions: "a".repeat(MED_INSTRUCTIONS_MAX) }).instructions).toHaveLength(MED_INSTRUCTIONS_MAX);
    expect(() => buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, instructions: "a".repeat(MED_INSTRUCTIONS_MAX + 1) })).toThrow(/at most 1000 characters/);
  });
});

describe("administration times", () => {
  it("normalizeTime accepts HH:MM and HH:MM:SS, rejects the rest", () => {
    expect(normalizeTime("08:00")).toBe("08:00");
    expect(normalizeTime("08:00:00")).toBe("08:00");
    expect(normalizeTime("20:30:15")).toBe("20:30:15");
    for (const bad of ["", "8:00", "24:00", "12:60", "12:00:60", "ab:cd", null, undefined, 800, "08:00 AM"]) expect(normalizeTime(bad), String(bad)).toBeNull();
  });

  it("formatTime12 prints 12-hour times and handles midnight and noon", () => {
    expect(formatTime12("00:00")).toBe("12:00 AM");
    expect(formatTime12("08:05")).toBe("8:05 AM");
    expect(formatTime12("12:00")).toBe("12:00 PM");
    expect(formatTime12("20:30")).toBe("8:30 PM");
    expect(formatTime12("23:59:00")).toBe("11:59 PM");
    expect(formatTime12("nope")).toBe("");
  });

  it("the payload sorts, de-duplicates and drops blank rows", () => {
    const p = buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, administration_times: ["20:00", "", "08:00", "08:00:00", "   ", "12:30"] });
    expect(p.administration_times).toEqual(["08:00", "12:30", "20:00"]);
  });

  it("a half-typed invalid time is refused rather than silently dropped", () => {
    expect(() => buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, administration_times: ["08:00", "99:99"] })).toThrow(/valid time of day/);
  });

  it("clearing every time on a row that had times saves an empty list (not null), so Edit really clears them", () => {
    const row = { administration_times: ["08:00:00"] };
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, administration_times: [] }, row)).toEqual({ administration_times: [] });
  });

  it("no times on a row that never had any sends nothing", () => {
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, administration_times: ["", "  "] })).toEqual({});
  });
});

describe("PRN", () => {
  it("the indication is kept only when PRN is on", () => {
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, prn: true, prn_indication: " pain " })).toEqual({ prn: true, prn_indication: "pain" });
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, prn: true, prn_indication: "  " })).toEqual({ prn: true });
  });

  it("unticking PRN clears a typed indication, which the database CHECK would otherwise refuse", () => {
    const row = { prn: true, prn_indication: "pain" };
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, prn: false, prn_indication: "pain" }, row)).toEqual({ prn: false, prn_indication: null });
  });

  it("only a literal true turns PRN on", () => {
    for (const v of ["true", 1, "on", undefined, null]) expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, prn: v }), String(v)).toEqual({});
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, prn: true })).toEqual({ prn: true });
  });
});

describe("dates", () => {
  it("fill and expiration dates pass through as YYYY-MM-DD, blank is not sent", () => {
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, date_filled: "2026-11-01", expiration_date: "" })).toEqual({ date_filled: "2026-11-01" });
  });

  it("clearing a date on a row that had one sends null", () => {
    expect(buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, date_filled: "" }, { date_filled: "2026-11-01" })).toEqual({ date_filled: null });
  });

  it("a refill overwrites: the payload carries ONE value per date, never a list", () => {
    const p = buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, date_filled: "2026-12-01", expiration_date: "2027-12-01" });
    expect(typeof p.date_filled).toBe("string");
    expect(typeof p.expiration_date).toBe("string");
  });

  it("a malformed date is refused", () => {
    expect(() => buildMedFieldsPayload({ ...MED_EXTRA_DEFAULTS, date_filled: "12/01/2026" })).toThrow(/full date/);
  });
});

describe("medFieldsFromRow (Edit pre-fill)", () => {
  it("an old row (all NULL) reads as blank", () => {
    const old = { id: "1", medication_name: "Lisinopril", prescription_number: null, refills: null, pharmacy: null, date_filled: null, expiration_date: null,
      quantity: null, control_custody: null, administration_times: null, instructions: null, prn: null, prn_indication: null };
    expect(medFieldsFromRow(old)).toEqual(MED_EXTRA_DEFAULTS);
  });

  it("a row with a row from the database (times as HH:MM:SS) reads back as form values", () => {
    const row = { prescription_number: "RX1", refills: 0, pharmacy: "P", date_filled: "2026-11-01", expiration_date: "2027-11-01", quantity: "30", control_custody: "box",
      administration_times: ["08:00:00", "20:30:00"], instructions: "with food", prn: true, prn_indication: "pain" };
    expect(medFieldsFromRow(row)).toEqual({ prescription_number: "RX1", refills: "0", pharmacy: "P", date_filled: "2026-11-01", expiration_date: "2027-11-01",
      quantity: "30", control_custody: "box", administration_times: ["08:00", "20:30"], instructions: "with food", prn: true, prn_indication: "pain" });
  });

  it("refills 0 reads back as '0', not blank", () => {
    expect(medFieldsFromRow({ refills: 0 }).refills).toBe("0");
  });

  it("form -> payload -> row -> form is stable", () => {
    const form = { ...MED_EXTRA_DEFAULTS, prescription_number: "RX7", refills: "4", pharmacy: "Main St", date_filled: "2026-10-10", expiration_date: "2027-10-10",
      quantity: "60", control_custody: "Locked", administration_times: ["06:00", "18:00"], instructions: "Take with water", prn: true, prn_indication: "nausea" };
    expect(medFieldsFromRow(buildMedFieldsPayload(form))).toEqual(form);
  });
});

describe("medFieldsErrors", () => {
  it("is empty for a good form and for the blank form", () => {
    expect(medFieldsErrors(MED_EXTRA_DEFAULTS)).toEqual([]);
    expect(medFieldsErrors(undefined)).toEqual([]);
  });

  it("lists each problem once", () => {
    const errs = medFieldsErrors({ ...MED_EXTRA_DEFAULTS, refills: "-2", instructions: "x".repeat(1200), administration_times: ["nope", "bad"] });
    expect(errs).toHaveLength(3);
  });
});

describe("medDetailRows (the row display)", () => {
  it("an old row (all NULL) shows nothing", () => {
    expect(medDetailRows({ prescription_number: null, refills: null, administration_times: null, prn: null })).toEqual([]);
    expect(medDetailRows({ medication_name: "x" })).toEqual([]);
  });

  it("a prn false row shows no PRN line; an empty times list shows no Times line", () => {
    expect(medDetailRows({ prn: false, administration_times: [] })).toEqual([]);
  });

  it("shows only the fields that have a value, in a fixed order, with US dates and 12-hour times", () => {
    const rows = medDetailRows({
      prescription_number: "RX-1", refills: 0, pharmacy: "Corner", date_filled: "2026-11-01", expiration_date: "2027-11-01", quantity: "30 tablets",
      control_custody: "Locked box", administration_times: ["20:00:00", "08:00:00"], instructions: "With food", prn: true, prn_indication: "pain",
    });
    expect(rows).toEqual([
      { label: "Rx #", value: "RX-1" },
      { label: "Refills", value: "0" },
      { label: "Pharmacy", value: "Corner" },
      { label: "Date filled", value: "11/01/2026" },
      { label: "Expires", value: "11/01/2027" },
      { label: "Quantity", value: "30 tablets" },
      { label: "Control / custody", value: "Locked box" },
      { label: "Times", value: "8:00 AM, 8:00 PM" },
      { label: "PRN", value: "As needed: pain" },
      { label: "Instructions", value: "With food" },
    ]);
  });

  it("PRN with no indication still says as needed; refills 0 is shown (it is a fact, not blank)", () => {
    expect(medDetailRows({ prn: true })).toEqual([{ label: "PRN", value: "As needed" }]);
    expect(medDetailRows({ refills: 0 })).toEqual([{ label: "Refills", value: "0" }]);
  });
});
