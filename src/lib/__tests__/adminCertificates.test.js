import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  expirationStatus, EXPIRATION_LEVELS as L, daysBetween, daysLeftText, formatFee, settingsReady,
  buildPeopleRows, sortRowsByUrgency, filterRows, pickPrimaryCertificate, NO_CERTIFICATE,
  checkMemoLine, formatDob, PACKET_LISTS, packetStorageKey, packetState, packetChanges,
  sessionToInput, inputToSession, formatSessionTime, upcomingSessions,
  validatePerson, validateCertificate, validateSession, validateSettings,
  loginMatchForStaff, onRecordLabel, parseAkaInput, akaToInput, STAGES, STAGE_VALUES, stageLabel, blankToNull,
} from "@/lib/adminCertificates";

// The decided defaults, used here only as FIXTURE input. The function under test holds none of these numbers.
const SETTINGS = { heads_up_days: 180, window_days: 90, due_days: 60, escalate_days: 30, late_fee_amount: 300 };
const TODAY = "2026-12-12";
const pad = (n) => String(n).padStart(2, "0");
const addDays = (date, n) => {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};

describe("expirationStatus: one shared rule, thresholds read from the settings row", () => {
  // [days from today, expected level, expected label]
  const TABLE = [
    [400, L.OK, ""],
    [181, L.OK, ""],
    [180, L.HEADS_UP, "Start 40 hours"],
    [91, L.HEADS_UP, "Start 40 hours"],
    [90, L.WINDOW_OPEN, "Window open"],
    [61, L.WINDOW_OPEN, "Window open"],
    [60, L.DUE_NOW, "Due now"],
    [30, L.DUE_NOW, "Due now"],
    [1, L.DUE_NOW, "Due now"],
    [0, L.DUE_NOW, "Due now"],
    [-1, L.EXPIRED, "Expired"],
    [-400, L.EXPIRED, "Expired"],
  ];
  for (const [n, level, label] of TABLE) {
    it(`${n} days from today -> ${level}`, () => {
      const s = expirationStatus(addDays(TODAY, n), TODAY, SETTINGS);
      expect(s.level).toBe(level);
      expect(s.label).toBe(label);
      expect(s.daysLeft).toBe(n);
    });
  }

  it("colours: gray, amber, orange, red", () => {
    const tone = (n) => expirationStatus(addDays(TODAY, n), TODAY, SETTINGS).tone;
    expect(tone(150)).toMatch(/gray/);
    expect(tone(80)).toMatch(/amber/);
    expect(tone(40)).toMatch(/orange/);
    expect(tone(-3)).toMatch(/red/);
    expect(tone(300)).toBe("");
  });

  it("the late-fee badge text appears only once the date has passed, and uses late_fee_amount", () => {
    expect(expirationStatus(addDays(TODAY, 0), TODAY, SETTINGS).lateFee).toBeNull();
    expect(expirationStatus(addDays(TODAY, -1), TODAY, SETTINGS).lateFee).toBe("$300.00");
    expect(expirationStatus(addDays(TODAY, -1), TODAY, { ...SETTINGS, late_fee_amount: "450.5" }).lateFee).toBe("$450.50");
    expect(expirationStatus(addDays(TODAY, -1), TODAY, { ...SETTINGS, late_fee_amount: 0 }).lateFee).toBe("$0.00");
  });

  it("is driven by the settings row, not by numbers in the function (other numbers move the boundaries)", () => {
    const other = { heads_up_days: 200, window_days: 100, due_days: 50, escalate_days: 20, late_fee_amount: 125 };
    const at = (n) => expirationStatus(addDays(TODAY, n), TODAY, other).level;
    expect(at(200)).toBe(L.HEADS_UP);
    expect(at(201)).toBe(L.OK);
    expect(at(100)).toBe(L.WINDOW_OPEN);
    expect(at(101)).toBe(L.HEADS_UP);
    expect(at(50)).toBe(L.DUE_NOW);
    expect(at(51)).toBe(L.WINDOW_OPEN);
    expect(expirationStatus(addDays(TODAY, -2), TODAY, other).lateFee).toBe("$125.00");
  });

  it("no date, or settings not loaded, never guesses a colour", () => {
    expect(expirationStatus(null, TODAY, SETTINGS).level).toBe(L.NO_DATE);
    expect(expirationStatus("", TODAY, SETTINGS).level).toBe(L.NO_DATE);
    expect(expirationStatus("not-a-date", TODAY, SETTINGS).level).toBe(L.NO_DATE);
    for (const bad of [null, undefined, {}, { heads_up_days: 180 }, { ...SETTINGS, due_days: 0 }, { ...SETTINGS, window_days: "x" }]) {
      const s = expirationStatus(addDays(TODAY, 10), TODAY, bad);
      expect(s.level, JSON.stringify(bad)).toBe(L.NO_SETTINGS);
      expect(s.tone).toBe("");
      expect(s.daysLeft).toBe(10);
    }
    expect(settingsReady(SETTINGS)).toBe(true);
  });

  it("holds no threshold or fee of its own: the code contains none of 180 / 90 / 60 / 30 / 300", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../adminCertificates.js"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const fn = src.slice(src.indexOf("export function expirationStatus"), src.indexOf("export function daysLeftText"));
    expect(fn.length).toBeGreaterThan(200);
    expect(fn).not.toMatch(/\b(180|90|60|30|300)\b/);
  });
});

describe("calendar-day maths (no UTC slice, no DST drift)", () => {
  it("month, year and leap boundaries", () => {
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2); // leap year
    expect(daysBetween("2027-02-28", "2027-03-01")).toBe(1);
    expect(daysBetween("2026-03-07", "2026-03-09")).toBe(2); // spans the March DST change
    expect(daysBetween("2026-11-01", "2026-10-31")).toBe(-1);
    expect(daysBetween("2026-12-12", "garbage")).toBeNull();
  });
  it("plain wording and money", () => {
    expect(daysLeftText(0)).toBe("Today");
    expect(daysLeftText(1)).toBe("1 day left");
    expect(daysLeftText(12)).toBe("12 days left");
    expect(daysLeftText(-1)).toBe("1 day past");
    expect(daysLeftText(-9)).toBe("9 days past");
    expect(daysLeftText(null)).toBe("—");
    expect(formatFee(300)).toBe("$300.00");
    expect(formatFee("12")).toBe("$12.00");
    expect(formatFee(null)).toBeNull();
    expect(formatFee("")).toBeNull();
  });
});

// Fake people only.
const PERSONS = [
  { id: "p1", legal_name: "Testperson Alpha", display_name: "Alpha", active: true, user_profile_id: "u1", staff_id: "s1" },
  { id: "p2", legal_name: "Testperson Bravo", display_name: null, active: true, user_profile_id: null, staff_id: null },
  { id: "p3", legal_name: "Testperson Charlie", display_name: "Charlie", active: true, user_profile_id: null, staff_id: null },
  { id: "p4", legal_name: "Testperson Delta", display_name: null, active: true, user_profile_id: null, staff_id: null },
  { id: "p5", legal_name: "Testperson Echo", display_name: null, active: false, user_profile_id: null, staff_id: null },
  { id: "p6", legal_name: "Testperson Applicant", display_name: null, active: true, user_profile_id: null, staff_id: null },
];
const CERTS = [
  { id: "c1", person_id: "p1", stage: "active", expiration_date: addDays(TODAY, 10), created_at: "2026-01-01" },
  { id: "c2", person_id: "p2", stage: "expired", expiration_date: addDays(TODAY, -30), created_at: "2026-01-02" },
  { id: "c3", person_id: "p3", stage: "renewal_window", expiration_date: addDays(TODAY, 200), created_at: "2026-01-03" },
  { id: "c4", person_id: "p4", stage: "training", expiration_date: null, created_at: "2026-01-04" },
  { id: "c5", person_id: "p5", stage: "active", expiration_date: addDays(TODAY, 5), created_at: "2026-01-05" },
  { id: "c6", person_id: "p1", stage: "active", expiration_date: addDays(TODAY, 400), created_at: "2026-01-06" },
  { id: "c7", person_id: "p2", stage: "expired", expiration_date: addDays(TODAY, -5), created_at: "2026-01-07" },
];
const FACILITIES = [{ id: "f1", name: "Fixture Home One" }, { id: "f2", name: "Fixture Home Two" }];
const HOMES = [{ id: "h1", certificate_id: "c1", facility_id: "f2" }, { id: "h2", certificate_id: "c1", facility_id: "f1" }];

const rows = () => buildPeopleRows({ persons: PERSONS, certificates: CERTS, homes: HOMES, facilities: FACILITIES, today: TODAY, settings: SETTINGS });

describe("people list rows", () => {
  it("one row per person, picking the most urgent certificate and counting the rest", () => {
    const r = rows();
    expect(r).toHaveLength(PERSONS.length);
    const p1 = r.find((x) => x.person.id === "p1");
    expect(p1.certificate.id).toBe("c1"); // +10 beats +400
    expect(p1.extraCertificates).toBe(1);
    expect(r.find((x) => x.person.id === "p2").certificate.id).toBe("c2"); // -30 is more urgent than -5
    expect(pickPrimaryCertificate([], TODAY)).toBeNull();
  });
  it("homes covered are names, sorted; login flag follows user_profile_id; a person with no certificate has stage 'none'", () => {
    const r = rows();
    const p1 = r.find((x) => x.person.id === "p1");
    expect(p1.homeNames).toEqual(["Fixture Home One", "Fixture Home Two"]);
    expect(p1.hasLogin).toBe(true);
    expect(r.find((x) => x.person.id === "p2").hasLogin).toBe(false);
    expect(r.find((x) => x.person.id === "p6").stage).toBe(NO_CERTIFICATE);
    expect(r.find((x) => x.person.id === "p6").status.level).toBe(L.NO_DATE);
  });
  it("sorts most urgent first: most overdue, then soonest, then undated, ties by legal name", () => {
    const names = sortRowsByUrgency(rows()).map((x) => x.person.legal_name);
    expect(names).toEqual([
      "Testperson Bravo",     // -30
      "Testperson Echo",      // +5 (inactive, still in the raw sort)
      "Testperson Alpha",     // +10
      "Testperson Charlie",   // +200
      "Testperson Applicant", // undated, by name
      "Testperson Delta",
    ]);
  });
  it("stage filter, 'none', and inactive people hidden unless asked for", () => {
    const sorted = sortRowsByUrgency(rows());
    expect(filterRows(sorted, {}).map((x) => x.person.id)).not.toContain("p5");
    expect(filterRows(sorted, { includeInactive: true }).map((x) => x.person.id)).toContain("p5");
    expect(filterRows(sorted, { stage: "expired" }).map((x) => x.person.id)).toEqual(["p2"]);
    expect(filterRows(sorted, { stage: NO_CERTIFICATE }).map((x) => x.person.id)).toEqual(["p6"]);
    expect(filterRows(sorted, { stage: "active" }).map((x) => x.person.id)).toEqual(["p1"]);
  });
});

describe("check memo line", () => {
  it("is '<certificate number> / DOB <date of birth>'", () => {
    expect(checkMemoLine("RCFE-0000", "1970-02-03")).toEqual({ text: "RCFE-0000 / DOB 02/03/1970", missing: [] });
    expect(checkMemoLine("  X1  ", "2000-12-31").text).toBe("X1 / DOB 12/31/2000");
  });
  it("is not built until both are on file, and says which is missing", () => {
    expect(checkMemoLine("", "1970-02-03")).toEqual({ text: null, missing: ["certificate number"] });
    expect(checkMemoLine("A1", null)).toEqual({ text: null, missing: ["date of birth"] });
    expect(checkMemoLine(null, "")).toEqual({ text: null, missing: ["certificate number", "date of birth"] });
    expect(formatDob("garbage")).toBe("");
  });
});

describe("packet checklist", () => {
  it("has exactly the decided item keys, in order", () => {
    expect(PACKET_LISTS.new.items.map((i) => i.key)).toEqual([
      "congratulatory_letter_copy", "extension_letter_copy", "lic_9214_filled", "ictp_certificate", "lic_508", "lic_9163_copy", "fee_check",
    ]);
    expect(PACKET_LISTS.renewal.items.map((i) => i.key)).toEqual([
      "lic_9214_renewal", "forty_hours_proof", "cultural_competency_if_needed", "fee_check", "double_hours_if_expired",
    ]);
  });
  it("fee_check is in both lists but stored as two different rows (one row per certificate + item_key)", () => {
    const stored = ["new", "renewal"].flatMap((l) => PACKET_LISTS[l].items.map((i) => packetStorageKey(l, i.key)));
    expect(new Set(stored).size).toBe(stored.length);
    expect(packetStorageKey("new", "fee_check")).not.toBe(packetStorageKey("renewal", "fee_check"));
    const rowsIn = [{ item_key: "new:fee_check", done: true }];
    expect(packetState(rowsIn, "new").fee_check).toBe(true);
    expect(packetState(rowsIn, "renewal").fee_check).toBe(false); // ticking one never ticks the other
  });
  it("writes only what changed, and stamps done_at only when ticking", () => {
    const rowsIn = [{ item_key: "new:lic_508", done: true }];
    const wanted = { ...packetState(rowsIn, "new"), fee_check: true, lic_508: false };
    const changes = packetChanges(rowsIn, "new", wanted, "2026-12-12T20:00:00.000Z");
    expect(changes).toEqual([
      { item_key: "new:lic_508", done: false, done_at: null },
      { item_key: "new:fee_check", done: true, done_at: "2026-12-12T20:00:00.000Z" },
    ].sort((a, b) => PACKET_LISTS.new.items.findIndex((i) => packetStorageKey("new", i.key) === a.item_key) - PACKET_LISTS.new.items.findIndex((i) => packetStorageKey("new", i.key) === b.item_key)));
    expect(packetChanges(rowsIn, "new", packetState(rowsIn, "new"), "x")).toEqual([]);
  });
});

describe("sessions are Pacific time", () => {
  it("reads a typed time as Pacific whatever the machine's zone, in winter (PST) and summer (PDT)", () => {
    expect(inputToSession("2026-12-15T09:00")).toBe("2026-12-15T17:00:00.000Z");
    expect(inputToSession("2026-07-15T09:00")).toBe("2026-07-15T16:00:00.000Z");
    expect(inputToSession("")).toBeNull();
    expect(inputToSession("junk")).toBeNull();
  });
  it("round-trips across both daylight-saving changes", () => {
    for (const v of ["2026-03-08T09:30", "2026-03-08T01:30", "2026-11-01T00:30", "2026-11-01T09:30", "2026-12-31T23:59", "2027-01-01T00:00"]) {
      expect(sessionToInput(inputToSession(v)), v).toBe(v);
    }
  });
  it("shows Pacific wall time with PT", () => {
    expect(formatSessionTime("2026-12-15T17:00:00.000Z")).toBe("Tue, Dec 15, 2026, 9:00 AM PT");
    expect(formatSessionTime("2026-07-15T16:00:00.000Z")).toBe("Wed, Jul 15, 2026, 9:00 AM PT");
    expect(formatSessionTime("nope")).toBe("—");
  });
  it("upcoming = booked and starting from now to 14 days out", () => {
    const now = Date.parse("2026-12-12T20:00:00.000Z");
    const at = (d, h = 0) => new Date(now + d * 86_400_000 + h * 3_600_000).toISOString();
    const s = (id, start_at, status = "booked") => ({ id, start_at, status });
    const list = [s("past", at(0, -1)), s("soon", at(0, 2)), s("d13", at(13)), s("d14", at(14)), s("d15", at(15)), s("cancelled", at(2), "cancelled"), s("done", at(3), "done"), s("moved", at(4), "moved")];
    expect(upcomingSessions(list, now).map((x) => x.id)).toEqual(["soon", "d13", "d14"]);
  });
});

describe("validation and small helpers", () => {
  it("person: only the legal name is required", () => {
    expect(validatePerson({ legal_name: "  " })).toHaveProperty("legal_name");
    expect(validatePerson({ legal_name: "Testperson Name" })).toEqual({});
    expect(validatePerson({ legal_name: "A", contact_email: "bad" })).toHaveProperty("contact_email");
    expect(validatePerson({ legal_name: "A", contact_email: "a@b.co", dob: "1970-01-01" })).toEqual({});
    expect(validatePerson({ legal_name: "A", dob: "01/01/1970" })).toHaveProperty("dob");
  });
  it("certificate: stage from the fixed list, expiration after issued", () => {
    expect(STAGE_VALUES).toEqual(STAGES.map((s) => s.value));
    expect(STAGE_VALUES).toHaveLength(10);
    expect(validateCertificate({ stage: "nope" })).toHaveProperty("stage");
    expect(validateCertificate({ stage: "active", issued_date: "2026-01-01", expiration_date: "2026-01-01" })).toHaveProperty("expiration_date");
    expect(validateCertificate({ stage: "active", issued_date: "2026-01-01", expiration_date: "2028-01-01" })).toEqual({});
    expect(stageLabel("exam_passed_mailing_docs")).toMatch(/Exam passed/);
  });
  it("session: needs a certificate, a kind and a Pacific date and time", () => {
    expect(Object.keys(validateSession({}))).toEqual(["certificate_id", "kind", "start_local"]);
    expect(validateSession({ certificate_id: "c1", kind: "exam_attempt_2", start_local: "2026-12-15T09:00" })).toEqual({});
  });
  it("settings: whole positive days in order heads-up >= window >= due >= escalate; fee >= 0", () => {
    expect(validateSettings({ heads_up_days: "180", window_days: "90", due_days: "60", escalate_days: "30", late_fee_amount: "300" })).toEqual({});
    expect(validateSettings({ heads_up_days: "80", window_days: "90", due_days: "60", escalate_days: "30", late_fee_amount: "300" })).toHaveProperty("window_days");
    expect(validateSettings({ heads_up_days: "180", window_days: "50", due_days: "60", escalate_days: "30", late_fee_amount: "300" })).toHaveProperty("due_days");
    expect(validateSettings({ heads_up_days: "180", window_days: "90", due_days: "60", escalate_days: "70", late_fee_amount: "300" })).toHaveProperty("escalate_days");
    expect(validateSettings({ heads_up_days: "1.5", window_days: "90", due_days: "60", escalate_days: "30", late_fee_amount: "300" })).toHaveProperty("heads_up_days");
    expect(validateSettings({ heads_up_days: "180", window_days: "90", due_days: "60", escalate_days: "30", late_fee_amount: "-1" })).toHaveProperty("late_fee_amount");
    expect(validateSettings({ heads_up_days: "180", window_days: "90", due_days: "60", escalate_days: "30", late_fee_amount: "" })).toHaveProperty("late_fee_amount");
  });
  it("a login is offered only when its email matches and it is not already linked", () => {
    const profiles = [{ id: "u1", email: "Fixture.One@Example.test" }, { id: "u2", email: "other@example.test" }];
    expect(loginMatchForStaff("fixture.one@example.test", profiles)?.id).toBe("u1");
    expect(loginMatchForStaff("  FIXTURE.ONE@example.test ", profiles)?.id).toBe("u1");
    expect(loginMatchForStaff("fixture.one@example.test", profiles, ["u1"])).toBeNull();
    expect(loginMatchForStaff("nobody@example.test", profiles)).toBeNull();
    expect(loginMatchForStaff("", profiles)).toBeNull();
  });
  it("administrator on record shows the legal name, with the everyday name when it differs", () => {
    expect(onRecordLabel({ legal_name: "Testperson Alpha", display_name: "Alpha" })).toBe("Testperson Alpha (Alpha)");
    expect(onRecordLabel({ legal_name: "Testperson Alpha", display_name: "testperson alpha" })).toBe("Testperson Alpha");
    expect(onRecordLabel({ legal_name: "Testperson Alpha", display_name: null })).toBe("Testperson Alpha");
    expect(onRecordLabel(undefined)).toBe("");
  });
  it("aka names and blank-to-null", () => {
    expect(parseAkaInput("Al, al ,\nBo,, ")).toEqual(["Al", "Bo"]);
    expect(akaToInput(["Al", "Bo"])).toBe("Al, Bo");
    expect(blankToNull("  ")).toBeNull();
    expect(blankToNull(" x ")).toBe("x");
    expect(blankToNull(false)).toBe(false);
  });
});
