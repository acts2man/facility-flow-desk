/**
 * MasterCare Long-Term track, PR 3 — the stage on the pipeline board and the
 * Work list.
 *
 * THE TEST THIS PR IS DEFINED BY. Proven here (a) and (d) plus the source
 * promises; (b) and (c) — the request counts — need a real client mount and are
 * proven in src/components/__tests__/mcLtPipelineGate.client.test.jsx.
 *
 *   (a) the chip appears on MasterCare Long-Term lead cards / rows ONLY;
 *   (b) opening either screen makes exactly ONE new request for track stages,
 *       however many leads are shown;
 *   (c) a lead on any other payer, and any login outside canUseMcLtTrack(),
 *       shows exactly what it shows today and makes NO mc_lt request;
 *   (d) lead.status is never read or written differently.
 *
 * Every rule assertion is pinned against the MIGRATION'S OWN TEXT where the
 * database is the authority, so the two cannot drift apart.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { STAGES, STAGE_VALUES, stageLabel } from "@/lib/mcLongTermStages";
import { MC_LT_TRACK_ROLES, canUseMcLtTrack, isMCLongTermLead } from "@/lib/mcLongTermTrack";
import { pipelineChip, indexTrackList } from "@/lib/mcLongTermTrackView";
import { normalizeLeadIds } from "@/lib/mcLongTermTrackApi";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1");

const MIGRATION_FILE = "20261119015200_mc_lt_track_list.sql";
const MIGRATION = read(`supabase/migrations/${MIGRATION_FILE}`);
const PR1_MIGRATION = read("supabase/migrations/20261118145747_mc_lt_track_foundation.sql");
const PROOF = read("supabase/tests/mc_lt_track/02_pr3_track_list_rollback_test.sql");

// The "must NOT appear" assertions below are about the SQL the database runs,
// not about the file's prose. Both files explain at length what they do NOT do
// ("lead_status_check is untouched", "there is no p_dry_run", "never routed
// through effective_actor_uuid"), so scanning the raw text would fail on the
// documentation that makes those promises. Strip `--` comments first.
const stripSql = (s) => s.replace(/--[^\n]*/g, "");
const MIGRATION_SQL = stripSql(MIGRATION);
const PROOF_SQL = stripSql(PROOF);

const API = stripComments(read("src/lib/mcLongTermTrackApi.js"));
const HOOK = stripComments(read("src/hooks/useMcLtTrackList.js"));
const CHIP = stripComments(read("src/components/pipeline/McLtStageChip.jsx"));
const PIPELINE = stripComments(read("src/pages/Pipeline.jsx"));
const CARD = stripComments(read("src/components/pipeline/PipelineCard.jsx"));
const ROW = stripComments(read("src/components/pipeline/PipelineWorkRow.jsx"));
const WORKLIST = stripComments(read("src/components/pipeline/PipelineWorkList.jsx"));
const FOCUS = stripComments(read("src/components/pipeline/PipelineFocus.jsx"));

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

/** One row of mc_lt_track_list, as the RPC returns it. */
const entryAt = (stage, extra = {}) => ({
  lead_id: "l-1", stage, stage_label: stageLabel(stage),
  navigator_known_at: null, wrap_submitted_at: null, wrap_approved_at: null,
  referral_sent_at: null, last_attempt_at: null,
  stage_entered_at: "2026-11-18T18:00:00+00:00", ...extra,
});

describe("the migration: one new READ, nothing else touched", () => {
  it("creates exactly one function and no table, trigger, policy or cron job", () => {
    const creates = [...MIGRATION.matchAll(/^create\s+(or\s+replace\s+)?(\w+)/gim)].map((m) => m[2].toLowerCase());
    expect(creates).toEqual(["function"]);
    expect(MIGRATION).toMatch(/create or replace function public\.mc_lt_track_list\(p_lead_ids uuid\[\]\)/);
    for (const forbidden of [
      /create\s+table/i, /alter\s+table/i, /create\s+trigger/i, /create\s+policy/i,
      /drop\s+/i, /cron\.schedule/i, /cron\.alter_job/i, /enable\s+row\s+level/i,
    ]) {
      expect(MIGRATION_SQL, String(forbidden)).not.toMatch(forbidden);
    }
  });

  it("never names lead.status, lead_status_check or a lead trigger", () => {
    // (d). The track is parallel to the pipeline, and this reader does not even
    // read the lead's status column, let alone write it.
    expect(MIGRATION_SQL).not.toMatch(/lead_status_check/);
    expect(MIGRATION_SQL).not.toMatch(/\bl?\.?status\b/);
    expect(MIGRATION_SQL).not.toMatch(/update\s+public\.lead/i);
    expect(MIGRATION_SQL).not.toMatch(/trg_lead|lead_intake|guard_duplicate_person/);
    // The reader does not even mention public.lead.
    expect(MIGRATION_SQL).not.toMatch(/public\.lead\b/);
  });

  it("writes nothing: stable, no p_dry_run, no insert / update / delete", () => {
    expect(MIGRATION_SQL).toMatch(/\nstable\n/);
    expect(MIGRATION_SQL).not.toMatch(/p_dry_run/);
    expect(MIGRATION_SQL).not.toMatch(/\binsert\s+into\b/i);
    expect(MIGRATION_SQL).not.toMatch(/\bupdate\s+public\./i);
    expect(MIGRATION_SQL).not.toMatch(/\bdelete\s+from\b/i);
  });

  it("is SECURITY DEFINER with a pinned search_path", () => {
    expect(MIGRATION).toMatch(/security definer/);
    expect(MIGRATION).toMatch(/set search_path = public, pg_temp/);
  });

  it("grants execute to authenticated ONLY — never anon or public", () => {
    expect(MIGRATION).toMatch(/revoke all on function public\.mc_lt_track_list\(uuid\[\]\) from public, anon;/);
    expect(MIGRATION).toMatch(/grant execute on function public\.mc_lt_track_list\(uuid\[\]\) to authenticated;/);
    expect(MIGRATION_SQL).not.toMatch(/to anon/);
  });

  it("uses the SAME role gate and the SAME refusal sentence as every other mc_lt_* entry point", () => {
    const sentence = "Only placement, Resident Services, the office manager or an executive may use the MasterCare Long-Term track.";
    expect(MIGRATION).toContain(sentence);
    expect(PR1_MIGRATION).toContain(sentence);          // mc_lt_assert_access's wording
    expect(MIGRATION).toMatch(/auth\.uid\(\) is null or not public\.can_use_mc_lt_track\(\)/);
    expect(MIGRATION).toMatch(/errcode = '42501'/);
  });

  it("checks authorization with the REAL auth.uid(), never effective_actor_uuid()", () => {
    // CLAUDE.md: the mapping is for "who did it", never for "may they".
    expect(MIGRATION_SQL).not.toMatch(/effective_actor_uuid/);
    expect(MIGRATION_SQL).toMatch(/auth\.uid\(\)/);
  });

  it("returns only MasterCare Long-Term leads, by CANONICAL via is_mc_lt_lead()", () => {
    expect(MIGRATION).toMatch(/and public\.is_mc_lt_lead\(t\.lead_id\)/);
    // The canonical check itself lives in PR 1's function, never duplicated here.
    expect(MIGRATION_SQL).not.toMatch(/mastercare_long_term/);
    expect(MIGRATION_SQL).not.toMatch(/payer_alias/);
  });

  it("returns only leads that already HAVE a track (it reads mc_lt_track)", () => {
    expect(MIGRATION).toMatch(/from public\.mc_lt_track t/);
    expect(MIGRATION).toMatch(/where t\.lead_id = any \(p_lead_ids\)/);
  });

  it("refuses a null array and more than 500 ids, both with 22023", () => {
    expect(MIGRATION).toMatch(/if p_lead_ids is null then[\s\S]*?errcode = '22023'/);
    expect(MIGRATION).toMatch(/array_length\(p_lead_ids, 1\), 0\) > 500/);
    expect(MIGRATION).toMatch(/Too many leads in one request \(max 500\)/);
  });

  it("the stage label comes from the ONE SQL home, mc_lt_stage_label()", () => {
    expect(MIGRATION).toMatch(/public\.mc_lt_stage_label\(t\.stage\)/);
    // The list is never restated in this file.
    for (const v of STAGE_VALUES) expect(MIGRATION_SQL, v).not.toContain(`'${v}'`);
  });

  it("carries the nine agreed columns and NOT the navigator contact or any note", () => {
    const sig = MIGRATION.slice(MIGRATION.indexOf("returns table"), MIGRATION.indexOf("language plpgsql"));
    for (const col of [
      "lead_id", "stage", "stage_label", "navigator_known_at", "wrap_submitted_at",
      "wrap_approved_at", "referral_sent_at", "last_attempt_at", "stage_entered_at",
    ]) expect(sig, col).toContain(col);
    for (const secret of ["navigator_name", "navigator_phone", "navigator_email", "notes"]) {
      expect(sig, secret).not.toContain(secret);
    }
    expect(sig.match(/timestamptz/g)).toHaveLength(6);
  });

  it("last_attempt_at is the newest logged follow-up, not any other event", () => {
    expect(MIGRATION).toMatch(/select max\(e\.created_at\)[\s\S]*?e\.event_type = 'followup_attempt'/);
  });

  it("its version sorts after PR 1's, which the live ledger held at merge time", () => {
    // CLAUDE.md §0A rule 3. The ledger compares the 14-digit FILENAME prefix,
    // so that is what is checked. Live ledger max read 2026-11-19 01:42 UTC:
    // 20261118145747 (PR 1, created_by = null).
    const version = MIGRATION_FILE.slice(0, 14);
    expect(version).toMatch(/^\d{14}$/);
    expect(version > "20261118145747").toBe(true);
    const files = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql"));
    // And it is the newest file in the repo, so nothing merges ahead of it.
    expect(files.map((f) => f.slice(0, 14)).sort().at(-1)).toBe(version);
  });
});

describe("the live proof exists and always rolls back", () => {
  it("ends by raising, so it can never commit", () => {
    expect(PROOF).toMatch(/raise exception E'\\n===== MC-LT TRACK PR3 PROOF/);
    // No COMMIT statement. `on commit drop` is a temp-table clause, not a
    // commit, so it is excluded rather than matched on the bare word.
    expect(PROOF_SQL.replace(/on commit drop/gi, "")).not.toMatch(/\bcommit\b/i);
    expect(PROOF_SQL).not.toMatch(/\bbegin\s*;/i);     // no explicit txn to leave open
  });

  it("covers every case the PR was defined by", () => {
    for (const probe of [
      "anon cannot execute it at all",
      "home_director is refused",
      "Recuperative is absent even with a track row",
      "a lead with no payer is absent even with a track row",
      "the MC-LT lead with NO track is absent",
      "501 ids is refused, not truncated",
      "a null array is refused",
      "result columns are exactly the nine agreed",
      "no notes / navigator contact in the result",
      "ONE call answers all four leads",
      "status never moved",       // written with a doubled apostrophe in SQL
    ]) expect(PROOF, probe).toContain(probe);
  });

  it("forces a track row onto a non-MC-LT lead, so the filter test is not vacuous", () => {
    expect(PROOF).toMatch(/insert into public\.mc_lt_track \(lead_id, stage, stage_entered_at\)/);
  });
});

describe("the client: one door, one request", () => {
  it("mcLtTrackList names the new RPC and no table", () => {
    expect(API).toMatch(/supabase\.rpc\("mc_lt_track_list", \{ p_lead_ids: ids \}\)/);
    expect(API).not.toMatch(/supabase\s*\.\s*from\s*\(/);
    expect(API).not.toMatch(/supabase\s*\.\s*storage/);
  });

  it("the browser sends no stage, no label and no filter — only ids", () => {
    const fn = API.slice(API.indexOf("export async function mcLtTrackList"));
    const body = fn.slice(0, fn.indexOf("\n}"));
    expect(body).not.toMatch(/p_stage|p_filter|p_limit|stage:/);
    expect([...body.matchAll(/p_[a-z_]+/g)].map((m) => m[0])).toEqual(["p_lead_ids"]);
  });

  it("an empty id list short-circuits: no request at all", () => {
    const fn = API.slice(API.indexOf("export async function mcLtTrackList"));
    expect(fn).toMatch(/if \(ids\.length === 0\) return \[\];/);
  });

  it("the hook is gated and asks once, keyed on the NORMALISED ids", () => {
    expect(HOOK).toMatch(/enabled: !!enabled && ids\.length > 0/);
    expect(HOOK).toMatch(/queryKey: mcLtTrackListQueryKey\(ids\)/);
    expect(HOOK).toMatch(/normalizeLeadIds\(leadIds\)/);
  });

  it("normalizeLeadIds makes the key stable under re-ordering, duplicates and blanks", () => {
    // This is WHY the Work list's filter and sort cannot cause a second fetch.
    const a = normalizeLeadIds(["b", "a", "c"]);
    const b = normalizeLeadIds(["c", "b", "a", "a", null, undefined, ""]);
    expect(a).toEqual(["a", "b", "c"]);
    expect(b).toEqual(a);
    expect(normalizeLeadIds(null)).toEqual([]);
    expect(normalizeLeadIds(undefined)).toEqual([]);
  });

  it("the hook and the chip reach the database only through the API file", () => {
    for (const [name, src] of [["hook", HOOK], ["chip", CHIP]]) {
      expect(src, name).not.toMatch(/supabaseClient/);
      expect(src, name).not.toMatch(/supabase\./);
      expect(src, name).not.toMatch(/base44/);
    }
    expect(HOOK).toMatch(/from "@\/lib\/mcLongTermTrackApi"/);
  });
});

describe("(a) the chip shows on MasterCare Long-Term leads ONLY", () => {
  it("renders nothing at all for any other payer", () => {
    expect(pipelineChip({ isMcLt: false, entry: null }).kind).toBe("none");
    // Even if an entry somehow arrived, isMcLt false still renders nothing.
    expect(pipelineChip({ isMcLt: false, entry: entryAt("wrap_packet") }).kind).toBe("none");
    expect(pipelineChip({}).kind).toBe("none");
    expect(pipelineChip().kind).toBe("none");
  });

  it("the teal chip names the stage, for every stage in the list", () => {
    for (const s of STAGES) {
      const chip = pipelineChip({ isMcLt: true, entry: entryAt(s.value) });
      expect(chip.kind, s.value).toBe("stage");
      expect(chip.text, s.value).toBe(`MasterCare Long-Term: ${s.label}`);
    }
  });

  it("an MC-LT lead with NO track gets the quieter 'not started' chip", () => {
    const chip = pipelineChip({ isMcLt: true, entry: null });
    expect(chip.kind).toBe("not_started");
    expect(chip.text).toBe("MC-LT: not started");
    expect(chip.title).toMatch(/has not been started/);
    // Same when the row came back without a stage.
    expect(pipelineChip({ isMcLt: true, entry: { lead_id: "l-1" } }).kind).toBe("not_started");
  });

  it("falls back to the JS stage list when the database label is missing", () => {
    const chip = pipelineChip({ isMcLt: true, entry: { lead_id: "l-1", stage: "wrap_packet" } });
    expect(chip.text).toBe("MasterCare Long-Term: Submit Wrap Packet");
  });

  it("the hover text carries the chase facts, never the navigator or a note", () => {
    const waiting = pipelineChip({
      isMcLt: true,
      entry: entryAt("wrap_packet", {
        wrap_submitted_at: "2026-11-10T18:00:00+00:00",
        last_attempt_at: "2026-11-17T18:00:00+00:00",
      }),
    });
    expect(waiting.title).toMatch(/Wrap packet with MasterCare for \d+ days?/);
    expect(waiting.title).toMatch(/Last follow-up Nov 17, 2026/);

    const quiet = pipelineChip({ isMcLt: true, entry: entryAt("verify_eligibility") });
    expect(quiet.title).toMatch(/No follow-up attempt logged yet/);
    expect(quiet.title).not.toMatch(/Wrap packet with MasterCare/);  // not submitted
  });

  it("an approved Wrap packet is no longer 'with MasterCare'", () => {
    const chip = pipelineChip({
      isMcLt: true,
      entry: entryAt("approved", {
        wrap_submitted_at: "2026-11-10T18:00:00+00:00",
        wrap_approved_at: "2026-11-14T18:00:00+00:00",
      }),
    });
    expect(chip.title).not.toMatch(/Wrap packet with MasterCare/);
  });

  it("the chip component paints the rule and nothing else decides it", () => {
    expect(CHIP).toMatch(/pipelineChip\(\{ isMcLt, entry \}\)/);
    expect(CHIP).toMatch(/if \(chip\.kind === "none"\) return null;/);
    expect(CHIP).toMatch(/teal/);
    // The stage list is not redefined in the component.
    for (const v of STAGE_VALUES) expect(CHIP, v).not.toContain(v);
    for (const secret of ["navigator_name", "navigator_phone", "navigator_email", "notes"]) {
      expect(CHIP, secret).not.toContain(secret);
    }
  });

  it("indexTrackList keys the one read by lead id", () => {
    const map = indexTrackList([entryAt("wrap_packet", { lead_id: "x" }), { stage: "no id" }, null]);
    expect(map.size).toBe(1);
    expect(map.get("x").stage).toBe("wrap_packet");
    expect(indexTrackList(null).size).toBe(0);
  });
});

describe("(c) the gate: the SAME one the lead page computes", () => {
  it("Pipeline reads the effective functional role and runs canUseMcLtTrack on it", () => {
    expect(PIPELINE).toMatch(/const \{ functionalRole: mcLtFunctionalRole \} = useAuth\(\);/);
    expect(PIPELINE).toMatch(/const mcLtRoleOk = canUseMcLtTrack\(mcLtFunctionalRole\);/);
    // Per lead, the payer half — the same helper the card's flag uses.
    expect(PIPELINE).toMatch(/isMCLongTermLead\(l, payerAliases\)/);
  });

  it("only the five primary roles qualify, and the list is the shared one", () => {
    const allowed = new Set(MC_LT_TRACK_ROLES);
    for (const r of ALL_ROLES) expect(canUseMcLtTrack(r), String(r)).toBe(allowed.has(r));
    expect(MC_LT_TRACK_ROLES).toHaveLength(5);
  });

  it("the payer half agrees with the card's: Recuperative and private pay are out", () => {
    expect(isMCLongTermLead({ payer_alias_id: MC_LONG_TERM.id }, ALIASES)).toBe(true);
    expect(isMCLongTermLead({ payer_alias_id: MC_RECUP.id }, ALIASES)).toBe(false);
    expect(isMCLongTermLead({ payer_alias_id: PRIVATE_FULL.id }, ALIASES)).toBe(false);
    expect(isMCLongTermLead({ payer_alias_id: null, payer_not_known: true }, ALIASES)).toBe(false);
  });

  it("even the payer-alias list is gated, so a disallowed login adds NO request", () => {
    // The alias list is needed only to tell which leads are MasterCare
    // Long-Term. Outside the five roles it is not fetched at all, so such a
    // login's pipeline makes exactly the requests it made before this PR.
    expect(PIPELINE).toMatch(
      /queryKey: \["payer-aliases"\],[\s\S]{0,160}?enabled: mcLtRoleOk,/,
    );
  });

  it("no MC-LT lead on the page means no request either", () => {
    expect(PIPELINE).toMatch(/if \(!mcLtRoleOk \|\| payerAliases\.length === 0\) return \[\];/);
    expect(HOOK).toMatch(/ids\.length > 0/);
  });
});

describe("(b) ONE read for the whole page, handed to all three views", () => {
  it("Pipeline calls the list hook exactly once", () => {
    expect([...PIPELINE.matchAll(/useMcLtTrackList\(/g)]).toHaveLength(1);
    expect(PIPELINE).toMatch(/const \{ byLead: mcLtByLead \} = useMcLtTrackList\(mcLtLeadIds, mcLtRoleOk\);/);
  });

  it("the per-lead reader is NOT used on the board (that would be one call per row)", () => {
    expect(PIPELINE).not.toMatch(/useMcLtTrack\b(?!List)/);
    expect(PIPELINE).not.toMatch(/mc_lt_track_get|fetchTrack/);
    for (const [name, src] of [["card", CARD], ["row", ROW], ["list", WORKLIST], ["focus", FOCUS]]) {
      expect(src, name).not.toMatch(/useQuery|useMcLtTrack/);
    }
  });

  it("the ids passed are the page's FULL lead set, not the filtered rows", () => {
    // Filtering and sorting happen downstream, in PipelineWorkList/Focus, so
    // they cannot change the query key.
    expect(PIPELINE).toMatch(/return leads\.filter\(\(l\) => isMCLongTermLead\(l, payerAliases\)\)\.map\(\(l\) => l\.id\)\.sort\(\);/);
    expect(WORKLIST).not.toMatch(/mcLtLeadIds|useMcLtTrackList/);
    expect(FOCUS).not.toMatch(/mcLtLeadIds|useMcLtTrackList/);
  });

  it("all three views get the same two props, and they default to empty", () => {
    for (const [name, src] of [["card", CARD], ["row", ROW]]) {
      expect(src, name).toMatch(/isMcLt = false/);
      expect(src, name).toMatch(/mcLtEntry = null/);
    }
    for (const [name, src] of [["list", WORKLIST], ["focus", FOCUS]]) {
      expect(src, name).toMatch(/mcLtLeadIdSet = EMPTY_SET/);
      expect(src, name).toMatch(/mcLtByLead = EMPTY_MAP/);
    }
    expect(PIPELINE).toMatch(/isMcLt=\{mcLtLeadIdSet\.has\(lead\.id\)\}/);      // board
    expect(WORKLIST).toMatch(/isMcLt=\{mcLtLeadIdSet\.has\(lead\.id\)\}/);      // work list
    expect(FOCUS).toMatch(/isMcLt=\{mcLtLeadIdSet\.has\(lead\.id\)\}/);         // focus
  });
});

describe("(d) lead.status, the columns and the SLA are untouched", () => {
  it("nothing added reads or writes lead.status", () => {
    for (const [name, src] of [["chip", CHIP], ["hook", HOOK]]) {
      expect(src, name).not.toMatch(/\.status\b/);
      expect(src, name).not.toMatch(/Lead\.update/);
    }
    // The row still derives its pipeline pill from lead.status exactly as
    // before — the chip sits beside it rather than replacing it.
    expect(ROW).toMatch(/const stageKey = normalizeStatus\(lead\.status\);/);
    expect(ROW).toMatch(/const stage = STAGE_MAP\[stageKey\];/);
  });

  it("the board's columns, side lanes and move handlers are as they were", () => {
    expect(PIPELINE).toMatch(/MAIN_STAGES, SIDE_LANES, STAGE_MAP, REASON_LABELS,/);
    expect(PIPELINE).toMatch(/stageMoveMutation\.mutate\(\{ lead, toStage \}\)/);
    expect(PIPELINE).toMatch(/const handleMoveLane = \(lead, laneKey\) => \{/);
    // No new column, and no stage move wired to the track.
    expect(PIPELINE).not.toMatch(/mc_lt_track_advance|advanceStage|mcLtStages/);
  });

  it("the SLA chip and the urgency sort are not touched", () => {
    expect(ROW).toMatch(/<SlaChip lead=\{lead\} \/>/);
    expect(CARD).toMatch(/<SlaChip lead=\{lead\} \/>/);
    expect(WORKLIST).toMatch(/sort === "newest"/);
    expect(WORKLIST).toMatch(/: compareUrgency,/);
    for (const [name, src] of [["chip", CHIP], ["hook", HOOK]]) {
      expect(src, name).not.toMatch(/SlaChip|compareUrgency|calcSlaStatus|snooze/);
    }
  });

  it("nothing here reaches billing, payouts, tasks, alerts or an edge function", () => {
    for (const [name, src] of [["chip", CHIP], ["hook", HOOK], ["migration", MIGRATION]]) {
      expect(src, name).not.toMatch(/billing|payroll|check_register|contractor_payment/i);
      expect(src, name).not.toMatch(/placement_payout|placementPayout/);
      expect(src, name).not.toMatch(/\btask\b|system_alert|functions\/v1/i);
    }
  });

  it("the conversion dialog and StageActions are not in this PR", () => {
    for (const f of ["src/components/leads/ConvertToResidentDialog.jsx", "src/components/pipeline/MoveToMenu.jsx"]) {
      expect(stripComments(read(f)), f).not.toMatch(/mcLt|mc_lt|MasterCareLongTerm/);
    }
  });

  it("adds no dependency", () => {
    const pkg = JSON.parse(read("package.json"));
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const imported of [
      ...[...HOOK.matchAll(/from "([^"@.][^"]*)"/g)].map((m) => m[1]),
      ...[...CHIP.matchAll(/from "([^"@.][^"]*)"/g)].map((m) => m[1]),
    ]) expect(all, imported).toHaveProperty(imported);
  });
});
