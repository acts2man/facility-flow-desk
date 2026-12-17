// Task attachments live in the PRIVATE bucket task-attachments (migration 20261211150000). Pins: the bucket mapping, ONE folder rule
// ({task id}/..., no staging folder), create-the-task-first for the create dialog, the fallback when the bucket does not exist yet (deploy
// order), signing of NEW files while OLD public links stay plain links, the call sites in Tasks.jsx, the migration's text, and that staff
// documents and correction copies still use care-home-files.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const upload = vi.fn();
const list = vi.fn(async () => ({ data: [] }));
const getSession = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: { getSession: (...a) => getSession(...a) },
    storage: {
      from: (bucket) => ({
        upload: (...a) => upload(bucket, ...a),
        list: (...a) => list(bucket, ...a),
        getPublicUrl: (path) => ({ data: { publicUrl: `https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/${bucket}/${path}` } }),
      }),
    },
  },
}));

import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import * as taskUpload from "@/lib/taskAttachmentUpload";
import { uploadTaskAttachment, attachFilesToCreatedTask, isBucketMissingError, TASK_ATTACHMENT_BUCKET } from "@/lib/taskAttachmentUpload";
import { SIGN_ON_READ_BUCKETS, needsSigning, resolveStorageUrl, clearSignedUrlCache } from "@/lib/storageUrls";

const file = { name: "shot 1.png", type: "image/png", size: 10 };
const TASK_ID = "a0000000-0000-0000-0000-000000000001";
const read = (p) => readFileSync(p, "utf8");

beforeEach(() => {
  upload.mockReset(); list.mockClear(); getSession.mockReset(); clearSignedUrlCache();
  upload.mockResolvedValue({ error: null });
});

describe("bucket mapping", () => {
  it("a task attachment goes to task-attachments, under the folder it was given", async () => {
    const res = await uploadTaskAttachment(file, { folder: TASK_ID });
    expect(res.success).toBe(true);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0]).toBe("task-attachments");
    expect(upload.mock.calls[0][1]).toMatch(new RegExp(`^${TASK_ID}/\\d+-shot_1\\.png$`));
    expect(res.bucket).toBe(TASK_ATTACHMENT_BUCKET);
    expect(res.file_url).toContain("/object/public/task-attachments/");
  });
  it("staff documents STILL go to care-home-files", async () => {
    await uploadFileToSupabase(file, "uploadStaffDocument", { staffId: "s1" });
    expect(upload.mock.calls[0][0]).toBe("care-home-files");
    expect(upload.mock.calls[0][1]).toMatch(/^s1\//);
  });
  it("the other buckets in the map are unchanged", async () => {
    for (const [fn, bucket] of [["uploadResidentDocument", "resident-documents"], ["uploadLeadDocument", "resident-documents"], ["uploadDischargepaperwork", "discharge-paperwork"],
      ["uploadCareHomeActivity", "care-home-activity"], ["uploadFacilityImage", "facility-images"], ["uploadResidentPhotoToSupabase", "resident-photos"]]) {
      upload.mockClear();
      await uploadFileToSupabase(file, fn, { resident_id: "r1" });
      expect(upload.mock.calls[0][0]).toBe(bucket);
    }
  });
});

describe("one folder rule: {task id}/{file}, nothing else", () => {
  it("there is no staging folder helper any more, and no code that builds a {login id}/{uuid} path", () => {
    expect(taskUpload.newStagingFolder).toBeUndefined();
    expect(read("src/lib/taskAttachmentUpload.js")).not.toMatch(/getSession|auth\.getUser|randomUUID/);
  });
  it("the path the app writes always satisfies the database's path shape (two levels, plain file name): the recovery listing in uploadFileToSupabase can find it", async () => {
    for (const name of ["shot 1.png", "../../x.png", "a/b.png", ".hidden", "Résumé (final).pdf"]) {
      upload.mockClear();
      await uploadTaskAttachment({ ...file, name }, { folder: TASK_ID });
      expect(upload.mock.calls[0][1]).toMatch(new RegExp(`^${TASK_ID}/[a-z0-9][a-z0-9._-]*$`, "i"));
      expect(upload.mock.calls[0][1].split("/").length).toBe(2);
    }
  });
});

describe("create-task dialog: the task is created FIRST, then its files go into its own folder", () => {
  const entryOf = (name) => ({ name, url: `https://x/storage/v1/object/public/task-attachments/${TASK_ID}/${name}`, uploaded_at: "t", uploaded_by: "me@x" });
  it("uploads into {task id}/ and writes ALL entries in one update", async () => {
    const up = vi.fn(async (f, { folder }) => ({ success: true, filename: f.name, file_url: `https://x/storage/v1/object/public/task-attachments/${folder}/${f.name}` }));
    const update = vi.fn(async () => ({}));
    const r = await attachFilesToCreatedTask({ task: { id: TASK_ID }, files: [{ name: "a.png" }, { name: "b.png" }], uploadedBy: "me@x", nowIso: "t", update, upload: up });
    expect(up.mock.calls.map((c) => c[1].folder)).toEqual([TASK_ID, TASK_ID]);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0]).toBe(TASK_ID);
    expect(update.mock.calls[0][1].attachments.map((a) => a.name)).toEqual(["a.png", "b.png"]);
    expect(r.failed).toEqual([]);
    expect(r.attachments[0]).toEqual(entryOf("a.png"));
  });
  it("one upload fails: the others are still saved on the task and the failed one is NAMED (never thrown, so the task is not filed twice)", async () => {
    const up = vi.fn(async (f) => (f.name === "bad.png" ? { success: false, error: "too big" } : { success: true, filename: f.name, file_url: `https://x/${f.name}` }));
    const update = vi.fn(async () => ({}));
    const r = await attachFilesToCreatedTask({ task: { id: TASK_ID }, files: [{ name: "ok.png" }, { name: "bad.png" }], nowIso: "t", update, upload: up });
    expect(r.attachments.map((a) => a.name)).toEqual(["ok.png"]);
    expect(r.failed).toEqual([{ name: "bad.png", error: "too big" }]);
    expect(update.mock.calls[0][1].attachments.map((a) => a.name)).toEqual(["ok.png"]);
  });
  it("an upload that THROWS is reported, not thrown", async () => {
    const up = vi.fn(async () => { throw new Error("network"); });
    const update = vi.fn();
    const r = await attachFilesToCreatedTask({ task: { id: TASK_ID }, files: [{ name: "a.png" }], nowIso: "t", update, upload: up });
    expect(r).toEqual({ attachments: [], failed: [{ name: "a.png", error: "network" }] });
    expect(update).not.toHaveBeenCalled();
  });
  it("every upload fails: the task is not updated at all", async () => {
    const up = vi.fn(async () => ({ success: false, error: "nope" }));
    const update = vi.fn();
    const r = await attachFilesToCreatedTask({ task: { id: TASK_ID }, files: [{ name: "a.png" }, { name: "b.png" }], nowIso: "t", update, upload: up });
    expect(r.failed.length).toBe(2); expect(update).not.toHaveBeenCalled();
  });
  it("the update fails after the bytes are uploaded: every file is reported as NOT attached (the list on the task is the truth)", async () => {
    const up = vi.fn(async (f) => ({ success: true, filename: f.name, file_url: `https://x/${f.name}` }));
    const update = vi.fn(async () => { throw new Error("rls"); });
    const r = await attachFilesToCreatedTask({ task: { id: TASK_ID }, files: [{ name: "a.png" }], nowIso: "t", update, upload: up });
    expect(r.attachments).toEqual([]);
    expect(r.failed).toEqual([{ name: "a.png", error: "rls" }]);
  });
  it("no files: nothing uploaded, nothing updated", async () => {
    const update = vi.fn(); const up = vi.fn();
    expect(await attachFilesToCreatedTask({ task: { id: TASK_ID }, files: [], nowIso: "t", update, upload: up })).toEqual({ attachments: [], failed: [] });
    expect(update).not.toHaveBeenCalled(); expect(up).not.toHaveBeenCalled();
  });
});

describe("deploy order: code live before the migration", () => {
  it("bucket missing -> falls back to the OLD bucket, same folder", async () => {
    upload.mockImplementation(async (bucket) => (bucket === "task-attachments" ? { error: { message: "Bucket not found" } } : { error: null }));
    const res = await uploadTaskAttachment(file, { folder: TASK_ID });
    expect(res.success).toBe(true);
    expect(upload.mock.calls.map((c) => c[0])).toEqual(["task-attachments", "care-home-files"]);
    expect(upload.mock.calls[1][1]).toMatch(new RegExp(`^${TASK_ID}/`));
  });
  it("a row-security refusal is NEVER retried in the old bucket (an overseer must not be pushed into staff documents)", async () => {
    upload.mockResolvedValue({ error: { message: "new row violates row-level security policy" } });
    const res = await uploadTaskAttachment(file, { folder: TASK_ID });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/row-level security/);
    expect(upload.mock.calls.map((c) => c[0])).toEqual(["task-attachments"]);
  });
  it("only a missing bucket counts", () => {
    expect(isBucketMissingError("Bucket not found")).toBe(true);
    expect(isBucketMissingError("The resource was not found")).toBe(false);
    expect(isBucketMissingError("new row violates row-level security policy")).toBe(false);
    expect(isBucketMissingError(undefined)).toBe(false);
  });
});

describe("opening attachments: OLD and NEW", () => {
  const BASE = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public";
  const OLD = `${BASE}/care-home-files/${TASK_ID}/1700-old.png`;
  const NEW = `${BASE}/task-attachments/${TASK_ID}/1800-new.png`;
  it("task-attachments and care-home-files are both on the sign-on-read list (private-buckets PR B3)", () => {
    expect(SIGN_ON_READ_BUCKETS.has("task-attachments")).toBe(true);
    expect(SIGN_ON_READ_BUCKETS.has("care-home-files")).toBe(true);
  });
  it("an OLD attachment (public link, care-home-files) is now signed in its own bucket and path", async () => {
    expect(needsSigning(OLD)).toBe(true);
    const signer = vi.fn(async () => "https://signed.example/old?token=1");
    expect(await resolveStorageUrl(OLD, { signer })).toBe("https://signed.example/old?token=1");
    expect(signer.mock.calls[0].slice(0, 2)).toEqual(["care-home-files", `${TASK_ID}/1700-old.png`]);
  });
  it("a NEW attachment is signed, in the right bucket and path, even though it is stored in the public-link shape", async () => {
    expect(needsSigning(NEW)).toBe(true);
    const signer = vi.fn(async () => "https://signed.example/x?token=1");
    expect(await resolveStorageUrl(NEW, { signer })).toBe("https://signed.example/x?token=1");
    expect(signer.mock.calls[0].slice(0, 2)).toEqual(["task-attachments", `${TASK_ID}/1800-new.png`]);
  });
  it("if signing fails the stored link is returned (never a blank chip)", async () => {
    const signer = vi.fn(async () => { throw new Error("nope"); });
    expect(await resolveStorageUrl(NEW, { signer })).toBe(NEW);
  });
});

describe("Tasks.jsx wiring (source pins)", () => {
  const tasks = read("src/pages/Tasks.jsx");
  it("the three task Attach entry points go through uploadTaskAttachment / attachFilesToCreatedTask", () => {
    expect(tasks.match(/uploadTaskAttachment\(/g).length).toBe(2);
    expect(tasks).toMatch(/uploadTaskAttachment\(file, \{ folder: task\.id \}\)/);   // card / detail Attach
    expect(tasks).toMatch(/uploadTaskAttachment\(file, \{ folder: taskId \}\)/);     // composer + paste-a-screenshot
    expect(tasks).toMatch(/await attachFilesToCreatedTask\(\{/);                      // create-task dialog
  });
  it("create-task dialog: files picked on ANY task type (not only Error Found) are uploaded after the task exists", () => {
    expect(tasks).toMatch(/if \(attachmentFiles\.length > 0\) \{\s*const saved = await attachFilesToCreatedTask/);
    expect(tasks).not.toMatch(/isError && attachmentFiles/);
  });
  it("create-task dialog: the files are uploaded AFTER Task.create, never before, and are never sent in the insert", () => {
    const iCreate = tasks.indexOf("const created = await base44.entities.Task.create({");
    const iAttach = tasks.indexOf("await attachFilesToCreatedTask({");
    expect(iCreate).toBeGreaterThan(0);
    expect(iAttach).toBeGreaterThan(iCreate);
    const insertBlock = tasks.slice(iCreate, iAttach);
    expect(insertBlock).not.toMatch(/attachments/);
    expect(tasks).not.toMatch(/newStagingFolder/);
  });
  it("copy-for-correction STAYS in care-home-files (the live RPC error_correction_attachments only accepts that URL shape) and signs a new report attachment before reading it", () => {
    expect(tasks).toMatch(/upload: \(file, params\) => uploadFileToSupabase\(file, "uploadStaffDocument", params\)/);
    expect(tasks).toMatch(/newFolderId: \(\) => crypto\.randomUUID\(\)/);
    expect(tasks).toMatch(/fetch\(await resolveStorageUrl\(url\)\)/);
  });
  it("both places that SHOW a task attachment use TaskAttachmentLink (no raw href={f.url})", () => {
    expect(tasks.match(/<TaskAttachmentLink/g).length).toBe(2);
    expect(tasks).not.toMatch(/href=\{f\.url\}/);
  });
  it("the staff documents tab still uploads to care-home-files", () => {
    expect(read("src/components/workforce/StaffDocumentsTab.jsx")).toMatch(/uploadFileToSupabase\(file, "uploadStaffDocument"/);
  });
});

describe("migration text pins", () => {
  const mig = read("supabase/migrations/20261211150000_task_attachments_bucket.sql");
  const code = mig.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");   // SQL without the comment lines
  it("the bucket is private with today's (no) limits", () => {
    expect(mig).toMatch(/values \('task-attachments', 'task-attachments', false, null, null\)/);
  });
  it("INSERT and SELECT policies only; never UPDATE / DELETE / ALL on storage.objects", () => {
    expect(mig.match(/create policy \w+ on storage\.objects/g).length).toBe(2);
    expect(mig).toMatch(/for insert to authenticated/);
    expect(mig).toMatch(/for select to authenticated/);
    expect(mig).not.toMatch(/for (update|delete|all)\b/);
  });
  it("the visibility helpers are SECURITY INVOKER (task row security decides) and never definer", () => {
    for (const fn of ["task_attachment_task_visible", "task_attachment_can_add", "task_attachment_can_read"]) {
      const body = mig.slice(mig.indexOf(`function public.${fn}(`)).split("$$;")[0];
      expect(body).toMatch(/security invoker/);
      expect(body).not.toMatch(/security definer/);
    }
  });
  it("NOTHING in a task or comment attachment list can grant access: no helper reads task.attachments / task_comment, no staging-folder rule", () => {
    expect(code).not.toMatch(/task_comment/);
    expect(code).not.toMatch(/\battachments\b\s*(->|\))/);              // no jsonb read of an attachments column
    expect(code).not.toMatch(/jsonb_array_elements|\burl\b/);
    expect(code).not.toMatch(/referenced_visible/);
    expect(code).not.toMatch(/auth\.uid\(\)::text/);                     // no "first folder = my own login id" rule
  });
  it("the write path shape is exactly {uuid}/{plain file}", () => {
    expect(code).toMatch(/\^\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{12\}\/\[a-z0-9\]\[a-z0-9\._-\]\*\$/);
    expect(code).toMatch(/task_attachment_path_ok\(p_name\)\s+and public\.task_attachment_task_visible\(p_name\)/);
  });
  it("the lock keeps care-home-files / discharge-paperwork closed and only adds the new bucket", () => {
    expect(mig).toMatch(/when p_bucket = 'care-home-files' then false/);
    expect(mig).toMatch(/when p_bucket = 'discharge-paperwork' then false/);
    expect(mig).toMatch(/when p_bucket = 'task-attachments' then true/);
    expect(mig).not.toMatch(/'care-home-files' then true/);
  });
  it("no migration or policy touches care-home-files other than the unchanged `then false` line", () => {
    const hits = mig.split("\n").filter((l) => l.includes("care-home-files") && !l.trim().startsWith("--"));
    expect(hits.length).toBe(1);
  });
  it("the old stamp is gone everywhere and the new one sorts after the live ledger max (20261211140500) and the newest open PR stamp seen (20261211143000)", () => {
    expect("20261211150000" > "20261211143000").toBe(true);
    for (const f of ["src/lib/supabaseStorageClient.js", "src/lib/storageUrls.js", "src/lib/taskAttachmentUpload.js", "supabase/tests/task_attachments_bucket/run_proof.sh",
      "supabase/rollbacks/20261211150000_rollback_task_attachments_bucket.sql", "src/lib/__tests__/taskAttachmentBucket.test.js"]) {
      expect(read(f)).not.toContain(["2026121113", "4800"].join(""));   // the first stamp, built in two pieces so this file does not contain it
    }
  });
  it("the rollback tells the operator to roll the CODE back first", () => {
    expect(read("supabase/rollbacks/20261211150000_rollback_task_attachments_bucket.sql")).toMatch(/ROLL THE CODE BACK FIRST/);
  });
});
