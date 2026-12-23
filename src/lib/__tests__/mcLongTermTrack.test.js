/**
 * MasterCare Long-Term lead track — PR 1 drift and behaviour tests.
 *
 * The point of this file is that the client lists and the database CANNOT drift.
 * Every "matches the migration" test reads the migration's own text, so editing
 * one side without the other turns the build red.
 *
 * It also pins the three things PR 1 promised NOT to change: lead.status, the
 * existing lead triggers, and payerCanonical.js.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  STAGES, STAGE_VALUES, FIRST_STAGE, LAST_STAGE,
  stageLabel, stageIndex, nextStage, canAdvance,
} from "@/lib/mcLongTermStages";
import {
  isMCLongTermLead, leadPayerAlias, canUseMcLtTrack,
  MC_LT_TRACK_ROLES, EVENT_TYPES, DECISION_KINDS,
  FOLLOWUP_WORK_ROLE, FOLLOWUP_CHASE_ROLE, ESCALATION_TIER_DAYS,
} from "@/lib/mcLongTermTrack";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261118145747_mc_lt_track_foundation.sql";
const PROOF = "supabase/tests/mc_lt_track/01_pr1_rollback_test.sql";
const sql = read(MIGRATION);

/**
 * The migration with its `--` comments removed. The header prose deliberately
 * NAMES the things this PR promises not to touch (lead_status_check,
 * check_register, the existing lead triggers), so a "must not appear" guard has
 * to read the CODE, not the commentary.
 */
const code = sql.replace(/--[^\n]*\n/g, "\n");

// Every functional role the app has, so "only these five" is proved against the
// whole set rather than a hand-picked sample.
const ALL_ROLES = [
  "app_manager", "executive_director", "home_director", "office_manager", "compliance_manager",
  "it_department", "accounting_manager", "resident_services_coordinator",
  "placement_agent", "home_admin", "caregiver", null, undefined, "",
];

// The real alias rows (ids and canonicals read from live 2026-11-18).
const MC_LONG_TERM = { id: "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", alias: "MasterCare Long-Term", canonical: "mastercare_long_term" };
const MC_RECUP = { id: "4ed10c09-bb96-4097-a3a7-c1602e15a875", alias: "MasterCare Recuperative", canonical: "mastercare_recuperative" };
const KAISER = { id: "2d94da69-57c0-42bd-a873-bae3f88a132a", alias: "Kaiser", canonical: "kaiser" };
const PRIVATE_FULL = { id: "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", alias: "Private Pay (Full Private Pay)", canonical: "private_pay_full_private_pay" };
const ALIASES = [MC_LONG_TERM, MC_RECUP, KAISER, PRIVATE_FULL];

// mc_lt_stage_label() was first defined in the foundation migration and renamed its
// first stage in 20261216065000; read the newest file that defines it.
function newestLabelFn() {
  const dir = path.join(root, "supabase/migrations");
  const names = fs.readdirSync(dir).filter((n) => n.endsWith(".sql")).sort().reverse();
  for (const n of names) {
    const text = fs.readFileSync(path.join(dir, n), "utf8");
    const m = /function public\.mc_lt_stage_label\(p_stage text\)[\s\S]*?(\$fn\$|\$\$)([\s\S]*?)\1/.exec(text);
    if (m) return m[2];
  }
  throw new Error("mc_lt_stage_label not found");
}

describe("stage list: exactly two homes, and they agree", () => {
  it("the values and their ORDER match public.mc_lt_stages()", () => {
    const fn = /function public\.mc_lt_stages\(\)[\s\S]*?\$\$([\s\S]*?)\$\$/.exec(sql)[1];
    const arr = /array\[([^\]]*)\]/.exec(fn)[1];
    const sqlValues = arr.split(",").map((x) => x.trim().replace(/'/g, ""));
    expect(sqlValues).toEqual(STAGE_VALUES);
  });

  it("every label matches public.mc_lt_stage_label() (the newest migration that defines it)", () => {
    const fn = newestLabelFn();
    for (const s of STAGES) {
      const m = new RegExp(`when '${s.value}'\\s+then '([^']*)'`).exec(fn);
      expect(m, s.value).not.toBeNull();
      expect(m[1], s.value).toBe(s.label);
    }
  });

  it("the SQL label function defines no stage the client does not have", () => {
    const fn = newestLabelFn();
    const whens = [...fn.matchAll(/when '([a-z_]+)'/g)].map((m) => m[1]);
    expect(whens.sort()).toEqual([...STAGE_VALUES].sort());
  });

  it("the stages are the four Troy named, in order", () => {
    expect(STAGE_VALUES).toEqual(["verify_eligibility", "referral_packet", "wrap_packet", "approved"]);
    expect(STAGES.map((s) => s.label)).toEqual([
      "Verify Anthem Eligibility", "Submit Referral Packet", "Submit Wrap Packet", "Approved",
    ]);
    expect(FIRST_STAGE).toBe("verify_eligibility");
    expect(LAST_STAGE).toBe("approved");
  });

  it("the table CHECK is bound to the function, not a copied list", () => {
    expect(sql).toMatch(/constraint mc_lt_track_stage_check\s*\n?\s*check \(stage = any \(public\.mc_lt_stages\(\)\)\)/);
  });
});

describe("stage helpers mirror mc_lt_track_advance()'s rule", () => {
  it("labels and indexes", () => {
    expect(stageLabel("wrap_packet")).toBe("Submit Wrap Packet");
    expect(stageLabel("nope")).toBe("—");
    expect(stageLabel(null)).toBe("—");
    expect(stageIndex("referral_packet")).toBe(1);
    expect(stageIndex("nope")).toBe(-1);
  });

  it("nextStage walks the list and stops at the end", () => {
    expect(nextStage("verify_eligibility")).toBe("referral_packet");
    expect(nextStage("referral_packet")).toBe("wrap_packet");
    expect(nextStage("wrap_packet")).toBe("approved");
    expect(nextStage("approved")).toBeNull();
    expect(nextStage("nope")).toBeNull();
  });

  it("canAdvance allows ONE forward step and nothing else", () => {
    for (const from of STAGE_VALUES) {
      for (const to of STAGE_VALUES) {
        expect(canAdvance(from, to), `${from}->${to}`).toBe(stageIndex(to) === stageIndex(from) + 1);
      }
    }
    // explicit: no skipping, no going back, no standing still
    expect(canAdvance("verify_eligibility", "wrap_packet")).toBe(false);
    expect(canAdvance("verify_eligibility", "approved")).toBe(false);
    expect(canAdvance("approved", "wrap_packet")).toBe(false);
    expect(canAdvance("wrap_packet", "wrap_packet")).toBe(false);
    expect(canAdvance("nope", "referral_packet")).toBe(false);
    expect(canAdvance("wrap_packet", null)).toBe(false);
  });

  it("the SQL refuses the same three cases", () => {
    const fn = sql.slice(sql.indexOf("function public.mc_lt_track_advance"));
    expect(fn).toMatch(/if v_to <= v_from then/);              // backwards / standing still
    expect(fn).toMatch(/if v_to <> v_from \+ 1 then/);          // skipping
    expect(fn).toMatch(/Unknown stage/);                        // not in the list
  });
});

describe("the gate: MasterCare Long-Term only", () => {
  it("the SQL dispatches on canonical, never on the alias name", () => {
    const fn = /function public\.is_mc_lt_lead\(p_lead_id uuid\)[\s\S]*?\$\$([\s\S]*?)\$\$/.exec(sql)[1];
    expect(fn).toMatch(/pa\.canonical/);
    expect(fn).toMatch(/'mastercare_long_term'/);
    // no name/substring matching of any kind
    expect(fn).not.toMatch(/pa\.alias/);
    expect(fn).not.toMatch(/\bilike\b/i);
    expect(fn).not.toMatch(/\blike\b/i);
    expect(fn).not.toMatch(/position\s*\(/i);
    expect(fn).not.toMatch(/\bstrpos\b/i);
  });

  it("the JS twin delegates to payerCanonical.js and is not its own copy", () => {
    const js = read("src/lib/mcLongTermTrack.js");
    expect(js).toMatch(/import \{ isMCLongTerm \} from "@\/lib\/payerCanonical"/);
    expect(js).not.toMatch(/mastercare_long_term/);
  });

  it("true for MasterCare Long-Term, false for Recuperative and every other payer", () => {
    expect(isMCLongTermLead({ payer_alias_id: MC_LONG_TERM.id }, ALIASES)).toBe(true);
    expect(isMCLongTermLead({ payer_alias_id: MC_RECUP.id }, ALIASES)).toBe(false);
    expect(isMCLongTermLead({ payer_alias_id: KAISER.id }, ALIASES)).toBe(false);
    expect(isMCLongTermLead({ payer_alias_id: PRIVATE_FULL.id }, ALIASES)).toBe(false);
  });

  it("false for no payer, 'Not known yet', an unknown id, and bad inputs", () => {
    expect(isMCLongTermLead({ payer_alias_id: null }, ALIASES)).toBe(false);
    expect(isMCLongTermLead({ payer_alias_id: null, payer_not_known: true }, ALIASES)).toBe(false);
    expect(isMCLongTermLead({ payer_alias_id: "11111111-1111-4111-8111-111111111111" }, ALIASES)).toBe(false);
    expect(isMCLongTermLead(null, ALIASES)).toBe(false);
    expect(isMCLongTermLead({ payer_alias_id: MC_LONG_TERM.id }, null)).toBe(false);
    expect(isMCLongTermLead({ payer_alias_id: MC_LONG_TERM.id }, [])).toBe(false);
  });

  it("a lead's payer name alone never puts it on the track", () => {
    // An alias that READS like MasterCare Long-Term but carries another canonical
    // must not match — this is the substring bug the gate exists to avoid.
    const decoy = { id: "aaaaaaaa-0000-4000-8000-000000000001", alias: "MasterCare Long-Term (old)", canonical: "kaiser" };
    expect(isMCLongTermLead({ payer_alias_id: decoy.id }, [decoy])).toBe(false);
  });

  it("leadPayerAlias resolves the row, or null", () => {
    expect(leadPayerAlias({ payer_alias_id: KAISER.id }, ALIASES)).toBe(KAISER);
    expect(leadPayerAlias({}, ALIASES)).toBeNull();
    expect(leadPayerAlias({ payer_alias_id: KAISER.id }, undefined)).toBeNull();
  });
});

describe("access: the five primary roles, and nothing widens it", () => {
  it("the client list equals can_use_mc_lt_track()'s array", () => {
    const fn = sql.slice(sql.indexOf("function public.can_use_mc_lt_track"));
    const arr = /normalize_role\(fa\.assigned_role\) = any \(array\[([\s\S]*?)\]\)/.exec(fn)[1];
    const sqlRoles = arr.split(",").map((x) => x.trim().replace(/'/g, "")).filter(Boolean);
    expect(sqlRoles.sort()).toEqual([...MC_LT_TRACK_ROLES].sort());
  });

  it("exactly those five roles pass, across every role the app has", () => {
    const allowed = new Set(MC_LT_TRACK_ROLES);
    for (const role of ALL_ROLES) {
      expect(canUseMcLtTrack(role), String(role)).toBe(allowed.has(role));
    }
  });

  it("the SQL reads the PRIMARY role only — not additional_roles, tab_access or platform admin", () => {
    const fn = sql.slice(sql.indexOf("function public.can_use_mc_lt_track"), sql.indexOf("-- ── 5. the track"));
    expect(fn).toMatch(/fa\.assigned_role/);
    expect(fn).not.toMatch(/additional_roles/);
    expect(fn).not.toMatch(/tab_access/);
    expect(fn).not.toMatch(/up\.role/);
    expect(fn).not.toMatch(/is_admin/);
    expect(fn).toMatch(/up\.is_active/);
  });

  it("authorization reads the real auth.uid(), never effective_actor_uuid()", () => {
    const gate = sql.slice(sql.indexOf("function public.can_use_mc_lt_track"), sql.indexOf("-- ── 5. the track"));
    expect(gate).toMatch(/up\.id = auth\.uid\(\)/);
    expect(gate).not.toMatch(/effective_actor_uuid/);
    const assert = sql.slice(sql.indexOf("function public.mc_lt_assert_access"), sql.indexOf("function public.mc_lt_track_json"));
    expect(assert).toMatch(/auth\.uid\(\) is null/);
    expect(assert).not.toMatch(/effective_actor_uuid/);
  });

  it("every 'who' stamp goes through effective_actor_uuid()", () => {
    // Each mutator derives its actor from the mapping, so Troy's writes are
    // attributed to the Executive Director seat.
    for (const fnName of [
      "mc_lt_track_start", "mc_lt_track_advance", "mc_lt_record_navigator",
      "mc_lt_log_attempt", "mc_lt_record_decision",
    ]) {
      const body = sql.slice(sql.indexOf(`function public.${fnName}(`));
      expect(body.slice(0, body.indexOf("$$;")), fnName).toMatch(/v_actor\s+uuid := public\.effective_actor_uuid\(\)/);
    }
  });

  it("every entry point is gated, and refuses a non-MasterCare-Long-Term lead", () => {
    for (const fnName of [
      "mc_lt_track_start", "mc_lt_track_get", "mc_lt_track_advance",
      "mc_lt_record_navigator", "mc_lt_log_attempt", "mc_lt_record_decision",
    ]) {
      const body = sql.slice(sql.indexOf(`function public.${fnName}(`));
      expect(body.slice(0, body.indexOf("$$;")), fnName).toMatch(/perform public\.mc_lt_assert_access\(p_lead_id\)/);
    }
    const assert = sql.slice(sql.indexOf("function public.mc_lt_assert_access"));
    expect(assert).toMatch(/not public\.can_use_mc_lt_track\(\)/);
    expect(assert).toMatch(/not public\.is_mc_lt_lead\(p_lead_id\)/);
    expect(assert).toMatch(/errcode = '42501'/);
  });
});

describe("tables are locked: RLS on, no policy, no client grant", () => {
  const TABLES = ["mc_lt_track", "mc_lt_track_event", "mc_lt_escalation_rule"];

  it("each table enables RLS and revokes everything from public, anon, authenticated", () => {
    for (const t of TABLES) {
      expect(sql, t).toContain(`alter table public.${t} enable row level security;`);
      expect(sql, t).toContain(`revoke all on table public.${t} from public, anon, authenticated;`);
    }
  });

  it("the migration creates NO policy and grants NO table privilege", () => {
    expect(code).not.toMatch(/create policy/i);
    expect(code).not.toMatch(/grant\s+(select|insert|update|delete|all)\s+on\s+table/i);
  });

  it("anon is revoked from every function, and the internal helpers have no grant at all", () => {
    const fns = [...sql.matchAll(/create or replace function (public\.[a-z_]+)\(([^)]*)\)/g)].map((m) => m[1]);
    expect(fns.length).toBeGreaterThan(10);
    for (const f of new Set(fns)) {
      expect(sql, f).toMatch(new RegExp(`revoke all on function ${f.replace(".", "\\.")}\\([^)]*\\) from public, anon`));
    }
    // mc_lt_assert_access and mc_lt_track_json are reachable only from the
    // definer functions above, so authenticated is revoked too and never granted.
    for (const f of ["mc_lt_assert_access", "mc_lt_track_json"]) {
      expect(sql, f).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon, authenticated`));
      expect(sql, f).not.toMatch(new RegExp(`grant execute on function public\\.${f}\\(`));
    }
  });
});

describe("event log and decision kinds", () => {
  it("EVENT_TYPES equals the mc_lt_track_event_type_check CHECK as the LAST migration to replace it leaves it", () => {
    // 20261201012000 drops and re-adds the constraint to add 'referral_sent'; the foundation file still holds the
    // original list. The newest definition wins, exactly as it does in the database.
    const REPLACED = "supabase/migrations/20261201012000_mc_lt_referral_send.sql";
    const newest = read(REPLACED);
    const chk = /add constraint mc_lt_track_event_type_check\s*\n?\s*check \(event_type = any \(array\[([\s\S]*?)\]\)\)/.exec(newest)[1];
    const sqlTypes = chk.split(",").map((x) => x.trim().replace(/'/g, "")).filter(Boolean);
    expect(sqlTypes.sort()).toEqual([...EVENT_TYPES].sort());
    // and the replacement only ADDS to the original list - nothing that was valid becomes invalid
    const orig = /constraint mc_lt_track_event_type_check\s*\n?\s*check \(event_type = any \(array\[([\s\S]*?)\]\)\)/.exec(sql)[1];
    const origTypes = orig.split(",").map((x) => x.trim().replace(/'/g, "")).filter(Boolean);
    for (const t of origTypes) expect(sqlTypes).toContain(t);
  });

  it("DECISION_KINDS equals the kinds mc_lt_record_decision() accepts", () => {
    const fn = sql.slice(sql.indexOf("function public.mc_lt_record_decision"));
    const m = /p_kind not in \(([^)]*)\)/.exec(fn);
    const sqlKinds = m[1].split(",").map((x) => x.trim().replace(/'/g, ""));
    expect(sqlKinds.sort()).toEqual([...DECISION_KINDS].sort());
  });

  it("every decision kind is also an event type, so each decision is logged", () => {
    for (const k of DECISION_KINDS) expect(EVENT_TYPES).toContain(k);
  });

  it("wrap approval is refused before the Wrap packet is submitted — in the RPC AND as a CHECK", () => {
    const fn = sql.slice(sql.indexOf("function public.mc_lt_record_decision"));
    expect(fn).toMatch(/if v_t\.wrap_submitted_at is null then[\s\S]*?Record the Wrap packet as submitted before recording the approval/);
    expect(sql).toMatch(/constraint mc_lt_track_approved_needs_submitted_check\s*\n?\s*check \(wrap_approved_at is null or wrap_submitted_at is not null\)/);
  });

  it("reaching the Approved STAGE needs the approval already recorded", () => {
    const fn = sql.slice(sql.indexOf("function public.mc_lt_track_advance"));
    expect(fn).toMatch(/p_to_stage = 'approved' and v_t\.wrap_approved_at is null/);
  });

  it("the Navigator needs a name and is captured at the wrap_packet stage", () => {
    const fn = sql.slice(sql.indexOf("function public.mc_lt_record_navigator"));
    expect(fn).toMatch(/The Navigator''s name is required/);
    expect(fn).toMatch(/v_t\.stage not in \('wrap_packet', 'approved'\)/);
    expect(fn).toMatch(/navigator_known_at = coalesce\(navigator_known_at, now\(\)\)/); // stamped once, never moved
  });

  it("each who/when pair is held together by a CHECK", () => {
    for (const pair of [
      ["eligibility", "eligibility_checked"],
      ["referral_sent", "referral_sent"],
      ["referral_accepted", "referral_accepted"],
      ["wrap_submitted", "wrap_submitted"],
      ["wrap_approved", "wrap_approved"],
    ]) {
      expect(sql, pair[0]).toContain(
        `check ((${pair[1]}_at is null) = (${pair[1]}_by is null))`,
      );
    }
  });

  it("every mutator takes p_dry_run and returns without writing when it is true", () => {
    for (const fnName of [
      "mc_lt_track_start", "mc_lt_track_advance", "mc_lt_record_navigator",
      "mc_lt_log_attempt", "mc_lt_record_decision",
    ]) {
      const body = sql.slice(sql.indexOf(`function public.${fnName}(`));
      const head = body.slice(0, body.indexOf("$$;"));
      expect(head, fnName).toMatch(/p_dry_run boolean default false/);
      expect(head, fnName).toMatch(/if coalesce\(p_dry_run, false\) then[\s\S]*?return jsonb_build_object/);
    }
  });
});

describe("escalation configuration", () => {
  it("tier days are 2 and 5, in the client and in the CHECK", () => {
    expect(ESCALATION_TIER_DAYS).toEqual([2, 5]);
    expect(sql).toMatch(/constraint mc_lt_escalation_rule_tier_check check \(tier_days in \(2, 5\)\)/);
  });

  it("seeds Nina at 2 days and Javier + Mark at 5 days, by user id", () => {
    const ins = /insert into public\.mc_lt_escalation_rule \(tier_days, user_id\)\s*values([\s\S]*?)on conflict/.exec(sql)[1];
    const rows = [...ins.matchAll(/\((\d+),\s*'([0-9a-f-]{36})'\)/g)].map((m) => [Number(m[1]), m[2]]);
    expect(rows).toEqual([
      [2, "7c46209b-2489-4f63-a2eb-8dacb8e0f1a0"], // Nina Johnson
      [5, "1648296e-5654-48ce-b713-6ebe983aa84a"], // Javier Castro
      [5, "d3010beb-6d93-410c-a540-d596848d8e50"], // Mark Labella
    ]);
  });

  it("Troy Johnson is in no tier", () => {
    const ins = /insert into public\.mc_lt_escalation_rule[\s\S]*?on conflict/.exec(sql)[0];
    expect(ins).not.toContain("41e48971-5109-4b7f-b81c-02177f6cf06a");
  });

  it("the list is not in app_config and has no app write path", () => {
    // app_config is writable by ANY signed-in user, so the escalation list must
    // never live there. It is named only in the prose that says so.
    expect(code).not.toMatch(/app_config/i);
    // the only write to the table in this migration is the seed itself
    const writes = [...sql.matchAll(/(insert into|update|delete from)\s+public\.mc_lt_escalation_rule/g)];
    expect(writes).toHaveLength(1);
  });

  it("the routing rule is recorded for PR 4 and creates nothing now", () => {
    expect(FOLLOWUP_WORK_ROLE).toBe("placement_agent");
    expect(FOLLOWUP_CHASE_ROLE).toBe("resident_services_coordinator");
    // PR 1 writes no task and no alert.
    expect(code).not.toMatch(/insert into public\.task\b/);
    expect(code).not.toMatch(/insert into public\.system_alert\b/);
    expect(code).not.toMatch(/cron\.(schedule|alter_job|unschedule)/);
  });

  it("reading the tiers goes through the gated accessor, not the table", () => {
    const fn = sql.slice(sql.indexOf("function public.mc_lt_escalation_targets"));
    expect(fn.slice(0, fn.indexOf("$$;"))).toMatch(/not public\.can_use_mc_lt_track\(\)/);
    expect(fn).toMatch(/errcode = '42501'/);
  });
});

describe("PR 1 changes nothing that already exists", () => {
  it("never touches lead.status, its CHECK, or any lead trigger", () => {
    expect(code).not.toMatch(/lead_status_check/);
    expect(code).not.toMatch(/alter table public\.lead\b/i);
    expect(code).not.toMatch(/update public\.lead\b/i);
    expect(code).not.toMatch(/\bon public\.lead\b/i);         // no trigger on lead
    for (const t of [
      "trg_placement_payout_lead", "lead_intake_audit", "lead_tentative_hold_audit",
      "lead_tentative_hold_validate", "trg_lead_duplicate_person_guard",
      "trg_lead_intake_required", "trg_lead_updated", "guard_duplicate_person",
    ]) {
      expect(code, t).not.toContain(t);
    }
    // lead is read only, through the gate and the FK.
    expect(code).toMatch(/references public\.lead\(id\) on delete cascade/);
  });

  it("the only trigger created is on the new track table", () => {
    const triggers = [...code.matchAll(/create trigger (\w+)[\s\S]*?on (public\.\w+)/g)].map((m) => [m[1], m[2]]);
    expect(triggers).toEqual([["trg_mc_lt_track_updated", "public.mc_lt_track"]]);
  });

  it("touches no billing, payroll or payment object, and no edge function", () => {
    const forbidden = [
      "accounting_invoice", "accounting_payment", "check_register", "contractor_payment",
      "billing_profile", "pay_period", "timecard", "placement_payout", "invoice_number",
      "recurringBillingRun", "submit-wrap-packet", "wrap_packet_submitted",
    ];
    for (const f of forbidden) {
      expect(code, f).not.toContain(f);
    }
  });

  it("payerCanonical.js is untouched by this PR", () => {
    // The gate imports from it; it must not have grown a track-specific export.
    const pc = read("src/lib/payerCanonical.js");
    expect(pc).not.toMatch(/mc_lt|mcLt|MC_LT|LongTermLead/);
  });

  it("derives every calendar date in Pacific — no bare current_date / now()::date", () => {
    expect(sql).toMatch(/function public\.mc_lt_today\(\)[\s\S]*?now\(\) at time zone 'America\/Los_Angeles'/);
    expect(code).not.toMatch(/\bcurrent_date\b/i);
    expect(code).not.toMatch(/now\(\)::date/i);
    expect(code).not.toMatch(/CURRENT_TIMESTAMP::date/i);
    // the only Pacific conversion lives in mc_lt_today()
    expect([...code.matchAll(/America\/Los_Angeles/g)]).toHaveLength(1);
  });

  it("the migration version sorts after the ledger max it was checked against", () => {
    const version = MIGRATION.match(/(\d{14})/)[1];
    expect(Number(version)).toBeGreaterThan(20261118054306); // live ledger max, 2026-11-18
    const all = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql"));
    expect(all.filter((f) => f.startsWith(version))).toHaveLength(1); // no duplicate prefix
  });

  it("ships a rollback proof that can never commit", () => {
    const proof = read(PROOF);
    expect(proof).toMatch(/raise exception/i);
    // No COMMIT statement anywhere ("on commit drop" on a temp table is fine).
    expect(proof).not.toMatch(/^\s*commit\s*;/im);
    expect(proof).not.toMatch(/\bend\s+transaction\b/i);
    // No destructive DDL — over the MCP such a statement waits for a prompt.
    expect(proof).not.toMatch(/\bdrop\s+(table|function|view|trigger|policy|schema|index|type|constraint)\b/i);
    expect(proof).not.toMatch(/\btruncate\b/i);
  });
});
