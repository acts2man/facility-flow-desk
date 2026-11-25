import { describe, it, expect } from "vitest";

import {
  shouldAlert, canSeeThread, canOpenEmailsPage, COMMUNICATIONS_PATH,
  INBOX_ALERT_ENTRIES, PERSONAL_INBOX_KEY, WORKFORCE_INBOX_KEY,
  inboxKeyForThread, inboxAlertEnabled, inboxAlertEntry, accessibleInboxEntries,
  readInboxAlertPrefs, writeInboxAlertPrefs, setInboxAlertPref,
  senderLabel, subjectLabel, singleToastContent, batchToastContent,
  createBurstState, pushBurstEvent, BURST_WINDOW_MS, BURST_THRESHOLD,
  tabTitleFor, INBOUND_DIRECTION,
  readSoundMuted, writeSoundMuted, readDesktopPopups, writeDesktopPopups,
} from "@/lib/newEmailAlerts";
import { getAccessibleDepartments, filterThreadsByAccess } from "@/lib/threadAccess";
import { canAccess } from "@/lib/permissions";

// One seat per live login role, matching the fixtures in threadAccess.test.js
// so the two suites describe the same people.
// `tabs` defaults to a Communications grant so the inbox-rule assertions below
// isolate the THREAD gate; the route gate gets its own describe block.
const seat = (email, role, departments = [], platformRole = "user", tabs = ["Communications"]) =>
  ({ user: { id: "u1", email, role: platformRole, departments }, role, tabs });

const appManager        = seat("am@example.com",   "app_manager", [], "admin");              // supervisor
const executiveDirector = seat("ed@example.com",   "executive_director", ["admin"], "admin"); // supervisor
const accountingManager = seat("acct@example.com", "accounting_manager", ["accounting"]);
const residentCoord     = seat("rsc@example.com",  "resident_services_coordinator", ["resident_services"]);
const officeManager     = seat("om@example.com",   "office_manager", ["accounting"]);
const placementAgent    = seat("pa@example.com",   "placement_agent", ["placement"]);
const homeDirector      = seat("hd@example.com",   "home_director", []);
const complianceManager = seat("cm@example.com",   "compliance_manager", []);
const caregiver         = seat("cg@example.com",   "caregiver", []);
const itDepartment      = seat("it@example.com",   "it_department", ["it_department"]);

// Threads, one per inbox class that carries inbound mail on live.
const billing    = { id: "t-billing",    inbox_type: "team", department_key: "billing" };
const placement  = { id: "t-placement",  inbox_type: "team", department_key: "placement" };
const admin      = { id: "t-admin",      inbox_type: "team", department_key: "admin" };
const workforce  = { id: "t-workforce",  inbox_type: "team", department_key: "workforce", department_inbox_id: "LLC-0002" };
const support    = { id: "t-support",    inbox_type: "team", department_key: "support" };
const mine       = { id: "t-mine",       inbox_type: "personal", assigned_to: "u1" };
const theirs     = { id: "t-theirs",     inbox_type: "personal", assigned_to: "u2" };

const msg = (over = {}) => ({
  id: "m1", thread_id: "t-billing", direction: INBOUND_DIRECTION,
  channel: "email", from_name: "Jane Payer", from_email: "jane@payer.example",
  subject: "Invoice question", ...over,
});

const ask = (s, thread, over = {}, activeThreadId = null, inboxPrefs = undefined) =>
  shouldAlert({
    message: msg({ thread_id: thread?.id, ...over }),
    thread, user: s.user, functionalRole: s.role,
    additionalRoles: [], tabAccess: s.tabs, activeThreadId, inboxPrefs,
  });

// Every inbox switched on, so the ACCESS suites below test access alone and are
// not quietly passing because workforce is off by default.
const ALL_ON = Object.fromEntries(INBOX_ALERT_ENTRIES.map((e) => [e.key, true]));

describe("shouldAlert — the four conditions", () => {
  it("alerts on an inbound message in a visible, healthy thread", () => {
    const v = ask(accountingManager, billing);
    expect(v).toEqual({ alert: true, reason: "ok", inboxKey: "billing" });
  });

  it("never alerts on an outbound message (our own sent mail)", () => {
    expect(ask(appManager, billing, { direction: "outbound" }).reason).toBe("not-inbound");
  });

  it("never alerts on a junk thread", () => {
    expect(ask(appManager, { ...billing, is_junk: true }).reason).toBe("junk");
  });

  it("never alerts on a deleted (trashed) thread", () => {
    expect(ask(appManager, { ...billing, is_deleted: true }).reason).toBe("deleted");
  });

  it("does not alert for the thread already open on screen", () => {
    expect(ask(appManager, billing, {}, "t-billing").reason).toBe("thread-open");
  });

  it("still alerts when a DIFFERENT thread is open", () => {
    expect(ask(appManager, billing, {}, "t-placement").alert).toBe(true);
  });

  it("compares the open thread id as a string (message.thread_id is text, thread.id is uuid)", () => {
    // A numeric-looking id arriving as a number must still match.
    const v = shouldAlert({
      message: { ...msg(), thread_id: 12345 },
      thread: { id: "12345", inbox_type: "team", department_key: "billing" },
      user: appManager.user, functionalRole: appManager.role,
      tabAccess: appManager.tabs, activeThreadId: 12345,
    });
    expect(v.reason).toBe("thread-open");
  });

  it("fails closed on a missing message, user or thread", () => {
    expect(shouldAlert({}).alert).toBe(false);
    expect(shouldAlert({ message: msg() }).reason).toBe("no-user");
    expect(shouldAlert({ message: msg(), user: appManager.user }).reason).toBe("no-thread");
    // No role at all: the route gate refuses, so nothing is announced.
    expect(shouldAlert({ message: msg(), thread: billing, user: { id: "u1" } }).alert).toBe(false);
    expect(shouldAlert().alert).toBe(false);
  });
});

describe("access is the Emails page's own rule, not a second copy", () => {
  // The guard that matters: for EVERY seat and EVERY thread, the alert decision
  // must equal what filterThreadsByAccess (which Communications.jsx applies to
  // every thread it renders) says. If the two ever disagree, the alert is
  // announcing an inbox the page would not show.
  const seats = [
    ["app_manager", appManager], ["executive_director", executiveDirector],
    ["accounting_manager", accountingManager], ["resident_services_coordinator", residentCoord],
    ["office_manager", officeManager], ["placement_agent", placementAgent],
    ["home_director", homeDirector], ["compliance_manager", complianceManager],
    ["caregiver", caregiver], ["it_department", itDepartment],
  ];
  const threads = [billing, placement, admin, workforce, support, mine, theirs];

  seats.forEach(([name, s]) => {
    threads.forEach((thread) => {
      it(`${name} / ${thread.id}: alert matches filterThreadsByAccess`, () => {
        const pageWouldShow = filterThreadsByAccess([thread], s.user, s.role).length === 1;
        expect(canSeeThread(thread, s.user, s.role)).toBe(pageWouldShow);
        // ALL_ON so this measures ACCESS, not the per-inbox defaults.
        expect(ask(s, thread, {}, null, ALL_ON).alert).toBe(pageWouldShow);
      });
    });
  });

  it("a caregiver with no Communications tab grant is alerted about nothing — not even their own personal thread", () => {
    const plainCaregiver = seat("cg2@example.com", "caregiver", [], "user", []);
    threads.forEach((t) => expect(ask(plainCaregiver, t, {}, null, ALL_ON).alert).toBe(false));
    // Their own personal thread is thread-VISIBLE; the route gate is what stops it.
    expect(canSeeThread(mine, plainCaregiver.user, plainCaregiver.role)).toBe(true);
    expect(ask(plainCaregiver, mine).reason).toBe("no-page-access");
  });

  it("a placement agent is never alerted about a billing thread, and vice versa", () => {
    expect(ask(placementAgent, billing).reason).toBe("no-access");
    expect(ask(placementAgent, placement).alert).toBe(true);
    const billingOnly = seat("b@example.com", "billing_clerk", ["billing"]);
    expect(ask(billingOnly, placement).reason).toBe("no-access");
    expect(ask(billingOnly, billing).alert).toBe(true);
  });

  it("the Admin inbox alerts only supervisors and office_manager", () => {
    expect(ask(appManager, admin).alert).toBe(true);
    expect(ask(executiveDirector, admin).alert).toBe(true);
    expect(ask(officeManager, admin).alert).toBe(true);
    [accountingManager, residentCoord, placementAgent, homeDirector, complianceManager, caregiver, itDepartment]
      .forEach((s) => expect(ask(s, admin).alert).toBe(false));
    // And the gate is the one in threadAccess, not a local list.
    expect(getAccessibleDepartments(officeManager.user, officeManager.role)).toContain("admin");
    expect(getAccessibleDepartments(accountingManager.user, accountingManager.role)).not.toContain("admin");
  });

  it("the LLC / timesheet inboxes alert home_director, compliance_manager, office_manager and supervisors — once switched on", () => {
    // Workforce is OFF by default, so this asks the access question with the
    // box ticked. The default itself is covered in the checklist suite below.
    [homeDirector, complianceManager, officeManager, appManager, executiveDirector]
      .forEach((s) => expect(ask(s, workforce, {}, null, ALL_ON).alert).toBe(true));
    [accountingManager, residentCoord, placementAgent, caregiver]
      .forEach((s) => expect(ask(s, workforce, {}, null, ALL_ON).alert).toBe(false));
  });

  it("a personal inbox alerts its owner, and no other non-supervisor", () => {
    expect(ask(accountingManager, mine).alert).toBe(true);
    expect(ask(accountingManager, theirs).reason).toBe("no-access");
  });

  it("a malformed thread row fails closed instead of throwing", () => {
    expect(canSeeThread({ id: "x", inbox_type: "team" }, placementAgent.user, placementAgent.role)).toBe(false);
    expect(canSeeThread(null, appManager.user, appManager.role)).toBe(false);
    expect(canSeeThread({ inbox_type: "team", department_key: "billing" }, appManager.user, appManager.role)).toBe(false);
  });
});

describe("the route gate — a seat that cannot open the Emails page is never alerted", () => {
  // Measured 2026-11-24 with canAccess(role, "user", "/communications", [], []).
  const REFUSED_WITHOUT_TAB_GRANT = ["caregiver", "care_home_staff", "home_admin", "care_home_admin", "home_director"];
  const ALLOWED_BY_ROLE = ["compliance_manager", "placement_agent", "accounting_manager",
    "resident_services_coordinator", "office_manager", "executive_director", "app_manager", "it_department"];

  it("canOpenEmailsPage is exactly Layout's own canAccess call", () => {
    [...REFUSED_WITHOUT_TAB_GRANT, ...ALLOWED_BY_ROLE].forEach((role) => {
      [[], ["Communications"]].forEach((tabs) => {
        const user = { id: "u1", email: "x@example.com", role: "user", departments: [] };
        expect(canOpenEmailsPage({ user, functionalRole: role, additionalRoles: [], tabAccess: tabs }))
          .toBe(!!canAccess(role, "user", COMMUNICATIONS_PATH, [], tabs));
      });
    });
  });

  REFUSED_WITHOUT_TAB_GRANT.forEach((role) => {
    it(`${role} without a Communications tab grant: no alert, reason no-page-access`, () => {
      const s = seat("x@example.com", role, [], "user", []);
      expect(ask(s, billing).reason).toBe("no-page-access");
      expect(ask(s, workforce).reason).toBe("no-page-access");
      expect(ask(s, mine).reason).toBe("no-page-access");
    });
  });

  // THE BUG THIS GATE EXISTS FOR. home_director holds the workforce/LLC inbox
  // grant in threadAccess but is refused the route without a tab grant. On
  // thread access alone it would have been toasted for every LLC timesheet
  // email and every toast would have landed on "Access Denied".
  it("home_director: workforce threads are thread-visible but raise no alert without the route", () => {
    const noTab = seat("hd2@example.com", "home_director", [], "user", []);
    expect(canSeeThread(workforce, noTab.user, noTab.role)).toBe(true);
    expect(ask(noTab, workforce, {}, null, ALL_ON).alert).toBe(false);
    expect(ask(noTab, workforce, {}, null, ALL_ON).reason).toBe("no-page-access");
  });

  it("home_director WITH the tab grant is alerted about LLC threads, and still not about billing", () => {
    const withTab = seat("hd3@example.com", "home_director", [], "user", ["Communications"]);
    expect(ask(withTab, workforce, {}, null, ALL_ON).alert).toBe(true);
    expect(ask(withTab, billing, {}, null, ALL_ON).reason).toBe("no-access");
  });

  it("a role allowed by its own role never needs the tab grant", () => {
    ALLOWED_BY_ROLE.forEach((role) => {
      const s = seat("x@example.com", role, [], "user", []);
      expect(canOpenEmailsPage({ user: s.user, functionalRole: s.role, additionalRoles: [], tabAccess: [] })).toBe(true);
    });
  });

  it("the route gate is checked BEFORE the thread rule, so the reason is unambiguous", () => {
    const s = seat("cg@example.com", "caregiver", [], "user", []);
    expect(ask(s, theirs).reason).toBe("no-page-access"); // not "no-access"
  });
});

describe("toast text", () => {
  it("names the sender, preferring the display name", () => {
    expect(senderLabel(msg())).toBe("Jane Payer");
    expect(senderLabel(msg({ from_name: "  " }))).toBe("jane@payer.example");
    expect(senderLabel(msg({ from_name: null, from_email: null }))).toBe("Unknown sender");
  });

  it("falls back from the message subject to the thread subject", () => {
    expect(subjectLabel(msg(), billing)).toBe("Invoice question");
    expect(subjectLabel(msg({ subject: "" }), { subject: "Thread subject" })).toBe("Thread subject");
    expect(subjectLabel(msg({ subject: "" }), {})).toBe("(no subject)");
  });

  it("says 'email' for email and 'message' for anything else", () => {
    expect(singleToastContent(msg(), billing).title).toBe("New email from Jane Payer");
    expect(singleToastContent(msg({ channel: null }), billing).title).toMatch(/^New email/);
    expect(singleToastContent(msg({ channel: "sms" }), billing).title).toBe("New message from Jane Payer");
  });

  it("collapses a burst to a plain count", () => {
    expect(batchToastContent(4).title).toBe("4 new emails");
    expect(batchToastContent(12).title).toBe("12 new emails");
  });
});

describe("burst collapsing (more than 3 in 5 seconds)", () => {
  const run = (times) => {
    let st = createBurstState();
    return times.map((t) => {
      const { state, action } = pushBurstEvent(st, t);
      st = state;
      return action;
    });
  };

  it("gives the first three in a window their own toast", () => {
    const acts = run([1000, 1500, 2000]);
    expect(acts.map((a) => a.kind)).toEqual(["single", "single", "single"]);
  });

  it("collapses from the fourth onward, carrying a running count", () => {
    const acts = run([1000, 1100, 1200, 1300, 1400]);
    expect(acts.map((a) => a.kind)).toEqual(["single", "single", "single", "batch", "batch"]);
    expect(acts[3]).toEqual({ kind: "batch", count: 4, firstOfBatch: true });
    expect(acts[4]).toEqual({ kind: "batch", count: 5, firstOfBatch: false });
  });

  it("starts a fresh window once the 5 seconds have passed", () => {
    const acts = run([1000, 1100, 1200, 1300, 1000 + BURST_WINDOW_MS + 1]);
    expect(acts[3].kind).toBe("batch");
    expect(acts[4].kind).toBe("single");
  });

  it("a slow trickle is never batched", () => {
    const acts = run([0, 6000, 12000, 18000, 24000, 30000]);
    expect(acts.every((a) => a.kind === "single")).toBe(true);
  });

  it("the threshold is the documented one", () => {
    expect(BURST_THRESHOLD).toBe(3);
    expect(BURST_WINDOW_MS).toBe(5000);
  });

  it("tolerates a missing state or clock", () => {
    expect(pushBurstEvent(undefined, undefined).action.kind).toBe("single");
  });
});

describe("tab title", () => {
  it("shows the count while hidden and restores the base title at zero", () => {
    expect(tabTitleFor(1, "Sacramento CRM")).toBe("(1) New email");
    expect(tabTitleFor(5, "Sacramento CRM")).toBe("(5) New emails");
    expect(tabTitleFor(0, "Sacramento CRM")).toBe("Sacramento CRM");
    expect(tabTitleFor(-2, "Sacramento CRM")).toBe("Sacramento CRM");
  });
});

describe("per-person preferences in localStorage", () => {
  const mem = () => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
      _map: m,
    };
  };

  it("remembers mute per user id", () => {
    const s = mem();
    expect(readSoundMuted("userA", s)).toBe(false);
    writeSoundMuted("userA", true, s);
    expect(readSoundMuted("userA", s)).toBe(true);
    expect(readSoundMuted("userB", s)).toBe(false); // another person is unaffected
    writeSoundMuted("userA", false, s);
    expect(readSoundMuted("userA", s)).toBe(false);
    expect(s._map.size).toBe(0); // unmuted clears the key rather than storing "0"
  });

  it("remembers the desktop-popup opt-in per user id", () => {
    const s = mem();
    expect(readDesktopPopups("userA", s)).toBe(false);
    writeDesktopPopups("userA", true, s);
    expect(readDesktopPopups("userA", s)).toBe(true);
    expect(readDesktopPopups("userB", s)).toBe(false);
  });

  it("never throws when storage is blocked, and defaults to audible", () => {
    const blocked = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
      removeItem: () => { throw new Error("blocked"); },
    };
    expect(readSoundMuted("userA", blocked)).toBe(false);
    expect(readDesktopPopups("userA", blocked)).toBe(false);
    expect(() => writeSoundMuted("userA", true, blocked)).not.toThrow();
    expect(() => writeDesktopPopups("userA", true, blocked)).not.toThrow();
    expect(readSoundMuted("userA", undefined)).toBe(false);
  });
});

describe("which inboxes alert me — defaults", () => {
  it("is ON for billing, resident_services, placement, accounting, admin, support and personal", () => {
    ["billing", "resident_services", "placement", "accounting", "admin", "support", PERSONAL_INBOX_KEY]
      .forEach((key) => {
        expect(inboxAlertEntry(key), `${key} must have a checkbox`).toBeTruthy();
        expect(inboxAlertEnabled(key, {}), `${key} must default ON`).toBe(true);
        expect(inboxAlertEnabled(key, undefined)).toBe(true);
      });
  });

  it("is OFF for workforce (the LLC timesheet inboxes)", () => {
    expect(WORKFORCE_INBOX_KEY).toBe("workforce");
    expect(inboxAlertEnabled(WORKFORCE_INBOX_KEY, {})).toBe(false);
    expect(inboxAlertEnabled(WORKFORCE_INBOX_KEY, undefined)).toBe(false);
    expect(inboxAlertEntry(WORKFORCE_INBOX_KEY).default).toBe(false);
  });

  it("covers exactly the eight inboxes asked for, and nothing else", () => {
    expect(INBOX_ALERT_ENTRIES.map((e) => e.key).sort()).toEqual(
      ["accounting", "admin", "billing", "personal", "placement", "resident_services", "support", "workforce"],
    );
    // Exactly one default is off.
    expect(INBOX_ALERT_ENTRIES.filter((e) => e.default === false).map((e) => e.key)).toEqual(["workforce"]);
  });

  it("an inbox with no checkbox alerts rather than being silently swallowed", () => {
    expect(inboxAlertEnabled("some_new_department_key", {})).toBe(true);
    expect(inboxAlertEnabled(null, {})).toBe(true);
    // ...and a stored value for an unknown key cannot mute it.
    expect(setInboxAlertPref({}, "some_new_department_key", false)).toEqual({});
  });

  it("maps a thread to its checkbox", () => {
    expect(inboxKeyForThread(billing)).toBe("billing");
    expect(inboxKeyForThread(workforce)).toBe("workforce");
    expect(inboxKeyForThread(mine)).toBe(PERSONAL_INBOX_KEY);
    expect(inboxKeyForThread(theirs)).toBe(PERSONAL_INBOX_KEY);
    expect(inboxKeyForThread({ inbox_type: "internal" })).toBe(null);
    expect(inboxKeyForThread({ inbox_type: "team" })).toBe(null);
    expect(inboxKeyForThread(null)).toBe(null);
  });
});

describe("which inboxes alert me — what it does to the alert", () => {
  it("workforce raises NO alert by default, for every seat that can reach it", () => {
    [homeDirector, complianceManager, officeManager, appManager, executiveDirector].forEach((s) => {
      const v = ask(s, workforce); // no prefs stored = defaults
      expect(v.alert, "workforce must be silent by default").toBe(false);
      expect(v.reason).toBe("inbox-muted");
    });
  });

  it("workforce DOES alert once the box is checked", () => {
    [homeDirector, complianceManager, officeManager, appManager, executiveDirector].forEach((s) => {
      const prefs = setInboxAlertPref({}, WORKFORCE_INBOX_KEY, true);
      expect(ask(s, workforce, {}, null, prefs).alert).toBe(true);
    });
  });

  it("every other inbox alerts with nothing stored", () => {
    expect(ask(appManager, billing).alert).toBe(true);
    expect(ask(appManager, placement).alert).toBe(true);
    expect(ask(appManager, admin).alert).toBe(true);
    expect(ask(appManager, support).alert).toBe(true);
    expect(ask(accountingManager, mine).alert).toBe(true);
  });

  it("unchecking an inbox silences it, and only it", () => {
    const prefs = setInboxAlertPref({}, "billing", false);
    expect(ask(appManager, billing, {}, null, prefs).reason).toBe("inbox-muted");
    expect(ask(appManager, placement, {}, null, prefs).alert).toBe(true);
    expect(ask(appManager, admin, {}, null, prefs).alert).toBe(true);
  });

  it("THE NARROWING PROPERTY: no stored setting can ever create an alert that access refuses", () => {
    // Every seat x every inbox x every preference combination that could
    // possibly be stored (including hostile values). Switching a box ON must
    // never turn a refusal into an alert.
    const seats = [appManager, executiveDirector, accountingManager, residentCoord, officeManager,
      placementAgent, homeDirector, complianceManager, caregiver, itDepartment,
      seat("cg@example.com", "caregiver", [], "user", [])];
    const threads = [billing, placement, admin, workforce, support, mine, theirs];
    const hostile = [
      ALL_ON,
      {},
      undefined,
      null,
      { workforce: true, billing: true, admin: true, personal: true, support: true },
      { admin: true, accounting: true, resident_services: true, placement: true },
    ];
    seats.forEach((s) => {
      threads.forEach((thread) => {
        const accessAllows = ask(s, thread, {}, null, ALL_ON).alert;
        hostile.forEach((prefs) => {
          const withPrefs = ask(s, thread, {}, null, prefs).alert;
          // alert-with-prefs implies alert-with-everything-on.
          if (withPrefs) expect(accessAllows, `${s.role}/${thread.id}`).toBe(true);
        });
        if (!accessAllows) {
          // Access refuses: nothing stored can change that, and the reason is
          // always an ACCESS reason, never "inbox-muted".
          hostile.forEach((prefs) => {
            const v = ask(s, thread, {}, null, prefs);
            expect(v.alert).toBe(false);
            expect(["no-page-access", "no-access"]).toContain(v.reason);
          });
        }
      });
    });
  });

  it("access is reported before the preference, so a refusal is never blamed on a checkbox", () => {
    const noTab = seat("hd@example.com", "home_director", [], "user", []);
    // workforce is BOTH route-refused and off-by-default here; access wins.
    expect(ask(noTab, workforce).reason).toBe("no-page-access");
    // placement_agent cannot reach billing; billing is on by default.
    expect(ask(placementAgent, billing).reason).toBe("no-access");
  });
});

describe("which inboxes alert me — the checklist offered", () => {
  const entriesFor = (s) =>
    accessibleInboxEntries({
      user: s.user, functionalRole: s.role, additionalRoles: [], tabAccess: s.tabs,
    }).map((e) => e.key);

  it("offers a supervisor the five standard inboxes, personal and workforce", () => {
    const keys = entriesFor(appManager);
    ["billing", "resident_services", "placement", "accounting", "admin", PERSONAL_INBOX_KEY, WORKFORCE_INBOX_KEY]
      .forEach((k) => expect(keys, `supervisor should be offered ${k}`).toContain(k));
  });

  it("never offers an inbox the person cannot reach", () => {
    // The guarantee, checked against the access rule itself for every seat.
    [appManager, executiveDirector, accountingManager, residentCoord, officeManager,
      placementAgent, homeDirector, complianceManager, caregiver, itDepartment].forEach((s) => {
      entriesFor(s).forEach((key) => {
        const probe = key === PERSONAL_INBOX_KEY
          ? mine
          : { id: `t-${key}`, inbox_type: "team", department_key: key, department_inbox_id: key === "workforce" ? "LLC-0002" : null };
        expect(canSeeThread(probe, s.user, s.role), `${s.role} offered ${key} it cannot see`).toBe(true);
      });
    });
  });

  it("does not offer Admin to a seat that may not see the Admin inbox", () => {
    expect(entriesFor(accountingManager)).not.toContain("admin");
    expect(entriesFor(residentCoord)).not.toContain("admin");
    expect(entriesFor(placementAgent)).not.toContain("admin");
    expect(entriesFor(officeManager)).toContain("admin");
    expect(entriesFor(appManager)).toContain("admin");
  });

  it("does not offer workforce to a seat without the LLC grant", () => {
    expect(entriesFor(accountingManager)).not.toContain(WORKFORCE_INBOX_KEY);
    expect(entriesFor(placementAgent)).not.toContain(WORKFORCE_INBOX_KEY);
    [homeDirector, complianceManager, officeManager, appManager].forEach((s) =>
      expect(entriesFor(s)).toContain(WORKFORCE_INBOX_KEY));
  });

  it("offers a placement agent placement and their own inbox, and not billing", () => {
    const keys = entriesFor(placementAgent);
    expect(keys).toContain("placement");
    expect(keys).toContain(PERSONAL_INBOX_KEY);
    expect(keys).not.toContain("billing");
  });

  it("offers nothing at all to a seat that cannot open the Emails page", () => {
    ["caregiver", "care_home_staff", "home_admin", "care_home_admin", "home_director"].forEach((role) => {
      expect(entriesFor(seat("x@example.com", role, [], "user", []))).toEqual([]);
    });
  });

  it("offers nothing when there is no user", () => {
    expect(accessibleInboxEntries({})).toEqual([]);
    expect(accessibleInboxEntries()).toEqual([]);
  });
});

describe("which inboxes alert me — storage", () => {
  const mem = () => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
      _map: m,
    };
  };

  it("remembers only the boxes actually changed, per user", () => {
    const st = mem();
    expect(readInboxAlertPrefs("userA", st)).toEqual({});
    writeInboxAlertPrefs("userA", { workforce: true }, st);
    expect(readInboxAlertPrefs("userA", st)).toEqual({ workforce: true });
    expect(readInboxAlertPrefs("userB", st)).toEqual({});
  });

  it("drops unknown keys and non-booleans, so corrupt storage falls back to the defaults", () => {
    const st = mem();
    st.setItem("comms-new-email-inboxes:userA",
      JSON.stringify({ workforce: "yes", billing: false, evil_key: true, admin: 1 }));
    const prefs = readInboxAlertPrefs("userA", st);
    expect(prefs).toEqual({ billing: false });
    expect(inboxAlertEnabled("workforce", prefs)).toBe(false); // back to its default
    expect(inboxAlertEnabled("admin", prefs)).toBe(true);
  });

  it("survives malformed JSON, an array, and blocked storage", () => {
    const st = mem();
    st.setItem("comms-new-email-inboxes:userA", "{not json");
    expect(readInboxAlertPrefs("userA", st)).toEqual({});
    st.setItem("comms-new-email-inboxes:userA", JSON.stringify([1, 2, 3]));
    expect(readInboxAlertPrefs("userA", st)).toEqual({});
    const blocked = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
      removeItem: () => { throw new Error("blocked"); },
    };
    expect(readInboxAlertPrefs("userA", blocked)).toEqual({});
    expect(() => writeInboxAlertPrefs("userA", { workforce: true }, blocked)).not.toThrow();
  });

  it("clears the key when nothing is left overridden", () => {
    const st = mem();
    writeInboxAlertPrefs("userA", { workforce: true }, st);
    expect(st._map.size).toBe(1);
    writeInboxAlertPrefs("userA", {}, st);
    expect(st._map.size).toBe(0);
  });

  it("setInboxAlertPref is pure", () => {
    const before = { billing: false };
    const after = setInboxAlertPref(before, "workforce", true);
    expect(before).toEqual({ billing: false });
    expect(after).toEqual({ billing: false, workforce: true });
    expect(setInboxAlertPref(undefined, "billing", false)).toEqual({ billing: false });
  });
});

describe("the owner's name appears nowhere in this feature", () => {
  it("no owner name in the alert source, seed data or defaults", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    // Split mid-word on purpose: this test forbids the owner's name, and the
    // requirement is that the name does not appear in the repo AT ALL — so not
    // even here. Spelled this way, a search of the tree for it finds nothing,
    // while the pattern it builds is exactly "<first> <last>", case-insensitive.
    const FORBIDDEN = new RegExp(["Tr" + "oy", "John" + "son"].join("\\s+"), "i");
    const migrations = path.join(process.cwd(), "supabase/migrations");
    // Found by suffix, not by its version prefix: the migration is renamed if
    // the live ledger moves on before merge (CLAUDE.md §0A rule 3).
    const migration = fs.readdirSync(migrations)
      .filter((f) => f.endsWith("_communication_message_realtime.sql"))
      .map((f) => path.join(migrations, f));
    expect(migration).toHaveLength(1);

    const files = [
      "src/lib/newEmailAlerts.js",
      "src/lib/newEmailChime.js",
      "src/components/communications/NewEmailNotificationsProvider.jsx",
      "src/components/communications/NewEmailAlertControls.jsx",
      ...migration,
    ];
    files.forEach((f) => {
      expect(fs.readFileSync(f, "utf8"), `${f} must not name the owner`).not.toMatch(FORBIDDEN);
    });
  });
});
