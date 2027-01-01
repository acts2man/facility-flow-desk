/**
 * MasterCare Long-Term track, PR 2 (the card) — the rules, the Next Best
 * Action branch, and the guards that keep every other lead untouched.
 *
 * The card's markup per state is server-rendered in
 * src/components/__tests__/mcLongTermCard.render.test.jsx. This file covers the
 * pure logic plus the static promises of the PR:
 *   • the API file names only the six RPCs and never touches a table;
 *   • every disabled-button reason matches the rule the migration enforces;
 *   • nextBestAction's output for every non-MC-LT lead is unchanged;
 *   • the card, the chip and the banner are all gated by the SAME flag.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  nextBestAction, MC_LT_STAGE_ACTION, MC_LT_WAITING_ACTION, urgencyKey, compareUrgency, isFocusable,
} from "@/lib/nextBestAction";
import { STAGES, STAGE_VALUES, stageLabel } from "@/lib/mcLongTermStages";
import { isMCLongTermLead, canUseMcLtTrack, MC_LT_TRACK_ROLES, DECISION_KINDS } from "@/lib/mcLongTermTrack";
import {
  readTrackPayload, advanceOption, decisionStates, DECISION_LABELS, navigatorStageReached,
  savedNavigator, wrapTurnaround, calendarDaysBetween, stepperRows, eventHeading,
  explainTrackError, whoWhen, formatPacificStamp, mcLtActionContext,
} from "@/lib/mcLongTermTrackView";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIG_NAV = read("supabase/migrations/20261216080000_mc_lt_navigator_rules.sql");
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1");

const API = read("src/lib/mcLongTermTrackApi.js");
const API_CODE = stripComments(API);
const CARD = read("src/components/leads/MasterCareLongTermCard.jsx");
const CARD_CODE = stripComments(CARD);
const LEAD_DETAIL = stripComments(read("src/pages/LeadDetail.jsx"));
const COCKPIT = stripComments(read("src/components/leads/CockpitHeader.jsx"));
const BANNER = stripComments(read("src/components/leads/NextBestActionBanner.jsx"));
const MIGRATION = read("supabase/migrations/20261118145747_mc_lt_track_foundation.sql");

// THE allow-list of RPCs the client may name. Adding one is a DELIBERATE act:
// the test below fails until the name is added here, so a new door into the
// track cannot appear by accident.
//
//   PR 2 (#1066) shipped six — the lead-page card's reads and writes.
//   PR 3 adds the SEVENTH, mc_lt_track_list: the bulk READ behind the pipeline
//   board and the Work list (migration 20261201040612). It is a read only — it
//   takes no p_dry_run because it writes nothing.
//   The Wrap packet build adds the EIGHTH, mc_lt_record_mc_score: the
//   MasterCare Score check-off (migration 20261215210000), dry run first.
const THE_SEVEN_RPCS = [
  "mc_lt_track_get", "mc_lt_track_start", "mc_lt_track_advance",
  "mc_lt_record_navigator", "mc_lt_log_attempt", "mc_lt_record_decision",
  "mc_lt_track_list", "mc_lt_record_mc_score", "mc_lt_record_anthem_result",
];

// Real alias rows (ids and canonicals read from live 2026-11-18).
const MC_LONG_TERM = { id: "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", alias: "MasterCare Long-Term", canonical: "mastercare_long_term" };
const MC_RECUP = { id: "4ed10c09-bb96-4097-a3a7-c1602e15a875", alias: "MasterCare Recuperative", canonical: "mastercare_recuperative" };
const PRIVATE_FULL = { id: "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", alias: "Private Pay (Full Private Pay)", canonical: "private_pay_full_private_pay" };
const ALIASES = [MC_LONG_TERM, MC_RECUP, PRIVATE_FULL];

const ALL_ROLES = [
  "app_manager", "executive_director", "home_director", "office_manager", "compliance_manager",
  "it_department", "accounting_manager", "resident_services_coordinator",
  "placement_agent", "home_admin", "caregiver", null, undefined, "",
];
const LEAD_STATUSES = [
  "lead", "pre_assessment", "full_assessment", "facility_tour", "decision",
  "placed", "on_hold_recheck", "closed_lost",
];

/** A track at a given stage, with whatever stamps the case needs. */
const trackAt = (stage, extra = {}) => ({
  id: "t-1", lead_id: "l-1", stage, stage_label: stageLabel(stage),
  stage_entered_at: "2026-11-10T18:00:00+00:00", ...extra,
});

describe("the API file is the only door, and it is RPC-only", () => {
  it("names exactly the eight RPCs and no other", () => {
    const called = [...API_CODE.matchAll(/supabase\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
    const viaHelper = [...API_CODE.matchAll(/dryThenReal\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
    const all = new Set([...called, ...viaHelper]);
    expect([...all].sort()).toEqual([...THE_SEVEN_RPCS].sort());
  });

  it("never reads or writes a table, a view or storage", () => {
    expect(API_CODE).not.toMatch(/supabase\s*\.\s*from\s*\(/);
    expect(API_CODE).not.toMatch(/supabase\s*\.\s*storage/);
    expect(API_CODE).not.toMatch(/\bmc_lt_track\b\s*["')]/);     // no table name as a target
    expect(API_CODE).not.toMatch(/\.select\(|\.insert\(|\.update\(|\.upsert\(|\.delete\(/);
  });

  it("the card reaches the database ONLY through that file", () => {
    expect(CARD_CODE).toMatch(/from "@\/lib\/mcLongTermTrackApi"/);
    expect(CARD_CODE).not.toMatch(/supabaseClient/);
    expect(CARD_CODE).not.toMatch(/supabase\./);
    expect(CARD_CODE).not.toMatch(/base44/);
  });

  it("every mutator runs the dry run before the real call", () => {
    // dryThenReal sends p_dry_run true, then false — in that order.
    const helper = API_CODE.slice(API_CODE.indexOf("async function dryThenReal"));
    const body = helper.slice(0, helper.indexOf("\n}"));
    expect(body.indexOf("p_dry_run: true")).toBeGreaterThan(-1);
    expect(body.indexOf("p_dry_run: false")).toBeGreaterThan(body.indexOf("p_dry_run: true"));
    for (const fn of ["mc_lt_track_start", "mc_lt_track_advance", "mc_lt_record_navigator", "mc_lt_log_attempt", "mc_lt_record_decision"]) {
      expect(API_CODE, fn).toContain(`dryThenReal("${fn}"`);
    }
    // The only bare (non-dry-run-first) calls are the two reads and the explicit
    // preview. mc_lt_track_list joins this list in PR 3: it is `stable`, writes
    // nothing and has no p_dry_run to run first.
    const bare = [...API_CODE.matchAll(/supabase\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
    expect([...new Set(bare)].sort()).toEqual([
      "mc_lt_track_advance", "mc_lt_track_get", "mc_lt_track_list",
    ]);
    expect(API_CODE).toMatch(/export async function previewAdvance[\s\S]*?p_dry_run: true/);
  });

  it("the card never writes lead.status or any lead column", () => {
    expect(CARD_CODE).not.toMatch(/lead\.status/);
    expect(CARD_CODE).not.toMatch(/Lead\.update/);
    expect(CARD_CODE).not.toMatch(/status:/);
  });
});

describe("the gate: both halves, and the same flag everywhere", () => {
  it("only a MasterCare Long-Term lead qualifies", () => {
    expect(isMCLongTermLead({ payer_alias_id: MC_LONG_TERM.id }, ALIASES)).toBe(true);
    expect(isMCLongTermLead({ payer_alias_id: MC_RECUP.id }, ALIASES)).toBe(false);
    expect(isMCLongTermLead({ payer_alias_id: PRIVATE_FULL.id }, ALIASES)).toBe(false);
    expect(isMCLongTermLead({ payer_alias_id: null, payer_not_known: true }, ALIASES)).toBe(false);
  });

  it("only the five primary roles qualify", () => {
    const allowed = new Set(MC_LT_TRACK_ROLES);
    for (const r of ALL_ROLES) expect(canUseMcLtTrack(r), String(r)).toBe(allowed.has(r));
  });

  it("LeadDetail computes ONE flag from both halves and passes it to all three surfaces", () => {
    expect(LEAD_DETAIL).toMatch(
      /const mcLtEnabled\s*=\s*\n?\s*needsMcLtTrack\(lead, payerAliases\) && canUseMcLtTrack\(authFunctionalRole\);/,
    );
    expect(LEAD_DETAIL).toMatch(/<MasterCareLongTermCard leadId=\{id\} enabled=\{mcLtEnabled\} preAssessmentDone=\{!!lead\.pre_assessment_completed_at\} \/>/);
    expect(LEAD_DETAIL).toMatch(/mcLtEnabled=\{mcLtEnabled\}/);                 // CockpitHeader
    expect(LEAD_DETAIL).toMatch(/<NextBestActionBanner lead=\{lead\} mcLtEnabled=\{mcLtEnabled\} \/>/);
  });

  it("the chip and the banner default to OFF, so any other caller is unchanged", () => {
    expect(COCKPIT).toMatch(/mcLtEnabled = false/);
    expect(BANNER).toMatch(/mcLtEnabled = false/);
  });

  it("nothing is fetched while the gate is closed", () => {
    const hook = stripComments(read("src/hooks/useMcLtTrack.js"));
    expect(hook).toMatch(/enabled: !!leadId && !!enabled/);
    // the chip and the card share one query key, so one lead = one read
    expect(hook).toMatch(/export const mcLtTrackQueryKey = \(leadId\) => \["mc-lt-track", leadId\]/);
  });

  it("the NAME lookup is gated too — it reads user_profile on every lead page otherwise", () => {
    // Both of the card's reads must take the gate. useUserNamesById selects
    // from user_profile, so an ungated call fires on a Recuperative lead, a
    // private-pay lead and for a role with no access — pages where this card
    // renders nothing at all.
    //
    // A server render cannot prove this (React Query never subscribes under
    // renderToString, so even `enabled: true` fetches nothing there — measured
    // 2026-11-18). These are source assertions; the runtime proof needs a real
    // client mount, which needs a DOM environment the repo does not install.
    const namesHook = stripComments(read("src/hooks/useUserNamesById.js"));
    expect(namesHook).toMatch(/export function useUserNamesById\(enabled = false\)/);
    expect(namesHook).toMatch(/enabled: !!enabled/);
    expect(CARD_CODE).toMatch(/useUserNamesById\(enabled\)/);
    expect(CARD_CODE).not.toMatch(/useUserNamesById\(\s*\)/);
  });

  it("LeadDetail's old StageActions switch is left exactly as it was", () => {
    // PR 2 adds no third stage-action switch and does not touch the dead
    // legacy branches ('new', 'pre_assess_scheduled', ...). They are listed in
    // the PR body instead.
    for (const legacy of ["pre_assess_scheduled", "pre_assess_complete", "in_person_scheduled", "in_person_complete", "decision_pending"]) {
      expect(LEAD_DETAIL, legacy).toContain(`s === "${legacy}"`);
    }
    expect(CARD_CODE).not.toMatch(/StageActions/);
  });
});

describe("stage moves mirror mc_lt_track_advance", () => {
  it("offers exactly one forward step, and nothing at the end", () => {
    expect(advanceOption(trackAt("verify_eligibility"))).toMatchObject({ toStage: "referral_packet", allowed: true });
    expect(advanceOption(trackAt("referral_packet"))).toMatchObject({ toStage: "wrap_packet", allowed: true });
    expect(advanceOption(trackAt("approved"))).toBeNull();
    expect(advanceOption(null)).toBeNull();
  });

  it("Approved is blocked until the approval is recorded, with a reason", () => {
    const blocked = advanceOption(trackAt("wrap_packet", { wrap_submitted_at: "2026-11-12T19:00:00Z" }));
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toMatch(/Record the Wrap packet approval first/);
    const ok = advanceOption(trackAt("wrap_packet", {
      wrap_submitted_at: "2026-11-12T19:00:00Z", wrap_approved_at: "2026-11-14T19:00:00Z",
    }));
    expect(ok.allowed).toBe(true);
    expect(ok.reason).toBeNull();
  });

  it("the database enforces the same rule (so the button is courtesy only)", () => {
    const fn = MIGRATION.slice(MIGRATION.indexOf("function public.mc_lt_track_advance"));
    expect(fn).toMatch(/p_to_stage = 'approved' and v_t\.wrap_approved_at is null/);
    expect(fn).toMatch(/if v_to <> v_from \+ 1 then/);
  });

  it("the button label names the next stage", () => {
    expect(advanceOption(trackAt("verify_eligibility")).label).toBe("Move to Submit Referral Packet");
    expect(advanceOption(trackAt("wrap_packet", { wrap_approved_at: "x" })).label).toBe("Move to Approved");
  });
});

describe("decisions: either seat may record, order enforced", () => {
  it("offers the three kinds the RPC accepts, and only those", () => {
    expect(Object.keys(DECISION_LABELS).sort()).toEqual([...DECISION_KINDS].sort());
    const fn = MIGRATION.slice(MIGRATION.indexOf("function public.mc_lt_record_decision"));
    const sqlKinds = /p_kind not in \(([^)]*)\)/.exec(fn)[1].split(",").map((x) => x.trim().replace(/'/g, ""));
    expect(sqlKinds.sort()).toEqual(Object.keys(DECISION_LABELS).sort());
  });

  it("referral accepted waits for the packet to have been sent", () => {
    const [referral] = decisionStates(trackAt("referral_packet"));
    expect(referral.allowed).toBe(false);
    expect(referral.reason).toMatch(/Move the track past Submit Referral Packet first/);
    const sent = decisionStates(trackAt("wrap_packet", { referral_sent_at: "2026-11-11T19:00:00Z" }))[0];
    expect(sent.allowed).toBe(true);
  });

  it("wrap submitted is offered only at the Wrap stage", () => {
    const at = (stage) => decisionStates(trackAt(stage, { referral_sent_at: "x" })).find((d) => d.kind === "wrap_submitted");
    expect(at("wrap_packet").allowed).toBe(true);
    expect(at("verify_eligibility").allowed).toBe(false);
    expect(at("verify_eligibility").reason).toMatch(/Verify Anthem Eligibility/);
    expect(at("referral_packet").reason).toMatch(/Submit Referral Packet/);
  });

  it("wrap approved waits for wrap submitted", () => {
    const find = (t) => decisionStates(t).find((d) => d.kind === "wrap_approved");
    expect(find(trackAt("wrap_packet")).allowed).toBe(false);
    expect(find(trackAt("wrap_packet")).reason).toBe("Record the Wrap packet as submitted first.");
    // Troy 2026-12-15: the Navigator must be entered before the approval (migration 20261216080000).
    const noNav = find(trackAt("wrap_packet", { wrap_submitted_at: "2026-11-12T19:00:00Z" }));
    expect(noNav.allowed).toBe(false);
    expect(noNav.reason).toMatch(/Navigator/);
    expect(MIG_NAV).toContain("Enter the MasterCare Navigator before recording the Wrap approval.");
    expect(find(trackAt("wrap_packet", { wrap_submitted_at: "2026-11-12T19:00:00Z",
                                          navigator_known_at: "2026-11-13T19:00:00Z" })).allowed).toBe(true);
  });

  it("an already-recorded decision shows who and when instead of a button", () => {
    const names = new Map([["u-rsc", "Sophia Castro"]]);
    const d = decisionStates(trackAt("approved", {
      referral_sent_at: "x",
      wrap_submitted_at: "2026-11-12T19:00:00Z",
      wrap_approved_at: "2026-11-14T22:30:00Z", wrap_approved_by: "u-rsc",
    })).find((x) => x.kind === "wrap_approved");
    expect(d.allowed).toBe(false);
    expect(d.reason).toBeNull();
    expect(whoWhen(d.recordedBy, d.recordedAt, names)).toMatch(/^Sophia Castro on Nov 14, 2026/);
  });

  it("an unknown actor reads as a person, never a raw uuid", () => {
    const id = "7c46209b-2489-4f63-a2eb-8dacb8e0f1a0";
    const text = whoWhen(id, "2026-11-14T22:30:00Z", new Map());
    expect(text).toMatch(/^a team member on /);
    expect(text).not.toContain(id);
  });
});

describe("the navigator", () => {
  it("is asked for only from the Wrap stage on", () => {
    expect(navigatorStageReached(trackAt("verify_eligibility"))).toBe(false);
    expect(navigatorStageReached(trackAt("referral_packet"))).toBe(false);
    expect(navigatorStageReached(trackAt("wrap_packet"))).toBe(true);
    expect(navigatorStageReached(trackAt("approved"))).toBe(true);
  });

  it("reads back name, phone and email, or nothing at all", () => {
    expect(savedNavigator(trackAt("wrap_packet"))).toBeNull();
    expect(savedNavigator(trackAt("wrap_packet", { navigator_name: "   " }))).toBeNull();
    expect(savedNavigator(trackAt("wrap_packet", {
      navigator_name: "Pat Navigator", navigator_phone: "(916) 555-1234",
      navigator_email: "pat@mastercareplan.com", navigator_known_at: "2026-11-13T18:00:00Z",
    }))).toMatchObject({ name: "Pat Navigator", phone: "(916) 555-1234", email: "pat@mastercareplan.com" });
  });

  it("the database agrees the name is required and the stage is the Wrap stage", () => {
    const fn = MIGRATION.slice(MIGRATION.indexOf("function public.mc_lt_record_navigator"));
    expect(fn).toMatch(/The Navigator''s name is required/);
    expect(fn).toMatch(/v_t\.stage not in \('wrap_packet', 'approved'\)/);
  });
});

describe("submitted-to-approved, in Pacific calendar days", () => {
  it("counts the days once the approval lands", () => {
    const t = wrapTurnaround(trackAt("approved", {
      wrap_submitted_at: "2026-11-12T19:00:00Z", wrap_approved_at: "2026-11-17T19:00:00Z",
    }));
    expect(t).toMatchObject({ submittedOn: "2026-11-12", approvedOn: "2026-11-17", days: 5, pending: false });
  });

  it("counts the wait so far while it is still out", () => {
    const t = wrapTurnaround(
      trackAt("wrap_packet", { wrap_submitted_at: "2026-11-12T19:00:00Z" }),
      new Date("2026-11-15T19:00:00Z"),
    );
    expect(t).toMatchObject({ approvedOn: null, days: 3, pending: true });
  });

  it("is null before the packet went out", () => {
    expect(wrapTurnaround(trackAt("wrap_packet"))).toBeNull();
  });

  it("uses the PACIFIC day, not the UTC one", () => {
    // 2026-11-13 01:00 UTC is still Nov 12 in California. A UTC slice would
    // call this 1 day; the Pacific dates make it 0.
    const t = wrapTurnaround(trackAt("approved", {
      wrap_submitted_at: "2026-11-12T19:00:00Z",  // Nov 12, 11:00 PT
      wrap_approved_at: "2026-11-13T01:00:00Z",   // still Nov 12, 17:00 PT
    }));
    expect(t.submittedOn).toBe("2026-11-12");
    expect(t.approvedOn).toBe("2026-11-12");
    expect(t.days).toBe(0);
  });

  it("never goes negative, and handles a missing date", () => {
    expect(calendarDaysBetween("2026-11-17", "2026-11-12")).toBe(0);
    expect(calendarDaysBetween(null, "2026-11-12")).toBeNull();
  });

  it("no file in this feature derives a date from a UTC ISO slice", () => {
    for (const [name, src] of [["view", read("src/lib/mcLongTermTrackView.js")], ["card", CARD], ["api", API]]) {
      expect(src, name).not.toMatch(/toISOString\(\)\s*\.\s*(slice|split)/);
    }
    expect(stripComments(read("src/lib/mcLongTermTrackView.js"))).toMatch(/from "@\/lib\/dateLA"/);
  });
});

describe("the stepper and the timeline", () => {
  it("marks done / current / ahead and carries each step's stamp", () => {
    const rows = stepperRows(trackAt("wrap_packet", {
      eligibility_checked_at: "2026-11-10T18:00:00Z", eligibility_checked_by: "u-mike",
      referral_sent_at: "2026-11-11T18:00:00Z", referral_sent_by: "u-mike",
    }));
    expect(rows.map((r) => r.state)).toEqual(["done", "done", "current", "ahead"]);
    expect(rows.map((r) => r.label)).toEqual(STAGES.map((s) => s.label));
    expect(rows[0].stampedBy).toBe("u-mike");
    expect(rows[3].stampedAt).toBeNull();
  });

  it("reads the stage list from mcLongTermStages, never its own copy", () => {
    const view = stripComments(read("src/lib/mcLongTermTrackView.js"));
    expect(view).toMatch(/from "@\/lib\/mcLongTermStages"/);
    for (const v of STAGE_VALUES) {
      // stage VALUES appear only as object keys of the stamp map, never as a list
      expect(view).not.toMatch(new RegExp(`\\[[^\\]]*'${v}'[^\\]]*,`));
    }
    expect(CARD_CODE).not.toMatch(/verify_eligibility.*referral_packet.*wrap_packet/s);
  });

  it("names every event type in plain English", () => {
    const headings = ["stage_change", "navigator_captured", "followup_attempt", "referral_accepted", "wrap_submitted", "wrap_approved", "note"]
      .map((t) => eventHeading({ event_type: t }));
    expect(headings).toEqual([
      "Stage moved", "Navigator recorded", "Follow-up attempt",
      "Referral accepted", "Wrap packet submitted", "Wrap approved", "Note",
    ]);
    expect(eventHeading({ event_type: "something_new" })).toBe("Update");
  });

  it("reads the payload shape mc_lt_track_get returns", () => {
    expect(readTrackPayload({ ok: true, exists: false, track: null, events: [] })).toMatchObject({ exists: false });
    expect(readTrackPayload({ ok: true, exists: true, track: { id: "t" }, events: [{ id: "e" }] }))
      .toMatchObject({ exists: true, events: [{ id: "e" }] });
    expect(readTrackPayload(undefined)).toMatchObject({ exists: false, track: null, events: [] });
  });

  it("shows a Pacific wall-clock time for a stamp with no zone marker", () => {
    expect(formatPacificStamp("2026-11-14 22:30:00")).toMatch(/Nov 14, 2026, 2:30 PM/);
    expect(formatPacificStamp(null)).toBeNull();
  });
});

describe("errors reach the person as sentences, never codes", () => {
  it("passes the database's own wording through", () => {
    expect(explainTrackError({ message: 'One stage at a time. From "Verify Eligibility" the next stage is "Submit Referral Packet".' }))
      .toMatch(/^One stage at a time\./);
    expect(explainTrackError({ message: "The Navigator's name is required." }))
      .toBe("The Navigator's name is required.");
  });

  it("translates a bare permission code", () => {
    expect(explainTrackError({ code: "42501", message: "" }))
      .toBe("You do not have access to the MasterCare Long-Term track.");
    expect(explainTrackError({ code: "PGRST202", message: "" }))
      .toMatch(/not up to date yet/);
  });

  it("never shows a bare sqlstate as the message", () => {
    expect(explainTrackError({ message: "22023" })).not.toBe("22023");
    expect(explainTrackError(null)).toBe("Something went wrong. Try again.");
  });
});

describe("nextBestAction: MC-LT leads change, every other lead does not", () => {
  // THE CLOCK IS FROZEN FOR THIS BLOCK, and it has to be.
  //
  // urgencyKey -> calcSlaStatus measures elapsed/remaining hours from the
  // CURRENT time, so compareUrgency returns a float derived from the clock.
  // "same inputs give the same answer" is therefore only true if the clock does
  // not move between the two calls: a single millisecond tick changes the
  // result by 1/3,600,000 h, which is the 2.78e-7 that made CI fail on #1127
  // with "expected -23.99999972222222 to be -24". Measured on this tree, two
  // adjacent compareUrgency calls disagree about 182 times in 200,000 - roughly
  // 1 run in 1,100, i.e. a red build every few days for nobody's mistake.
  //
  // Only Date is faked (`toFake`), never setTimeout/setInterval: these are pure
  // functions with no timers, and faking timers wholesale is how a suite starts
  // hanging later. Nothing in the app changes - this is the test pinning its own
  // inputs so the assertion means what it says.
  const FROZEN = new Date("2026-11-25T18:00:00.000Z");
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FROZEN);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const leadAt = (status) => ({ id: "l", status, last_activity_at: new Date().toISOString() });

  it("one argument gives exactly the labels it always gave", () => {
    const expected = {
      lead: "Call to verify eligibility",
      pre_assessment: "Complete pre-assessment",
      full_assessment: "Complete in-person assessment",
      facility_tour: "Follow up on tour",
      decision: "Confirm bed + move to Placed",
      on_hold_recheck: "Recheck / re-engage",
      placed: null,
      closed_lost: null,
    };
    for (const status of LEAD_STATUSES) {
      expect(nextBestAction(leadAt(status)), status).toBe(expected[status]);
    }
  });

  it("passing null / undefined / a non-MC-LT context is byte-identical", () => {
    for (const status of LEAD_STATUSES) {
      const base = nextBestAction(leadAt(status));
      expect(nextBestAction(leadAt(status), null), status).toBe(base);
      expect(nextBestAction(leadAt(status), undefined), status).toBe(base);
      expect(nextBestAction(leadAt(status), { isMcLt: false, stage: "wrap_packet" }), status).toBe(base);
      // a Recuperative / private-pay lead can never build a context at all
      expect(nextBestAction(leadAt(status), mcLtActionContext({ isMcLt: false, track: null })), status).toBe(base);
    }
  });

  it("says the right step per track stage", () => {
    const ctx = (track) => mcLtActionContext({ isMcLt: true, track });
    expect(nextBestAction({ ...leadAt("lead"), pre_assessment_completed_at: "2026-12-28T20:00:00Z" }, ctx(trackAt("verify_eligibility"))))
      .toBe("Verify Anthem is active");
    expect(nextBestAction(leadAt("lead"), ctx(trackAt("verify_eligibility")))).toBe("Complete pre-assessment");
    expect(nextBestAction(leadAt("lead"), ctx(trackAt("referral_packet")))).toBe("Send referral packet to MasterCare");
    expect(nextBestAction(leadAt("full_assessment"), ctx(trackAt("wrap_packet"))))
      .toBe("Send Wrap packet and get the Navigator's contact");
  });

  it("switches to chasing once the packet is with MasterCare", () => {
    const waiting = mcLtActionContext({
      isMcLt: true, track: trackAt("wrap_packet", { wrap_submitted_at: "2026-11-12T19:00:00Z" }),
    });
    expect(waiting).toMatchObject({ waiting: true });
    expect(nextBestAction(leadAt("decision"), waiting)).toBe(MC_LT_WAITING_ACTION);
  });

  it("says to start the track when there is none, the ordinary action while loading and once approved", () => {
    // No pre-assessment yet: that comes first (the track starts by itself once it is saved).
    expect(nextBestAction(leadAt("lead"), mcLtActionContext({ isMcLt: true, track: null })))
      .toBe("Complete pre-assessment");
    expect(nextBestAction({ ...leadAt("lead"), pre_assessment_completed_at: "2026-12-30T10:00:00Z" },
      mcLtActionContext({ isMcLt: true, track: null })))
      .toBe("Start MasterCare Long-Term track");
    expect(nextBestAction(leadAt("lead"), { ...mcLtActionContext({ isMcLt: true, track: null }), loading: true }))
      .toBe("Call to verify eligibility");
    const approved = mcLtActionContext({
      isMcLt: true,
      track: trackAt("approved", { wrap_submitted_at: "a", wrap_approved_at: "b" }),
    });
    expect(nextBestAction(leadAt("decision"), approved)).toBe("Confirm bed + move to Placed");
  });

  it("a terminal lead still has no action, MC-LT or not", () => {
    for (const status of ["placed", "closed_lost"]) {
      expect(nextBestAction(leadAt(status), mcLtActionContext({ isMcLt: true, track: trackAt("wrap_packet") })), status)
        .toBeNull();
    }
  });

  it("keeps the urgency prefix on an MC-LT label", () => {
    const stale = { id: "l", status: "lead", last_activity_at: "2020-01-01T00:00:00Z" };
    expect(nextBestAction(stale, mcLtActionContext({ isMcLt: true, track: trackAt("referral_packet") })))
      .toBe("Overdue — Send referral packet to MasterCare");
  });

  it("the four labels are the ones the owner asked for", () => {
    expect(MC_LT_STAGE_ACTION).toEqual({
      verify_eligibility: "Verify Anthem is active",
      referral_packet: "Send referral packet to MasterCare",
      wrap_packet: "Send Wrap packet and get the Navigator's contact",
    });
    expect(MC_LT_WAITING_ACTION).toBe("Follow up with MasterCare");
  });

  it("sorting, focus and urgency are untouched", () => {
    const a = leadAt("lead");
    const b = leadAt("decision");
    expect(typeof urgencyKey(a).bucket).toBe("number");
    expect(compareUrgency(a, b)).toBe(compareUrgency(a, b));
    expect(isFocusable(leadAt("placed"))).toBe(false);
    expect(isFocusable(a)).toBe(true);
  });
});

describe("what PR 2 and PR 3 do NOT touch", () => {
  const changed = [
    "src/lib/mcLongTermTrackApi.js", "src/lib/mcLongTermTrackView.js",
    "src/hooks/useMcLtTrack.js", "src/hooks/useMcLtTrackList.js",
    "src/hooks/useUserNamesById.js",
    "src/components/leads/MasterCareLongTermCard.jsx",
    "src/components/pipeline/McLtStageChip.jsx",
  ];

  it("the whole feature is still only TWO migrations: PR 1's, and PR 3's reader", () => {
    // PR 2 added none. PR 3 adds exactly ONE — 20261201040612, the bulk reader
    // mc_lt_track_list — and must not alter PR 1's file, which is already
    // applied in live (ledger row created_by = null, 2026-11-18).
    const files = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql"));
    expect(files.filter((f) => f.startsWith("20261118145747"))).toHaveLength(1); // PR 1's, unchanged
    // Narrowed to "mc_lt_track": an older, unrelated migration
    // (20260914152106_ensure_mc_lt_billing_on_wrap.sql, a 2026-09 billing fix)
    // also carries "mc_lt" in its name and has nothing to do with this track.
    expect(files.filter((f) => f.includes("mc_lt_track")).sort()).toEqual([
      "20261118145747_mc_lt_track_foundation.sql",
      "20261201040612_mc_lt_track_list.sql",
    ]);
  });

  it("no new file imports payerCanonical, permissions or the payout code directly", () => {
    for (const f of changed) {
      const src = stripComments(read(f));
      expect(src, f).not.toMatch(/payerCanonical/);     // only mcLongTermTrack.js may
      expect(src, f).not.toMatch(/@\/lib\/permissions/);
      expect(src, f).not.toMatch(/placementPayout|placement_payout/);
      expect(src, f).not.toMatch(/billing|payroll|check_register|contractor_payment/i);
    }
  });

  it("the MOBILE pages are still not wired", () => {
    // PR 2 left the desktop board and Work list alone too, because the only
    // reader was mc_lt_track_get(lead_id) — one request per row. PR 3 adds the
    // bulk reader and wires those desktop surfaces (pinned in the PR 3 block
    // of mcLongTermTrackPipeline.test.js).
    //
    // The MOBILE pages are STILL out of scope and keep today's behaviour
    // exactly: MobilePipeline shares no component with the desktop board (it is
    // a standalone flat list with its own markup), and MobileLeadDetail does
    // not render the card. Neither may name the track.
    for (const f of ["src/pages/MobileLeadDetail.jsx", "src/pages/MobilePipeline.jsx"]) {
      expect(stripComments(read(f)), f).not.toMatch(/mcLt|mc_lt|MasterCareLongTerm/);
    }
  });
});

describe("Anthem eligibility comes after the pre-assessment (owner 2026-12-15)", () => {
  it("the card will not leave the Anthem step before the pre-assessment is finished", () => {
    const blocked = advanceOption(trackAt("verify_eligibility"), { preAssessmentDone: false });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("Finish the pre-assessment first, then check Anthem eligibility.");
    expect(advanceOption(trackAt("verify_eligibility"), { preAssessmentDone: true }).allowed).toBe(true);
    // later stages are not affected
    expect(advanceOption(trackAt("referral_packet"), { preAssessmentDone: false }).allowed).toBe(true);
  });
  it("the database refuses the same move, with the same sentence", () => {
    const mig = read("supabase/migrations/20261216065000_mc_lt_anthem_eligibility_after_pre_assessment.sql");
    expect(mig).toMatch(/v_t\.stage = 'verify_eligibility'\s+and not exists \(select 1 from public\.lead l where l\.id = p_lead_id and l\.pre_assessment_completed_at is not null\)/);
    expect(mig).toMatch(/raise exception 'Finish the pre-assessment first, then check Anthem eligibility\.'/);
    expect(mig).toMatch(/when 'verify_eligibility' then 'Verify Anthem Eligibility'/);
    expect(mig).toMatch(/revoke all on function public\.mc_lt_track_advance\(uuid, text, boolean\) from public, anon;/);
  });
});

import { wrapTurnaround as __wrapTurnaroundNullGuard } from "../mcLongTermTrackView.js";
import { describe as __d, it as __i, expect as __e } from "vitest";
__d("wrapTurnaround with null timestamps", () => {
  __i("returns null, never 1969-12-31, before the wrap packet is submitted", () => {
    __e(__wrapTurnaroundNullGuard({ wrap_submitted_at: null, wrap_approved_at: null })).toBeNull();
  });
});

describe("Anthem result gates leaving Verify Anthem Eligibility", () => {
  it("blocks unless anthem_result is active (when the track carries the field)", () => {
    expect(advanceOption(trackAt("verify_eligibility", { anthem_result: null })).allowed).toBe(false);
    expect(advanceOption(trackAt("verify_eligibility", { anthem_result: "not_active" })).allowed).toBe(false);
    expect(advanceOption(trackAt("verify_eligibility", { anthem_result: "active" })).allowed).toBe(true);
    expect(advanceOption(trackAt("referral_packet", { anthem_result: "not_active" })).allowed).toBe(true);
  });
});
