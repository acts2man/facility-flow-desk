// The maintenance choice on the walkthrough ("I'll handle it" / "Forward to leadership").
// Pure rules, the saved draft, and static pins that keep the client and migration 20261204012000 in step.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  MAINTENANCE_ROUTES, ROUTE_LABELS, ROUTE_MISSING_MESSAGE, showsRouteChoice, pickedRoute, statusPatch,
  itemBlocker, firstBlocker, mergeAnswer, mergeAnswers, answersToArray, saveDraft, loadDraft,
} from "@/lib/overseerWalkthroughLogic";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIGRATION = "supabase/migrations/20261204012000_walkthrough_maintenance_route.sql";
const ROLLBACK = "supabase/rollbacks/20261204012000_rollback_walkthrough_maintenance_route.sql";

const maint = { id: "m1", category: "maintenance", photo_requirement: "optional", label: "Smoke detectors" };
const safety = { id: "s1", category: "safety", photo_requirement: "optional", label: "Exits clear" };

describe("when the choice shows and what it blocks", () => {
  it("only a maintenance item answered Needs attention or Not met shows the choice", () => {
    expect(showsRouteChoice(maint, { status: "needs_attention" })).toBe(true);
    expect(showsRouteChoice(maint, { status: "not_met" })).toBe(true);
    expect(showsRouteChoice(maint, { status: "met" })).toBe(false);
    expect(showsRouteChoice(maint, { status: "na" })).toBe(false);
    expect(showsRouteChoice(maint, {})).toBe(false);
    expect(showsRouteChoice(safety, { status: "not_met" })).toBe(false);
  });
  it("neither box is ever assumed: an empty, missing or unknown value is 'not picked'", () => {
    expect(pickedRoute({ status: "not_met" })).toBeNull();
    expect(pickedRoute({ maintenance_route: null })).toBeNull();
    expect(pickedRoute({ maintenance_route: "" })).toBeNull();
    expect(pickedRoute({ maintenance_route: "everyone" })).toBeNull();
    expect(pickedRoute({ maintenance_route: "self" })).toBe("self");
    expect(pickedRoute({ maintenance_route: "refer" })).toBe("refer");
  });
  it("a maintenance finding with no pick blocks moving on and says why; a pick, or another item, does not", () => {
    expect(itemBlocker(maint, { status: "needs_attention" })).toBe(ROUTE_MISSING_MESSAGE);
    expect(itemBlocker(maint, { status: "not_met", maintenance_route: "bogus" })).toBe(ROUTE_MISSING_MESSAGE);
    expect(itemBlocker(maint, { status: "needs_attention", maintenance_route: "self" })).toBeNull();
    expect(itemBlocker(maint, { status: "not_met", maintenance_route: "refer" })).toBeNull();
    expect(itemBlocker(maint, { status: "met" })).toBeNull();
    expect(itemBlocker(safety, { status: "not_met" })).toBeNull();
    const b = firstBlocker([safety, maint], { s1: { status: "not_met" }, m1: { status: "needs_attention" } });
    expect(b.item.id).toBe("m1");
    expect(b.message).toBe(ROUTE_MISSING_MESSAGE);
  });
  it("the photo rule still comes first and is unchanged", () => {
    const needsPhoto = { ...maint, photo_requirement: "required" };
    expect(itemBlocker(needsPhoto, { status: "not_met", photo_paths: [] })).toMatch(/photo/);
    expect(itemBlocker(needsPhoto, { status: "not_met", photo_paths: ["p"] })).toBe(ROUTE_MISSING_MESSAGE);
  });
  it("pressing a status that needs no pick clears a stale pick; one that needs a pick keeps it", () => {
    const answer = { status: "needs_attention", maintenance_route: "self" };
    expect(statusPatch(maint, answer, "met")).toEqual({ status: "met", maintenance_route: null });
    expect(statusPatch(maint, answer, "na")).toEqual({ status: "na", maintenance_route: null });
    expect(statusPatch(maint, answer, "not_met")).toEqual({ status: "not_met" });
    expect(statusPatch(maint, { status: "met" }, "needs_attention")).toEqual({ status: "needs_attention" });
    expect(statusPatch(safety, { status: "not_met" }, "met")).toEqual({ status: "met" });
  });
});

describe("the pick survives a saved draft and reaches the server", () => {
  const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
  it("goes through mergeAnswer, the local draft, mergeAnswers and answersToArray without being dropped", () => {
    let map = mergeAnswer({}, "m1", { status: "needs_attention" });
    map = mergeAnswer(map, "m1", { maintenance_route: "refer" });
    const storage = memory();
    saveDraft(storage, "d1", { answers: map });
    const restored = loadDraft(storage, "d1").answers;
    expect(restored.m1.maintenance_route).toBe("refer");
    // server copy (older, no pick) under local: local wins, so the pick is kept
    const merged = mergeAnswers([{ item_id: "m1", status: "needs_attention", maintenance_route: null }], restored);
    expect(merged.m1.maintenance_route).toBe("refer");
    expect(answersToArray(merged)[0]).toMatchObject({ item_id: "m1", status: "needs_attention", maintenance_route: "refer" });
  });
  it("a pick the server returned (walkthrough_get) is kept when nothing local overrides it", () => {
    const merged = mergeAnswers([{ item_id: "m1", status: "not_met", maintenance_route: "self" }], {});
    expect(merged.m1.maintenance_route).toBe("self");
  });
  it("clearing sends an explicit null so the server stores nothing", () => {
    const map = mergeAnswer({ m1: { item_id: "m1", status: "needs_attention", maintenance_route: "self" } }, "m1", statusPatch(maint, { status: "needs_attention", maintenance_route: "self" }, "met"));
    expect(answersToArray(map)[0]).toMatchObject({ status: "met", maintenance_route: null });
  });
});

describe("client and migration say the same thing", () => {
  const sql = read(MIGRATION);
  it("stamp, file names and the two values", () => {
    expect(path.basename(MIGRATION)).toMatch(/^20261204012000_/);
    expect(MAINTENANCE_ROUTES).toEqual(["self", "refer"]);
    expect(sql).toContain("check (maintenance_route in ('self', 'refer'))");
    expect(sql).toContain("v_route not in ('self', 'refer')");
    expect(fs.existsSync(path.join(root, ROLLBACK))).toBe(true);
  });
  it("the words on the boxes are the words in the database's refusal", () => {
    expect(ROUTE_LABELS).toEqual({ self: "I'll handle it", refer: "Forward to leadership" });
    expect(sql).toContain(`Choose "I''ll handle it" or "Forward to leadership"`);
    expect(sql).toContain("Decide: handle it yourself or forward it to leadership.");
  });
  it("only a forward creates the repair row, the Maintenance alert and the Maintenance notice", () => {
    expect(sql).toContain("v_member_route := coalesce(r.category = 'maintenance' and r.maintenance_route = 'refer', false);");
    expect(sql).toContain("v_assignee := case when v_member_route then v_repair_owner else w.overseer_id end;");
    expect(sql).toContain("if v_member_route then\n      insert into public.overseer_repair_state");
    expect(sql).toContain("if v_member_route then\n        insert into public.system_alert");
    expect(sql).toContain("where v_member_route and m.active");
    // the old unconditional routing is gone
    expect(sql).not.toContain("case when r.category = 'maintenance' then v_repair_owner");
  });
  it("the refusal runs before the practice branch and the red alert for the home director is not conditional on the route", () => {
    expect(sql.indexOf("v_miss_n > 0")).toBeGreaterThan(0);
    expect(sql.indexOf("v_miss_n > 0")).toBeLessThan(sql.indexOf("if w.is_practice then"));
    expect(sql).toMatch(/if r\.urgent then\s+v_urgent := v_urgent \+ 1;/);
  });
  it("closing the task clears the red alert, through the answer's task link, for walkthrough_urgent alerts only", () => {
    expect(sql).toContain("after update of status on public.task");
    expect(sql).toContain("new.task_type = 'walkthrough_item' and new.status = 'approved' and old.status is distinct from 'approved'");
    expect(sql).toContain("a.task_id = new.id");
    expect(sql).toContain("al.alert_type = 'walkthrough_urgent'");
    expect(sql).toContain("al.source_entity_id = a.id::text");
  });
  it("locked down and reloaded; no money table, no email switch, no person's name", () => {
    expect(sql).toContain("revoke all on function public.task_walkthrough_item_clear_urgent_alert() from public, anon, authenticated;");
    for (const fn of ["walkthrough_save_answers(uuid, jsonb)", "walkthrough_get(uuid)", "walkthrough_submit(uuid)"]) {
      expect(sql).toContain(`revoke all on function public.${fn} from public, anon;`);
    }
    expect(sql.trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
    expect(read(ROLLBACK).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
    // code only: the header comment says the switch is left alone, so strip comments before looking
    const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    for (const banned of ["accounting_", "billing_", "payment", "payout", "invoice", "urgent_email_enabled", "insert into public.overseer_portal_settings", "Troy"]) {
      expect(code, banned).not.toContain(banned);
    }
    for (const f of [MIGRATION, ROLLBACK, "src/components/overseer/MaintenanceRoutePicker.jsx"]) expect(read(f)).not.toMatch(/Troy|Johnson/);
  });
  it("the contract no longer says maintenance always goes to the Primary", () => {
    const doc = read("docs/overseer-portal/CONTRACT.md");
    expect(doc).not.toMatch(/`maintenance` to the\s+Maintenance Primary\./);
    expect(doc).toContain("maintenance_route");
    expect(doc).toContain("Forward to leadership");
  });
});
