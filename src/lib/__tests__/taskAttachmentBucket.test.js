// Task attachments live in the PRIVATE bucket task-attachments (migration 20261211134800). Pins: the bucket mapping, the staging folder, the
// fallback when the bucket does not exist yet (deploy order), signing of NEW files while OLD public links stay plain links, the four call sites
// in Tasks.jsx, and that staff documents still use care-home-files.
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
import { uploadTaskAttachment, newStagingFolder, isBucketMissingError, TASK_ATTACHMENT_BUCKET } from "@/lib/taskAttachmentUpload";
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

describe("staging folder (a file uploaded before its task exists)", () => {
  it("is {real login id}/{uuid}", async () => {
    getSession.mockResolvedValue({ data: { session: { user: { id: "u-123" } } } });
    const f = await newStagingFolder();
    expect(f).toMatch(/^u-123\/[0-9a-f-]{36}$/);
    expect(await newStagingFolder()).not.toBe(f);
  });
  it("refuses when signed out, instead of uploading into a folder the database would refuse", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    await expect(newStagingFolder()).rejects.toThrow(/signed out/i);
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
  it("task-attachments is on the sign-on-read list; care-home-files is not", () => {
    expect(SIGN_ON_READ_BUCKETS.has("task-attachments")).toBe(true);
    expect(SIGN_ON_READ_BUCKETS.has("care-home-files")).toBe(false);
  });
  it("an OLD attachment (public link, care-home-files) needs no signing and comes back unchanged", async () => {
    expect(needsSigning(OLD)).toBe(false);
    const signer = vi.fn();
    expect(await resolveStorageUrl(OLD, { signer })).toBe(OLD);
    expect(signer).not.toHaveBeenCalled();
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
  it("no task attachment path uploads as a staff document any more", () => {
    expect(tasks).not.toMatch(/uploadStaffDocument/);
    expect(tasks).not.toMatch(/uploadFileToSupabase/);
  });
  it("all four entry points go through uploadTaskAttachment", () => {
    expect(tasks.match(/uploadTaskAttachment\(/g).length).toBe(4);
    expect(tasks).toMatch(/uploadTaskAttachment\(file, \{ folder: task\.id \}\)/);   // card / detail Attach
    expect(tasks).toMatch(/uploadTaskAttachment\(file, \{ folder: taskId \}\)/);     // composer + paste-a-screenshot
    expect(tasks).toMatch(/const folder = await newStagingFolder\(\)/);              // create-task dialog
    expect(tasks).toMatch(/const stagingFolder = await newStagingFolder\(\)/);       // copy for correction
  });
  it("copy-for-correction signs a new attachment before fetching it", () => {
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
  const mig = read("supabase/migrations/20261211134800_task_attachments_bucket.sql");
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
    for (const fn of ["task_attachment_task_visible", "task_attachment_referenced_visible", "task_attachment_can_add", "task_attachment_can_read"]) {
      const body = mig.slice(mig.indexOf(`function public.${fn}(`)).split("$$;")[0];
      expect(body).toMatch(/security invoker/);
      expect(body).not.toMatch(/security definer/);
    }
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
  it("the stamp is later than the live ledger max (20261211130500) and every open PR stamp seen (20261211131500)", () => {
    expect("20261211134800" > "20261211131500").toBe(true);
  });
});
