import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const mig = read("supabase/migrations/20261215065200_care_home_task_photo_add_helper.sql");
const rb = read("supabase/rollbacks/20261215065200_rollback_care_home_task_photo_add_helper.sql");

describe("care-home-files checklist / to-do photo: the one add helper", () => {
  it("the screens write the exact path the helper accepts", () => {
    // Both tabs now share src/lib/careHomeTasks.js (photoPath) since the 2026-12-15 rewrite.
    expect(read("src/lib/careHomeTasks.js")).toContain("`care-home/${taskId}/${now}-0.${ext}`");
    expect(read("src/lib/careHomeTasksApi.js")).toContain("photoPath(task.id, file)");
    // lower-case folder, a uuid of either case, <number>-0.<image type>, nothing else
    expect(mig).toContain("coalesce(p_name, '') !~ '^care-home/[^/]+/[^/]+$'");
    expect(mig).toContain("split_part(p_name, '/', 1) <> 'care-home'");
    expect(mig).toContain("'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'");
    const m = mig.match(/v_file !~ '([^']+)'/);
    const fileRe = new RegExp(m[1]);
    for (const ok of ["1765600000000-0.jpg", "1765600000000-0.jpeg", "1765600000000-0.png", "1765600000000-0.heic", "1765600000000-0.webp"]) expect(fileRe.test(ok)).toBe(true);
    for (const bad of ["1765600000000-0.pdf", "1765600000000.jpg", "x-0.jpg", "1765600000000-0.jpg.exe", "../1-0.jpg"]) expect(fileRe.test(bad)).toBe(false);
    // what the screens upload as: accept="image/*" and a Date.now() stamp
    expect(read("src/components/carehome/CareHomeTaskList.jsx")).toContain('accept="image/*"');
  });

  it("the overseer lock is judged FIRST, before the role list; a task that does not exist is refused for everyone", () => {
    const helper = mig.slice(mig.indexOf("create or replace function public.care_home_task_photo_can_add"), mig.indexOf("-- care-home-files insert:"));
    expect(helper.indexOf("overseer_lock_applies()")).toBeGreaterThan(-1);
    expect(helper.indexOf("overseer_lock_applies()")).toBeLessThan(helper.indexOf("batch_c_seat"));
    expect(helper).toMatch(/batch_c_seat\([^)]*\)\s*and exists \(select 1 from public\.task t where t\.id = v_task\)/);
  });

  it("overseer_can_add_object keeps search_path = public, pg_temp (the #1499 hardening is not undone), in the migration AND the rollback", () => {
    for (const t of [mig, rb]) {
      const fn = t.slice(t.indexOf("create or replace function public.overseer_can_add_object"));
      expect(fn).toMatch(/security definer set search_path = public, pg_temp as \$\$/);
      expect(fn).not.toMatch(/set search_path = public as/);
    }
    expect(mig).toMatch(/care_home_task_photo_can_add\(p_name text\)\s*returns boolean language plpgsql stable security definer set search_path to 'public', 'pg_temp'/);
  });

  it("the role list is ONE array, home_admin only; caregivers are not in it", () => {
    const m = mig.match(/batch_c_seat\(array\[([^\]]*)\]/);
    expect(m[1].replace(/\s/g, "")).toBe("'home_admin'");
    expect(mig).not.toMatch(/array\[[^\]]*(caregiver|care_home_staff)/);
  });

  it("overseers are limited to her work homes (own + cover) through overseer__home_ok, by the task's home", () => {
    expect(mig).toContain("public.overseer_lock_applies()");
    expect(mig).toContain("select t.facility_id into v_facility from public.task t where t.id = v_task");
    expect(mig).toContain("public.overseer__home_ok(v_facility)");
  });

  it("the insert policy keeps both existing arms and adds only the helper; reads / updates / deletes are untouched", () => {
    expect(mig).toContain("(select public.storage_can_add_care_home_file(name)) or public.task_attachment_can_add(name)");
    expect(mig).toContain("(select public.care_home_task_photo_can_add(name))");
    expect(mig).not.toMatch(/create policy private_buckets_care_home_files_(select|update|delete)/);
    expect(mig).toMatch(/care_home_task_photo_can_add[\s\S]*storage_is_staff_document/);
  });

  it("overseer_can_add_object keeps live's other branches and adds only care-home-files", () => {
    expect(mig).toContain("when p_bucket = 'resident-documents' then public.overseer_can_access_resident(split_part(p_name, '/', 1))");
    expect(mig).toContain("when p_bucket = 'walkthrough-photos' then true");
    expect(mig).toContain("when p_bucket = 'task-attachments' then true");
    expect(mig).toContain("when p_bucket = 'care-home-files' then public.care_home_task_photo_can_add(p_name)");
  });

  it("definer functions revoke PUBLIC and anon; the rollback restores the policy and the function before dropping the helper", () => {
    expect(mig).toContain("revoke all on function public.care_home_task_photo_can_add(text) from public, anon;");
    expect(mig).toContain("revoke all on function public.overseer_can_add_object(text,text) from public, anon;");
    expect(rb.indexOf("create policy private_buckets_care_home_files_insert")).toBeLessThan(rb.indexOf("drop function if exists public.care_home_task_photo_can_add"));
    expect(rb).not.toContain("care_home_task_photo_can_add(name)");
  });

  it("the stamp is above the live ledger max read 2026-12-15 (20261215064000) and keeps the support-attachments branch of 20261214223000", () => {
    expect("20261215065200" > "20261215064000").toBe(true);
    expect(mig).toContain("when p_bucket = 'support-attachments' then exists (");
    expect(rb).toContain("when p_bucket = 'support-attachments' then exists (");
    const dupes = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.startsWith("20261215065200"));
    expect(dupes).toHaveLength(1);
  });
});
