import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const mig = read("supabase/migrations/20261212194750_care_home_task_photo_add_helper.sql");
const rb = read("supabase/rollbacks/20261212194750_rollback_care_home_task_photo_add_helper.sql");

describe("care-home-files checklist / to-do photo: the one add helper", () => {
  it("the screens write the exact path the helper accepts", () => {
    for (const f of ["src/components/carehome/ChecklistTab.jsx", "src/components/carehome/ToDoTab.jsx"]) {
      expect(read(f)).toContain("`care-home/${taskId}/${Date.now()}-0.${ext}`");
    }
    const re = /^care-home\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^/]+$/i;
    expect(mig).toContain("^care-home/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$");
    expect(re.test("care-home/3f2b8c1e-1111-4222-8333-444455556666/1765600000000-0.jpg")).toBe(true);
    expect(re.test("care-home/x/y/z.jpg")).toBe(false);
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

  it("the stamp sits between the live ledger max (20261212194700) and the first private-bucket flip (20261212194800)", () => {
    expect("20261212194750" > "20261212194700" && "20261212194750" < "20261212194800").toBe(true);
    const dupes = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.startsWith("20261212194750"));
    expect(dupes).toHaveLength(1);
  });
});
