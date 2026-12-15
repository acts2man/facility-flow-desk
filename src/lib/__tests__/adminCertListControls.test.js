import { describe, it, expect } from "vitest";
import { buildPeopleRows, NO_CERTIFICATE, STAGES } from "@/lib/adminCertificates";
import {
  nextSort, ariaSort, sortByColumn, parseBound, activeFilterCount,
  PEOPLE_COLUMNS, EMPTY_PEOPLE_FILTERS, STAGE_FILTER_OPTIONS, LOGIN_FILTER_OPTIONS,
  peopleSortValue, sortPeopleRows, filterPeopleRows, peopleView,
  SESSION_COLUMNS, EMPTY_SESSION_FILTERS, buildSessionRows, sortSessionRows, filterSessionRows, sessionsView,
} from "@/lib/adminCertListControls";

// Sort and filter rules for the Administrator Certificates People and Sessions lists. Fake people only.
const SETTINGS = { heads_up_days: 180, window_days: 90, due_days: 60, escalate_days: 30, late_fee_amount: 300 };
const TODAY = "2026-12-12";

const PERSONS = [
  { id: "ada", legal_name: "Fixture Ada Zimmer", display_name: "Ada", active: true, user_profile_id: "u1" },
  { id: "bo", legal_name: "fixture bo young", display_name: null, active: true, user_profile_id: null },
  { id: "cy", legal_name: "Fixture Cy Xavier", display_name: "cy", active: true, user_profile_id: "u3" },
  { id: "di", legal_name: "Fixture Di Walker", display_name: "Dee", active: true, user_profile_id: null },
  // No certificate row at all: one active, one inactive (the live shape on 2026-12-12).
  { id: "nocert", legal_name: "Fixture Nocert Active", display_name: null, active: true, user_profile_id: null },
  { id: "gone", legal_name: "Fixture Inactive Nocert", display_name: null, active: false, user_profile_id: null },
];
const CERTS = [
  { id: "c-ada", person_id: "ada", stage: "active", expiration_date: "2027-06-10", created_at: "1" },   // +180
  { id: "c-bo", person_id: "bo", stage: "expired", expiration_date: "2026-11-12", created_at: "2" },    // -30
  { id: "c-cy", person_id: "cy", stage: "renewal_submitted", expiration_date: "2026-12-21", created_at: "3" }, // +9
  { id: "c-di", person_id: "di", stage: "training", expiration_date: null, created_at: "4" },           // no date
];
const FACILITIES = [{ id: "f1", name: "Fixture Home 2" }, { id: "f2", name: "Fixture Home 10" }, { id: "f3", name: "Fixture Oak House" }];
const HOMES = [
  { id: "h1", certificate_id: "c-ada", facility_id: "f2" },
  { id: "h2", certificate_id: "c-bo", facility_id: "f1" },
  { id: "h3", certificate_id: "c-bo", facility_id: "f3" },
];
const rows = () => buildPeopleRows({ persons: PERSONS, certificates: CERTS, homes: HOMES, facilities: FACILITIES, today: TODAY, settings: SETTINGS });
const ids = (list) => list.map((r) => r.person.id);
const active = (list) => list.filter((r) => r.person.active !== false);
const sorted = (column, dir) => ids(sortPeopleRows(active(rows()), { column, dir }));

describe("header click: ascending, then descending, then back to the default order", () => {
  it("cycles through the three steps, and a different column starts at ascending", () => {
    const a = nextSort(null, "expires");
    expect(a).toEqual({ column: "expires", dir: "asc" });
    const d = nextSort(a, "expires");
    expect(d).toEqual({ column: "expires", dir: "desc" });
    expect(nextSort(d, "expires")).toBeNull();
    expect(nextSort(d, "stage")).toEqual({ column: "stage", dir: "asc" });
  });
  it("says which column is sorted, for the arrow and aria-sort", () => {
    expect(ariaSort(null, "expires")).toBe("none");
    expect(ariaSort({ column: "expires", dir: "asc" }, "expires")).toBe("ascending");
    expect(ariaSort({ column: "expires", dir: "desc" }, "expires")).toBe("descending");
    expect(ariaSort({ column: "expires", dir: "desc" }, "stage")).toBe("none");
  });
});

describe("the list starts from PEOPLE, so a person with no certificate row has a row", () => {
  it("builds one row per person, including both people who have no certificate", () => {
    const r = rows();
    expect(r).toHaveLength(PERSONS.length);
    expect(r.find((x) => x.person.id === "nocert").stage).toBe(NO_CERTIFICATE);
    expect(r.find((x) => x.person.id === "nocert").certificate).toBeNull();
    expect(r.find((x) => x.person.id === "gone").stage).toBe(NO_CERTIFICATE);
  });
  it("Show inactive OFF: every active person, the active no-certificate person included; the inactive one is hidden and counted", () => {
    const v = peopleView({ rows: rows(), filters: EMPTY_PEOPLE_FILTERS, sort: null, includeInactive: false });
    expect(ids(v.rows)).toContain("nocert");
    expect(ids(v.rows)).not.toContain("gone");
    expect(v).toMatchObject({ matched: 5, total: 6, inactiveHidden: 1 });
  });
  it("Show inactive ON: everyone, the inactive no-certificate person included", () => {
    const v = peopleView({ rows: rows(), filters: EMPTY_PEOPLE_FILTERS, sort: null, includeInactive: true });
    expect(ids(v.rows)).toContain("gone");
    expect(v).toMatchObject({ matched: 6, total: 6, inactiveHidden: 0 });
  });
  it("with certificates but NO people there are no rows (rows are never built from certificates)", () => {
    expect(buildPeopleRows({ persons: [], certificates: CERTS, homes: HOMES, facilities: FACILITIES, today: TODAY, settings: SETTINGS })).toEqual([]);
  });
});

describe("people: default order and sorting by every column", () => {
  it("no sort chosen = most urgent first (overdue, soonest, later, then no date by legal name)", () => {
    expect(ids(sortPeopleRows(active(rows()), null))).toEqual(["bo", "cy", "ada", "di", "nocert"]);
  });
  it("legal name: by letter, ignoring case", () => {
    expect(sorted("legalName", "asc")).toEqual(["ada", "bo", "cy", "di", "nocert"]);
    expect(sorted("legalName", "desc")).toEqual(["nocert", "di", "cy", "bo", "ada"]);
  });
  it("everyday name: by letter ignoring case; people with none are last BOTH ways, in urgency order", () => {
    expect(sorted("everydayName", "asc")).toEqual(["ada", "cy", "di", "bo", "nocert"]);
    expect(sorted("everydayName", "desc")).toEqual(["di", "cy", "ada", "bo", "nocert"]);
  });
  it("stage: in the order of the stage list (not by letter), 'No certificate yet' after every stage", () => {
    // training < active < renewal_submitted < expired < none
    expect(sorted("stage", "asc")).toEqual(["di", "ada", "cy", "bo", "nocert"]);
    expect(sorted("stage", "desc")).toEqual(["nocert", "bo", "cy", "ada", "di"]);
    expect(STAGE_FILTER_OPTIONS.map((o) => o.value)).toEqual(["all", ...STAGES.map((s) => s.value), NO_CERTIFICATE]);
  });
  it("expires: dates compare as numbers; no date is last BOTH ways", () => {
    expect(sorted("expires", "asc")).toEqual(["bo", "cy", "ada", "di", "nocert"]);
    expect(sorted("expires", "desc")).toEqual(["ada", "cy", "bo", "di", "nocert"]);
  });
  it("days left: numbers, not text (-30 < 9 < 180); no date is last BOTH ways", () => {
    expect(sorted("daysLeft", "asc")).toEqual(["bo", "cy", "ada", "di", "nocert"]);
    expect(sorted("daysLeft", "desc")).toEqual(["ada", "cy", "bo", "di", "nocert"]);
    // As text, "180" would sort before "9". It must not.
    const r = rows();
    expect(peopleSortValue(r.find((x) => x.person.id === "ada"), "daysLeft")).toBe(180);
    expect(peopleSortValue(r.find((x) => x.person.id === "cy"), "daysLeft")).toBe(9);
    expect(typeof peopleSortValue(r.find((x) => x.person.id === "bo"), "expires")).toBe("number");
    expect(peopleSortValue(r.find((x) => x.person.id === "di"), "expires")).toBeNull();
  });
  it("homes covered: by the names shown ('Home 2' before 'Home 10'); no homes last BOTH ways", () => {
    expect(sorted("homes", "asc")).toEqual(["bo", "ada", "cy", "di", "nocert"]);
    expect(sorted("homes", "desc")).toEqual(["ada", "bo", "cy", "di", "nocert"]);
  });
  it("CRM login: No before Yes ascending, Yes first descending; ties stay in urgency order", () => {
    expect(sorted("login", "asc")).toEqual(["bo", "di", "nocert", "cy", "ada"]);
    expect(sorted("login", "desc")).toEqual(["cy", "ada", "bo", "di", "nocert"]);
  });
  it("every column on the screen has a sort value and a filter", () => {
    expect(PEOPLE_COLUMNS.map((c) => c.id)).toEqual(["legalName", "everydayName", "stage", "expires", "daysLeft", "homes", "login"]);
    const filterKeysByColumn = { legalName: ["legalName"], everydayName: ["everydayName"], stage: ["stage"], expires: ["expiresFrom", "expiresTo"], daysLeft: ["daysMin", "daysMax"], homes: ["homes"], login: ["login"] };
    expect(Object.keys(EMPTY_PEOPLE_FILTERS).sort()).toEqual(Object.values(filterKeysByColumn).flat().sort());
  });
  it("does not change the list it is given", () => {
    const input = active(rows());
    const before = ids(input);
    sortPeopleRows(input, { column: "legalName", dir: "desc" });
    expect(ids(input)).toEqual(before);
  });
});

describe("people: a filter for every column", () => {
  const filtered = (filters, includeInactive = false) => ids(filterPeopleRows(rows(), { ...EMPTY_PEOPLE_FILTERS, ...filters }, { includeInactive })).sort();

  it("no filters: every active person", () => {
    expect(filtered({})).toEqual(["ada", "bo", "cy", "di", "nocert"]);
  });
  it("legal name and everyday name: text anywhere in the name, ignoring case and outer spaces", () => {
    expect(filtered({ legalName: "  YOUNG " })).toEqual(["bo"]);
    expect(filtered({ legalName: "fixture" })).toEqual(["ada", "bo", "cy", "di", "nocert"]);
    expect(filtered({ everydayName: "d" })).toEqual(["ada", "di"]);
    expect(filtered({ everydayName: "zzz" })).toEqual([]);
  });
  it("stage: one stage, or the people with no certificate", () => {
    expect(filtered({ stage: "expired" })).toEqual(["bo"]);
    expect(filtered({ stage: NO_CERTIFICATE })).toEqual(["nocert"]);
    expect(filtered({ stage: NO_CERTIFICATE }, true)).toEqual(["gone", "nocert"]);
  });
  it("expires from / to: inclusive at both ends; people with no date never match a range", () => {
    expect(filtered({ expiresFrom: "2026-12-21" })).toEqual(["ada", "cy"]);
    expect(filtered({ expiresTo: "2026-12-21" })).toEqual(["bo", "cy"]);
    expect(filtered({ expiresFrom: "2026-11-12", expiresTo: "2026-12-21" })).toEqual(["bo", "cy"]);
    expect(filtered({ expiresFrom: "2026-12-22", expiresTo: "2027-06-09" })).toEqual([]);
  });
  it("days left min / max: inclusive, minus numbers for past dates; no date never matches; junk in the box filters nothing", () => {
    expect(filtered({ daysMin: "9" })).toEqual(["ada", "cy"]);
    expect(filtered({ daysMax: "9" })).toEqual(["bo", "cy"]);
    expect(filtered({ daysMin: "-30", daysMax: "-30" })).toEqual(["bo"]);
    expect(filtered({ daysMin: "abc" })).toEqual(["ada", "bo", "cy", "di", "nocert"]);
    expect(parseBound("")).toBeNull();
    expect(parseBound(" -12 ")).toBe(-12);
    expect(parseBound("1.5")).toBeNull();
  });
  it("homes covered: text anywhere in any home name", () => {
    expect(filtered({ homes: "oak" })).toEqual(["bo"]);
    expect(filtered({ homes: "home" })).toEqual(["ada", "bo"]);
  });
  it("CRM login: Yes / No", () => {
    expect(filtered({ login: "yes" })).toEqual(["ada", "cy"]);
    expect(filtered({ login: "no" })).toEqual(["bo", "di", "nocert"]);
    expect(LOGIN_FILTER_OPTIONS.map((o) => o.label)).toEqual(["All", "Yes", "No"]);
  });
  it("filters combine (all must match), and the count is 'matched of everyone'", () => {
    expect(filtered({ login: "no", homes: "home" })).toEqual(["bo"]);
    const v = peopleView({ rows: rows(), filters: { ...EMPTY_PEOPLE_FILTERS, login: "no" }, sort: { column: "legalName", dir: "desc" }, includeInactive: true });
    expect(ids(v.rows)).toEqual(["nocert", "gone", "di", "bo"]);
    expect(v).toMatchObject({ matched: 4, total: 6, inactiveHidden: 0 });
  });
  it("counts the filters in use, for the Filters button and Clear filters", () => {
    expect(activeFilterCount(EMPTY_PEOPLE_FILTERS, EMPTY_PEOPLE_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...EMPTY_PEOPLE_FILTERS, stage: "expired", daysMin: "3" }, EMPTY_PEOPLE_FILTERS)).toBe(2);
  });
});

// Sessions. 2026-12-15 17:00Z is 9:00 AM Pacific; 2026-12-16 07:30Z is 11:30 PM Pacific on the 15th.
const SESSIONS = [
  { id: "s1", certificate_id: "c-ada", kind: "exam_attempt_2", title: "Fixture retake", location: "Fixture City", start_at: "2026-12-15T17:00:00Z", status: "booked" },
  { id: "s2", certificate_id: "c-bo", kind: "training_class", title: null, location: null, start_at: "2026-12-16T07:30:00Z", status: "done" },
  { id: "s3", certificate_id: "c-cy", kind: "exam_attempt_1", title: "Fixture exam", location: null, start_at: "2027-01-20T18:00:00Z", status: "cancelled" },
  { id: "s4", certificate_id: "c-di", kind: "training_class", title: "Fixture class", location: null, start_at: "not a date", status: "moved" },
];
const NAME = { "c-ada": "Fixture Ada Zimmer", "c-bo": "fixture bo young", "c-cy": "Fixture Cy Xavier", "c-di": "Fixture Di Walker" };
const labelFor = (s) => NAME[s.certificate_id];
const sids = (list) => list.map((r) => r.session.id);
const sessionRows = () => buildSessionRows(SESSIONS, labelFor);
const ssorted = (column, dir) => sids(sortSessionRows(sessionRows(), { column, dir }));
const sfiltered = (filters) => sids(filterSessionRows(sessionRows(), { ...EMPTY_SESSION_FILTERS, ...filters })).sort();

describe("sessions: sorting and filtering", () => {
  it("has the five columns: when, kind, person, title / location, status", () => {
    expect(SESSION_COLUMNS.map((c) => c.id)).toEqual(["date", "kind", "person", "title", "status"]);
  });
  it("no sort chosen = newest first; a session whose time cannot be read is last", () => {
    expect(sids(sortSessionRows(sessionRows(), null))).toEqual(["s3", "s2", "s1", "s4"]);
  });
  it("date sorts by the instant, as a number; unreadable time last BOTH ways", () => {
    expect(ssorted("date", "asc")).toEqual(["s1", "s2", "s3", "s4"]);
    expect(ssorted("date", "desc")).toEqual(["s3", "s2", "s1", "s4"]);
  });
  it("kind and status sort in the order of their lists; person and title by letter with blanks last", () => {
    expect(ssorted("kind", "asc")).toEqual(["s2", "s4", "s3", "s1"]);       // training (newest first within), exam 1, exam 2
    expect(ssorted("status", "asc")).toEqual(["s1", "s2", "s4", "s3"]);     // booked, done, moved, cancelled
    expect(ssorted("person", "asc")).toEqual(["s1", "s2", "s3", "s4"]);
    expect(ssorted("person", "desc")).toEqual(["s4", "s3", "s2", "s1"]);
    expect(ssorted("title", "asc")).toEqual(["s4", "s3", "s1", "s2"]);      // class, exam, retake · city, then none
    expect(ssorted("title", "desc")).toEqual(["s1", "s3", "s4", "s2"]);
  });
  it("filters: kind, status, person text, title / location text", () => {
    expect(sfiltered({ kind: "training_class" })).toEqual(["s2", "s4"]);
    expect(sfiltered({ status: "booked" })).toEqual(["s1"]);
    expect(sfiltered({ person: "YOUNG" })).toEqual(["s2"]);
    expect(sfiltered({ title: "city" })).toEqual(["s1"]);
    expect(sfiltered({ title: "fixture", kind: "exam_attempt_1" })).toEqual(["s3"]);
  });
  it("date from / to uses the PACIFIC calendar day, inclusive (11:30 PM Pacific on the 15th is the 15th, not the UTC 16th)", () => {
    expect(sessionRows().find((r) => r.session.id === "s2").startDate).toBe("2026-12-15");
    expect(sfiltered({ dateFrom: "2026-12-15", dateTo: "2026-12-15" })).toEqual(["s1", "s2"]);
    expect(sfiltered({ dateFrom: "2026-12-16" })).toEqual(["s3"]);
    expect(sfiltered({ dateTo: "2026-12-14" })).toEqual([]);
  });
  it("the count is 'matched of all sessions'", () => {
    const v = sessionsView({ sessions: SESSIONS, labelFor, filters: { ...EMPTY_SESSION_FILTERS, kind: "training_class" }, sort: null });
    expect(v).toMatchObject({ matched: 2, total: 4 });
    expect(sids(v.rows)).toEqual(["s2", "s4"]);
  });
});

describe("sortByColumn keeps ties in the order it was given", () => {
  it("is stable", () => {
    const list = [{ k: "b", v: 1 }, { k: "a", v: 1 }, { k: "c", v: 0 }];
    expect(sortByColumn(list, { column: "v", dir: "asc" }, (r) => r.v).map((r) => r.k)).toEqual(["c", "b", "a"]);
    expect(sortByColumn(list, { column: "v", dir: "desc" }, (r) => r.v).map((r) => r.k)).toEqual(["b", "a", "c"]);
    expect(sortByColumn(list, null, (r) => r.v)).toEqual(list);
  });
});
