// Overseer calendar (migration 20261223093700): the pure rules behind /my-calendar.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import {
  CALENDAR_PATH, CALENDAR_LEADERSHIP_ROLES, CALENDAR_ROLES, canViewOverseerCalendar, calendarSwitch, calendarOpenFor,
  addDays, weekStart, rangeFor, stepAnchor, titleFor, workWeek, daysOf, itemsByDate, itemSlot, layoutTimed, gridHours,
  pacificInstant, pacificTime, formatTime, itemTag, TAGS, connectedRecords, validateEntry, entrySaveArgs, formFromEntry,
  suggestedTitle, visitNoteText, visitNoteType, homeText, canCheckIn, ENTRY_KINDS, LOCATION_TYPES, defaultLocationType,
  locationText, mapsUrl, responseLabel, invitedIds, taskPlanNote, itemStyle, calendarGroupOf, EXEC_VIEWS, BLOCK_REASONS, blockOutProblem,
} from "@/lib/overseerCalendar";
import { canAccess, NOTE_TYPE_MATRIX } from "@/lib/permissions";
import { OVERSEER_ROUTE_ALLOW_LIST } from "@/lib/overseerAccess";

const MIGRATION = fs.readFileSync("supabase/migrations/20261223093700_overseer_calendar.sql", "utf8");
// Round 2 (Kristine's feedback, 2026-12-23): kinds, places, invites, task plans.
// Groups and block-outs (owner decision 2026-12-24): placement, office, executive views, "Block out".
const GROUPS = fs.readFileSync("supabase/migrations/20261225031500_calendar_groups_and_blocks.sql", "utf8");
const ROUND2 = fs.readFileSync("supabase/migrations/20261224180700_calendar_locations_invites_task_plans.sql", "utf8");

describe("who may open the calendar", () => {
  it("is the overseer, placement, office and the four leadership roles, the same list the database's seat check uses", () => {
    const seat = GROUPS.match(/function public\.calendar__is_seat[\s\S]*?in \(([^)]*)\)/)[1];
    const sqlRoles = [...seat.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(sqlRoles).toEqual([...CALENDAR_ROLES].sort());
    expect(CALENDAR_LEADERSHIP_ROLES).toEqual(["executive_director", "app_manager", "home_director", "compliance_manager"]);
  });
  it("canAccess opens /my-calendar for exactly those roles", () => {
    for (const r of CALENDAR_ROLES) expect(canAccess(r, "user", CALENDAR_PATH, [], [])).toBe(true);
    for (const r of ["caregiver", "it_department", "home_admin", "care_home_staff"]) {
      expect(canViewOverseerCalendar(r)).toBe(false);
      expect(canAccess(r, "user", CALENDAR_PATH, [], [])).toBe(false);
    }
  });
  it("is on the overseer's route allow-list (the phone tab is checked in overseerPhoneShell.dom.test.jsx)", () => {
    expect(OVERSEER_ROUTE_ALLOW_LIST).toContain(CALENDAR_PATH);
  });
});

describe("the page switch (page_open.calendar)", () => {
  const ov = "home_overseer";
  it("reads only true / \"true\" as on and \"test\" as test", () => {
    expect(calendarSwitch({ "page_open.calendar": "true" })).toBe("on");
    expect(calendarSwitch({ "page_open.calendar": true })).toBe("on");
    expect(calendarSwitch({ "page_open.calendar": "test" })).toBe("test");
    expect(calendarSwitch({ "page_open.calendar": "false" })).toBe("off");
    expect(calendarSwitch({})).toBe("off");
    expect(calendarSwitch(null)).toBe("off");
  });
  it("opens for an overseer only when on, or test for the test login; leadership always; others never", () => {
    expect(calendarOpenFor({ role: ov, rules: { "page_open.calendar": "false" } })).toBe(false);
    expect(calendarOpenFor({ role: ov, rules: { "page_open.calendar": "true" } })).toBe(true);
    expect(calendarOpenFor({ role: ov, rules: { "page_open.calendar": "test" }, user: { exclude_from_task_assignment: false } })).toBe(false);
    expect(calendarOpenFor({ role: ov, rules: { "page_open.calendar": "test" }, user: { exclude_from_task_assignment: true } })).toBe(true);
    expect(calendarOpenFor({ role: "executive_director", rules: {} })).toBe(true);
    expect(calendarOpenFor({ role: "caregiver", rules: { "page_open.calendar": "true" } })).toBe(false);
  });
  it("ships off in the migration and is never overwritten on re-apply", () => {
    expect(MIGRATION).toMatch(/'page_open\.calendar'[\s\S]{0,80}'"false"'[\s\S]{0,200}on conflict[\s\S]{0,20}do nothing/i);
  });
});

describe("dates and views", () => {
  it("weeks run Monday to Sunday", () => {
    expect(weekStart("2026-12-22")).toBe("2026-12-21");
    expect(weekStart("2026-12-27")).toBe("2026-12-21");
    expect(rangeFor("week", "2026-12-22")).toEqual({ from: "2026-12-21", to: "2026-12-27" });
    expect(workWeek("2026-12-24")).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]);
  });
  it("month covers whole weeks and fits the 62-day read limit", () => {
    for (const m of ["2026-02-10", "2026-03-15", "2026-08-01", "2027-01-31", "2028-02-29"]) {
      const { from, to } = rangeFor("month", m);
      const n = daysOf(from, to).length;
      expect(n % 7).toBe(0);
      expect(n).toBeLessThanOrEqual(42);
    }
  });
  it("steps a day, a week or a month, across the year end", () => {
    expect(stepAnchor("day", "2026-12-31", 1)).toBe("2027-01-01");
    expect(stepAnchor("week", "2026-12-28", 1)).toBe("2027-01-04");
    expect(stepAnchor("month", "2026-12-22", 1)).toBe("2027-01-01");
    expect(stepAnchor("month", "2026-03-31", -1)).toBe("2026-02-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });
  it("titles read like Google's", () => {
    expect(titleFor("day", "2026-12-22")).toBe("Tuesday, Dec 22, 2026");
    expect(titleFor("week", "2026-12-22")).toBe("Dec 21 – 27, 2026");
    expect(titleFor("week", "2026-12-31")).toBe("Dec 28 – Jan 3, 2027");
    expect(titleFor("month", "2026-12-22")).toBe("December 2026");
  });
});

describe("Pacific time", () => {
  it("turns a Pacific wall-clock time into the right instant, both sides of daylight saving", () => {
    expect(pacificInstant("2026-12-22", "09:00")).toBe("2026-12-22T17:00:00.000Z");
    expect(pacificInstant("2026-07-01", "09:00")).toBe("2026-07-01T16:00:00.000Z");
    expect(pacificInstant("2026-03-08", "03:30")).toBe("2026-03-08T10:30:00.000Z");
    expect(pacificInstant("2026-11-01", "12:00")).toBe("2026-11-01T20:00:00.000Z");
    expect(pacificTime("2026-12-22T17:00:00Z")).toBe("09:00");
    expect(pacificTime("2026-07-01T23:15:00Z")).toBe("16:15");
    expect(formatTime("13:05")).toBe("1:05 PM");
    expect(formatTime("00:00")).toBe("12:00 AM");
  });
});

describe("placing items", () => {
  const a = { id: "a", date: "2026-12-22", starts_at: "2026-12-22T17:00:00Z", ends_at: "2026-12-22T18:30:00Z", title: "A" };
  const b = { id: "b", date: "2026-12-22", starts_at: "2026-12-22T17:30:00Z", ends_at: "2026-12-22T18:00:00Z", title: "B" };
  const c = { id: "c", date: "2026-12-22", starts_at: "2026-12-22T19:00:00Z", ends_at: "2026-12-22T20:00:00Z", title: "C" };
  it("puts overlapping items side by side and the next one back to full width", () => {
    const laid = layoutTimed([a, b, c]);
    const byId = Object.fromEntries(laid.map((x) => [x.item.id, x]));
    expect(byId.a.cols).toBe(2); expect(byId.b.cols).toBe(2); expect(byId.a.col).not.toBe(byId.b.col);
    expect(byId.c.cols).toBe(1);
    expect(byId.a.start).toBe(9 * 60); expect(byId.a.end).toBe(10 * 60 + 30);
  });
  it("widens the grid for an early start and keeps 7 AM to 7 PM otherwise", () => {
    expect(gridHours([a])).toEqual({ first: 7, last: 19 });
    expect(gridHours([{ date: "2026-12-22", time: "05:30", end_time: "06:00" }]).first).toBe(5);
  });
  it("treats all-day items as all day, and spreads a multi-day one over its days", () => {
    expect(itemSlot({ all_day: true }).timed).toBe(false);
    const by = itemsByDate([{ id: "off", date: "2026-12-20", end_date: "2026-12-23", all_day: true, title: "Out" }], "2026-12-21", "2026-12-27");
    expect(by["2026-12-21"]).toHaveLength(1); expect(by["2026-12-23"]).toHaveLength(1); expect(by["2026-12-24"]).toHaveLength(0);
  });
});

describe("tags and the Connected CRM records panel", () => {
  it("tags like Kristine's mockup", () => {
    expect(itemTag({ source: "walkthrough" })).toBe(TAGS.AUTO);
    expect(itemTag({ source: "duty", state: "done" })).toBe(TAGS.AUTO);
    expect(itemTag({ source: "duty", state: "due" })).toBe(TAGS.REMINDER);
    expect(itemTag({ source: "entry" })).toBe(TAGS.MANUAL);
    expect(itemTag({ source: "entry", added_by_leadership: true })).toBe(TAGS.ASSIGNED);
    expect(itemTag({ source: "task" })).toBe(TAGS.ASSIGNED);
    expect(itemTag({ source: "birthday" })).toBe(TAGS.REMINDER);
  });
  it("a walkthrough links the walkthrough, photos, minutes and the home's history", () => {
    const r = connectedRecords({
      source: "walkthrough", status: "submitted", link: "/x", arrival_photo: true, departure_photo: false, minutes: 80,
      allowed_minutes: 90, home: { facility_id: "f1", home_number: "12", home_name: "Oak" },
    });
    expect(r.map((x) => x.key)).toEqual(["wt", "photo", "min", "home"]);
    expect(r.find((x) => x.key === "home").to).toBe("/care-home?facility_id=f1");
  });
  it("an activity links the resident, the note, the follow-up task and the home", () => {
    const r = connectedRecords({
      source: "entry", resident_id: "r1", resident_name: "Sally Smith", resident_note_id: "n1",
      followup: { task_id: "t1", title: "Call", due_date: "2026-12-29" }, home: { facility_id: "f1", home_number: "12" },
    });
    expect(r.map((x) => x.to)).toEqual(["/residents/r1", "/residents/r1?tab=notes", "/tasks?task=t1", "/care-home?facility_id=f1"]);
  });
  it("home names drop the #NN prefix", () => {
    expect(homeText({ facility_id: "f", home_number: "12", home_name: "#12 Oak House" })).toBe("Home #12 Oak House");
  });
});

describe("the Add activity form", () => {
  const ok = { kind: "resident_visit", title: "Visit Sally", facilityId: "f", residentId: "r", date: "2026-12-22", start: "09:00", end: "10:00", notes: "" };
  it("uses the same rules as calendar_entry_save", () => {
    expect(validateEntry(ok)).toBeNull();
    expect(validateEntry({ ...ok, end: "09:00" })).toMatch(/end time/);
    expect(validateEntry({ ...ok, residentId: "" })).toMatch(/resident/);
    expect(validateEntry({ ...ok, facilityId: "" })).toMatch(/home/);
    expect(validateEntry({ ...ok, kind: "nope" })).toMatch(/kind/);
    expect(validateEntry({ ...ok, title: " " })).toMatch(/title/);
    const kinds = [...ROUND2.match(/calendar_entry_kind_check\s+check \(kind in \(([^)]*)\)/)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(ENTRY_KINDS.map((k) => k.id).sort()).toEqual(kinds);
  });
  it("sends Pacific instants and round-trips through Change", () => {
    const args = entrySaveArgs(ok, { people: null });
    expect(args.p_starts_at).toBe("2026-12-22T17:00:00.000Z");
    expect(args.p_ends_at).toBe("2026-12-22T18:00:00.000Z");
    const back = formFromEntry({ kind: ok.kind, title: ok.title, home: { facility_id: "f" }, resident_id: "r", date: ok.date, starts_at: args.p_starts_at, ends_at: args.p_ends_at });
    expect(back.start).toBe("09:00"); expect(back.end).toBe("10:00"); expect(back.facilityId).toBe("f");
  });
  it("suggests a title and the resident note words", () => {
    expect(suggestedTitle("resident_visit", "Sally Smith")).toBe("Visit Sally Smith");
    expect(suggestedTitle("meeting")).toBe("Meeting");
    expect(visitNoteText({ who: "Kristine Griffis", residentName: "Sally Smith", date: "2026-12-21", start: "09:00" }))
      .toBe("Kristine Griffis is scheduled to visit Sally on Monday, Dec 21 at 9:00 AM.");
  });
  it("writes the note as a care note for an overseer, and only a type the seat may write", () => {
    expect(visitNoteType(NOTE_TYPE_MATRIX.home_overseer)).toBe("care");
    expect(visitNoteType(NOTE_TYPE_MATRIX.executive_director)).toBe("care");
    expect(visitNoteType(undefined)).toBeNull();
  });
  it("offers check-in only on the day, for her own activity, until she checks out", () => {
    const e = { source: "entry", can_check_in: true, date: "2026-12-22" };
    expect(canCheckIn(e, "2026-12-22")).toBe(true);
    expect(canCheckIn(e, "2026-12-23")).toBe(false);
    expect(canCheckIn({ ...e, checked_out_at: "x" }, "2026-12-22")).toBe(false);
    expect(canCheckIn({ ...e, source: "task" }, "2026-12-22")).toBe(false);
  });
});

// The "test" switch reads user.exclude_from_task_assignment, so the signed-in user object must carry it (2026-12-23: it did not,
// and "test" would have opened the calendar for nobody).
import { readFileSync } from "node:fs";
describe("calendar test mode reaches the test login", () => {
  it("auth.me() puts exclude_from_task_assignment on the user", () => {
    const src = readFileSync(new URL("../../api/base44Client.js", import.meta.url), "utf8");
    expect(src).toMatch(/exclude_from_task_assignment:\s*profile\.exclude_from_task_assignment === true/);
  });
  it("the test-mode migration only moves the switch from \"false\" to \"test\"", () => {
    const sql = readFileSync(new URL("../../../supabase/migrations/20261224013700_overseer_calendar_test_mode.sql", import.meta.url), "utf8");
    expect(sql).toMatch(/set value = '"test"'::jsonb/);
    expect(sql).toMatch(/and value = '"false"'::jsonb/);
  });
});

describe("double-booking warning (owner 2026-12-22)", () => {
  const cal = () => import("@/lib/overseerCalendar");
  const at = (date, hhmm) => {
    const [h, m] = hhmm.split(":").map(Number);
    return new Date(Date.UTC(...date.split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))), h + 8, m)).toISOString();
  };
  const entry = (uid, start, end, extra = {}) => ({ id: `entry:${start}:${uid}`, entry_id: extra.entry_id || `e-${start}`, user_id: uid,
    source: "entry", kind: "meeting", title: "Meeting", date: "2026-12-28", starts_at: at("2026-12-28", start), ends_at: at("2026-12-28", end), ...extra });
  it("finds an overlapping activity, walkthrough and day off for the people it is for only", async () => {
    const { findConflicts } = await cal();
    const items = [
      entry("a", "09:30", "10:30"),
      entry("a", "10:00", "11:00"), // touches the end: not an overlap
      entry("b", "09:00", "09:15"),
      { id: "w1", user_id: "b", source: "walkthrough", title: "Walkthrough", date: "2026-12-28", starts_at: at("2026-12-28", "08:00"), ends_at: at("2026-12-28", "09:30") },
      { id: "t1", user_id: "c", source: "time_off", title: "Away", all_day: true, date: "2026-12-27", end_date: "2026-12-29" },
      { id: "k1", user_id: "a", source: "task", title: "Task", all_day: true, date: "2026-12-28" },
      { id: "ap", user_id: "a", source: "appointment", title: "Ride", date: "2026-12-28", time: "09:00", end_time: "10:00" },
      entry("z", "09:00", "10:00"),
    ];
    const found = findConflicts(items, { date: "2026-12-28", start: "09:00", end: "10:00", peopleIds: ["a", "b", "c"] });
    expect(found.map((f) => f.item.id).sort()).toEqual(["entry:09:30:a", "entry:09:00:b", "t1", "w1"].sort());
  });
  it("skips the entry being changed and answers nothing for a bad time", async () => {
    const { findConflicts } = await cal();
    const items = [entry("a", "09:00", "10:00", { entry_id: "same" })];
    expect(findConflicts(items, { date: "2026-12-28", start: "09:00", end: "10:00", peopleIds: ["a"], entryId: "same" })).toEqual([]);
    expect(findConflicts(items, { date: "2026-12-28", start: "10:00", end: "09:00", peopleIds: ["a"] })).toEqual([]);
  });
  it("says You / a name / several names", async () => {
    const { conflictHeading } = await cal();
    const nameOf = (id) => ({ k: "Kristine Griffis", d: "Diana Garcia Lara" })[id];
    expect(conflictHeading([{ userId: "me" }], "me", nameOf)).toBe("You are already scheduled at this time");
    expect(conflictHeading([{ userId: "k" }], "me", nameOf)).toBe("Kristine Griffis is already scheduled at this time");
    expect(conflictHeading([{ userId: "k" }, { userId: "d" }, { userId: "k" }], "me", nameOf)).toBe("Kristine Griffis and Diana Garcia Lara are already scheduled at this time");
  });
  it("the sidebar puts Overseer Calendar directly under Care Homes, and the launch migration turns it on", () => {
    const nav = fs.readFileSync(new URL("../navConfig.js", import.meta.url), "utf8");
    const i = nav.indexOf('label: "Care Homes"'); const j = nav.indexOf('label: "Overseer Calendar"'); const k = nav.indexOf('label: "Room & Board"');
    expect(i).toBeGreaterThan(-1); expect(j).toBeGreaterThan(i); expect(k).toBeGreaterThan(j);
    const sql = fs.readFileSync(new URL("../../../supabase/migrations/20261224043100_overseer_calendar_on.sql", import.meta.url), "utf8");
    expect(sql).toMatch(/set value = '"true"'::jsonb/);
  });
});

describe("sidebar placement per seat (owner 2026-12-22)", () => {
  it("an overseer gets Calendar as its own top-level item after Tasks, with no Facilities section", async () => {
    const { buildNavGroups } = await import("@/lib/navConfig");
    const g = buildNavGroups("home_overseer", "user", [], []);
    const top = g.find((x) => x.label === null).items.map((i) => i.label);
    expect(top.slice(top.indexOf("Tasks"), top.indexOf("Tasks") + 2)).toEqual(["Tasks", "Calendar"]);
    expect(g.some((x) => x.label === "Facilities")).toBe(false);
  });
  it("Leadership keeps it under Facilities, below Care Homes", async () => {
    const { buildNavGroups } = await import("@/lib/navConfig");
    for (const role of ["executive_director", "app_manager"]) {
      const fac = buildNavGroups(role, "user", [], []).find((x) => x.label === "Facilities").items.map((i) => i.label);
      expect(fac.slice(0, 2)).toEqual(["Care Homes", "Calendar"]);
    }
  });
});

describe("round 2: places, Doctor's appointment, Other reason, requests, moving a task", () => {
  it("offers exactly the place types the database allows", () => {
    const sql = ROUND2.match(/location_type in \(([^)]*)\)/)[1];
    const types = [...sql.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(LOCATION_TYPES.map((t) => t.id).sort()).toEqual(types);
  });
  it("checks the reason and the place like the database does", () => {
    const ok = { kind: "meeting", title: "Talk", date: "2026-12-28", start: "09:00", end: "10:00" };
    expect(validateEntry({ ...ok, kind: "other" })).toMatch(/what it is for/);
    expect(validateEntry({ ...ok, kind: "other", otherReason: "Deliveries" })).toBeNull();
    expect(validateEntry({ ...ok, locationType: "hospital" })).toMatch(/name or an address/);
    expect(validateEntry({ ...ok, locationType: "hospital", locationAddress: "9 Hill Rd" })).toBeNull();
    expect(validateEntry({ ...ok, locationType: "care_home", locationFacilityId: "f" })).toBeNull();
    expect(validateEntry({ ...ok, locationType: "moon", locationName: "x" })).toMatch(/where/);
  });
  it("sends the place, the reason and the invites, and reads them back for Change", () => {
    const f = { kind: "other", title: "Deliveries", date: "2026-12-28", start: "09:00", end: "10:00", otherReason: " Dinner ",
      locationType: "care_home", locationFacilityId: "f16", locationName: "ignored", locationAddress: "ignored" };
    const a = entrySaveArgs(f, { invites: ["m"] });
    expect(a).toMatchObject({ p_location_type: "care_home", p_location_facility_id: "f16", p_location_name: null, p_location_address: null,
      p_other_reason: "Dinner", p_invites: ["m"] });
    expect(entrySaveArgs({ ...f, kind: "meeting" }).p_other_reason).toBeNull();
    expect(entrySaveArgs(f).p_invites).toBeNull();
    const back = formFromEntry({ kind: "other", title: "x", date: "2026-12-28", other_reason: "Dinner",
      location: { type: "hospital", name: "Mercy", address: "9 Hill Rd", facility_id: null } });
    expect(back).toMatchObject({ otherReason: "Dinner", locationType: "hospital", locationName: "Mercy", locationAddress: "9 Hill Rd", locationFacilityId: "" });
    // every new argument is a named parameter of the new save
    for (const k of ["p_location_type", "p_location_name", "p_location_address", "p_location_facility_id", "p_other_reason", "p_invites"]) {
      expect(ROUND2).toContain(`${k} `);
      expect(Object.keys(a)).toContain(k);
    }
  });
  it("suggests the usual place and title for a doctor's appointment", () => {
    expect(defaultLocationType("doctor_appointment")).toBe("doctor_office");
    expect(defaultLocationType("resident_visit", "f")).toBe("care_home");
    expect(defaultLocationType("meeting", "f")).toBe("");
    expect(suggestedTitle("doctor_appointment", "Sally Smith")).toBe("Sally Smith: doctor's appointment");
    expect(locationText({ name: "Mercy", address: "9 Hill Rd" })).toBe("Mercy, 9 Hill Rd");
    expect(mapsUrl({ name: "Mercy", address: "9 Hill Rd" })).toBe("https://www.google.com/maps/search/?api=1&query=9%20Hill%20Rd");
    expect(mapsUrl({})).toBeNull();
  });
  it("shows a request as a request until it is answered", () => {
    const req = { source: "entry", kind: "meeting", my_response: "invited" };
    expect(itemTag(req)).toBe(TAGS.REQUEST);
    expect(itemStyle(req).block).toContain("border-dashed");
    expect(itemTag({ ...req, my_response: "accepted" })).toBe(TAGS.MANUAL);
    expect(responseLabel({ invited: true, response: "invited" })).toBe("Waiting for an answer");
    expect(responseLabel({ invited: true, response: "declined" })).toBe("Declined");
    expect(responseLabel({ invited: false, response: "accepted" })).toBe("");
    expect(invitedIds({ people: [{ user_id: "a", invited: true }, { user_id: "b", invited: false }] })).toEqual(["a"]);
  });
  it("moving a task never moves its due date, and says so when it lands after it", () => {
    expect(taskPlanNote("2026-12-23", "2026-12-24")).toMatch(/after the due date/);
    expect(taskPlanNote("2026-12-23", "2026-12-23")).toBe("");
    expect(ROUND2).not.toMatch(/update public\.task set due_date[^;]*calendar_task_plan/);
    expect(ROUND2).toMatch(/calendar_task_plan_set[\s\S]*not_yours/);
  });
});

describe("groups, executive views and block-outs (2026-12-24)", () => {
  it("groups each seat the way the database does", () => {
    const sql = GROUPS.match(/function public\.calendar__group_of[\s\S]*?\$\$;/)[0];
    for (const r of CALENDAR_ROLES) expect(sql).toContain(`'${r}'`);
    expect(calendarGroupOf("home_overseer")).toBe("overseer");
    expect(calendarGroupOf("placement_agent")).toBe("placement");
    for (const r of ["office_manager", "accounting_manager", "resident_services_coordinator"]) expect(calendarGroupOf(r)).toBe("office");
    for (const r of ["executive_director", "app_manager"]) expect(calendarGroupOf(r)).toBe("executive");
    expect(calendarGroupOf("home_director")).toBe("leadership");
    expect(calendarGroupOf("caregiver")).toBe(null);
  });
  it("placement and office open the calendar by role, with no page switch; executives see every group", () => {
    for (const r of ["placement_agent", "office_manager", "accounting_manager", "resident_services_coordinator"]) {
      expect(calendarOpenFor({ role: r, rules: {} })).toBe(true);
      expect(canAccess(r, "user", CALENDAR_PATH, [], [])).toBe(true);
    }
    expect(EXEC_VIEWS.map((v) => v.id)).toEqual(["all", "overseer", "placement", "office"]);
  });
  it("placement and office get Calendar as a top-level item after Tasks", async () => {
    const { buildNavGroups } = await import("@/lib/navConfig");
    for (const r of ["placement_agent", "office_manager"]) {
      const top = buildNavGroups(r, "user", [], []).find((x) => x.label === null).items.map((i) => i.label);
      expect(top).toContain("Calendar");
      expect(top.indexOf("Calendar")).toBe(top.indexOf("Tasks") + 1);
    }
  });
  it("offers exactly the block-out reasons the database allows, and refuses bad forms", () => {
    const sql = GROUPS.match(/reason[^;]*?in \(([^)]*)\)/)[1];
    expect([...sql.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort()).toEqual(BLOCK_REASONS.map((r) => r.id).sort());
    expect(blockOutProblem({ from: "2026-12-28", to: "2026-12-30", reason: "vacation" })).toBe(null);
    expect(blockOutProblem({ from: "2026-12-30", to: "2026-12-28", reason: "sick" })).toMatch(/before/);
    expect(blockOutProblem({ from: "2026-01-01", to: "2027-06-01", reason: "sick" })).toMatch(/year/);
    expect(blockOutProblem({ from: "2026-12-28", to: "2026-12-28", reason: "x" })).toMatch(/reason/);
  });
  it("a block-out is written only through the two functions and has no client grant", () => {
    expect(GROUPS).toMatch(/alter table public\.calendar_block enable row level security/i);
    expect(GROUPS).toMatch(/revoke all on public\.calendar_block from public, anon, authenticated/i);
  });
});
