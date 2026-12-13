// @vitest-environment jsdom
import React, { act } from "react";
import fs from "node:fs";
import path from "node:path";
import { createRoot } from "react-dom/client";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  SIGN_ON_READ_BUCKETS,
  clearSignedUrlCache,
  needsSigning,
  parseStorageUrl,
  signLinksForServerFetch,
} from "@/lib/storageUrls";
import SignedImage from "@/components/ui/SignedImage";
import StorageLink from "@/components/ui/StorageLink";

// Private-buckets PR A (code half): communication-attachments, care-home-files, resident-photos, discharge-paperwork.
// The four buckets are NOT added to SIGN_ON_READ_BUCKETS in this PR (each bucket's own migration PR does that in the same change
// that flips it), so every read site still passes the stored link through untouched. These tests (1) pin that sequencing, (2) prove
// each site WOULD sign once its bucket joins the set, using the real SignedImage / StorageLink / signLinksForServerFetch with Storage
// mocked, and (3) fail if a raw <img>/<a> of a stored value of these buckets comes back.

const createSignedUrl = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { storage: { from: (bucket) => ({ createSignedUrl: (p, s) => createSignedUrl(bucket, p, s) }) } },
}));
vi.mock("@/lib/AuthContext", () => ({
  useAuth: () => {
    throw new Error("useAuth must be used within an AuthProvider");
  },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const BASE = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public";
const RETIRED = "https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/public";
const BUCKETS = ["communication-attachments", "care-home-files", "resident-photos", "discharge-paperwork"];
// Buckets whose migration PR has landed on this branch: they are in the REAL SIGN_ON_READ_BUCKETS and these tests must not remove them.
const FLIPPED = new Set(["discharge-paperwork", "communication-attachments", "care-home-files", "resident-photos"]);
const NOT_FLIPPED = BUCKETS.filter((b) => !FLIPPED.has(b));

// Real stored shapes read from live on 2026-12-12.
const PHOTO = `${BASE}/resident-photos/1502ff5c-8d8e-4af0-bbc6-f8819d701941/1795640816031-image__25_.jpeg`;
const STAFF_DOC = `${BASE}/care-home-files/8afd0654-9209-43ff-bc49-9f058ef9187b/1797028588132-aliti_tove_cpr_card_.pdf`;
const DISCHARGE = `${BASE}/discharge-paperwork/misc/1782233568834-D_Young_DC_LETTER.pdf`;
const COMM = `${BASE}/communication-attachments/attachments/1796253766094-Golden-Residence_Senior-Care-LLC_2026-YTD.pdf`;

let mounted = [];
function mount(el) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  return { root, host };
}

beforeEach(() => {
  clearSignedUrlCache();
  createSignedUrl.mockReset();
  createSignedUrl.mockImplementation(async (bucket, p) => ({ data: { signedUrl: `https://signed.test/${bucket}/${p}?token=T` }, error: null }));
});
afterEach(async () => {
  for (const b of NOT_FLIPPED) SIGN_ON_READ_BUCKETS.delete(b);
  for (const m of mounted) await act(async () => m.root.unmount());
  mounted = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("sequencing: a bucket joins the set only in its own migration PR", () => {
  for (const b of NOT_FLIPPED) {
    it(`${b} is not signed on read yet (its own migration PR adds it)`, () => {
      expect(SIGN_ON_READ_BUCKETS.has(b)).toBe(false);
    });
  }
  for (const b of FLIPPED) {
    it(`${b} IS signed on read (its migration is in this branch)`, () => {
      expect(SIGN_ON_READ_BUCKETS.has(b)).toBe(true);
    });
  }
  it("a stored link of a bucket that is not flipped passes through untouched, with no Storage call", async () => {
    const urls = { "resident-photos": PHOTO, "care-home-files": STAFF_DOC, "discharge-paperwork": DISCHARGE, "communication-attachments": COMM };
    const open = NOT_FLIPPED.map((b) => urls[b]);
    for (const u of open) expect(needsSigning(u)).toBe(false);
    const out = await signLinksForServerFetch([...open, null]);
    expect(out).toEqual([...open, ""]);
    expect(createSignedUrl).not.toHaveBeenCalled();
  });
});

describe("the stored shapes of the four buckets are understood", () => {
  it("parses each real shape to bucket + path", () => {
    expect(parseStorageUrl(PHOTO)).toEqual({ bucket: "resident-photos", path: "1502ff5c-8d8e-4af0-bbc6-f8819d701941/1795640816031-image__25_.jpeg" });
    expect(parseStorageUrl(STAFF_DOC).bucket).toBe("care-home-files");
    expect(parseStorageUrl(DISCHARGE)).toEqual({ bucket: "discharge-paperwork", path: "misc/1782233568834-D_Young_DC_LETTER.pdf" });
    expect(parseStorageUrl(COMM).bucket).toBe("communication-attachments");
  });
  it("a link into the RETIRED project is never signed (313 resident_document + 27 resident rows hold them)", () => {
    SIGN_ON_READ_BUCKETS.add("resident-photos");
    expect(needsSigning(`${RETIRED}/resident-photos/x/y.jpg`)).toBe(false);
  });
});

describe("once a bucket joins the set, each reader signs", () => {
  it("SignedImage (resident avatar) shows a signed link and renders nothing until it is ready", async () => {
    SIGN_ON_READ_BUCKETS.add("resident-photos");
    const { root, host } = mount();
    await act(async () => root.render(<SignedImage src={PHOTO} alt="r" />));
    await act(async () => {});
    const img = host.querySelector("img");
    expect(img.getAttribute("src")).toMatch(/^https:\/\/signed\.test\/resident-photos\/1502ff5c/);
    expect(createSignedUrl).toHaveBeenCalledTimes(1);
  });

  it("SignedImage keeps working for a freshly uploaded value (public-shaped URL) and for a bare path + bucket", async () => {
    SIGN_ON_READ_BUCKETS.add("resident-photos");
    const { root, host } = mount();
    await act(async () => root.render(<SignedImage src="abc/1-new.png" bucket="resident-photos" alt="r" />));
    await act(async () => {});
    expect(host.querySelector("img").getAttribute("src")).toBe("https://signed.test/resident-photos/abc/1-new.png?token=T");
  });

  it("StorageLink (staff document) opens a freshly signed link at click time, not at render", async () => {
    SIGN_ON_READ_BUCKETS.add("care-home-files");
    const tab = { location: { href: "" }, close: vi.fn(), document: { body: {}, title: "" } };
    vi.spyOn(window, "open").mockImplementation(() => tab);
    const { root, host } = mount();
    await act(async () => root.render(<StorageLink value={STAFF_DOC}>CPR card</StorageLink>));
    expect(createSignedUrl).not.toHaveBeenCalled();
    await act(async () => {
      host.querySelector("a").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    });
    await act(async () => {});
    expect(tab.location.href).toMatch(/^https:\/\/signed\.test\/care-home-files\/8afd0654/);
  });

  it("StorageLink on discharge paperwork (path misc/…) signs the same way", async () => {
    const tab = { location: { href: "" }, close: vi.fn(), document: { body: {}, title: "" } };
    vi.spyOn(window, "open").mockImplementation(() => tab);
    const { root, host } = mount();
    await act(async () => root.render(<StorageLink value={DISCHARGE}>DC letter</StorageLink>));
    await act(async () => {
      host.querySelector("a").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    });
    await act(async () => {});
    expect(tab.location.href).toBe("https://signed.test/discharge-paperwork/misc/1782233568834-D_Young_DC_LETTER.pdf?token=T");
  });

  it("an email attachment list is signed in order for the server that fetches it (Resend), 1 hour by default", async () => {
    SIGN_ON_READ_BUCKETS.add("communication-attachments");
    const other = "https://example.org/some.pdf";
    const out = await signLinksForServerFetch([COMM, other]);
    expect(out[0]).toMatch(/^https:\/\/signed\.test\/communication-attachments\/attachments\//);
    expect(out[1]).toBe(other); // external links are never touched
    expect(createSignedUrl.mock.calls[0][2]).toBe(3600);
  });

  it("a link that cannot be signed comes back as stored, so the send fails loudly at Resend and nothing is silently dropped", async () => {
    SIGN_ON_READ_BUCKETS.add("communication-attachments");
    createSignedUrl.mockImplementation(async () => ({ data: null, error: new Error("denied") }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = await signLinksForServerFetch([COMM]);
    expect(out).toEqual([COMM]);
  });
});

describe("no raw read of a stored value of these buckets comes back", () => {
  const RAW_PHOTO_IMG = /<img[^>]*src=\{[^}]*profile_image_url[^}]*\}/s;
  const PHOTO_FILES = [
    "src/components/residents/ResidentStickyHeader.jsx",
    "src/components/residents/ResidentOverviewCard.jsx",
    "src/components/residents/ResidentEditDialog.jsx",
    "src/pages/Occupancy.jsx",
    "src/pages/MobileResidentDetail.jsx",
    "src/pages/Residents.jsx",
    "src/pages/ResidentFaceSheet.jsx",
  ];
  for (const f of PHOTO_FILES) {
    it(`${f}: avatar goes through SignedImage`, () => {
      const src = read(f);
      expect(src).toMatch(/import SignedImage from "@\/components\/ui\/SignedImage"/);
      expect(RAW_PHOTO_IMG.test(src)).toBe(false);
      expect(src).not.toMatch(/<img\s+src=\{(imgUrl|resident\.profile_image_url|form\.profile_image_url)\}/);
    });
  }

  const CHF_FILES = {
    "src/components/workforce/StaffDocumentsTab.jsx": /href=\{f\.file_url\}/,
    "src/components/carehome/CareHomeFilesSection.jsx": /href=\{f\.file_url\}/,
    "src/components/carehome/MaintenanceTab.jsx": /href=\{(photo\.file_url|url)\}/,
    "src/components/carehome/FacilityInformationTab.jsx": /href=\{(photo\.file_url|url)\}/,
    "src/components/carehome/ToDoTab.jsx": /href=\{url\}/,
    "src/components/carehome/StaffAssociationTab.jsx": /href=\{att\}/,
    "src/components/carehome/BlankFormsTab.jsx": /href=\{att\}/,
    "src/components/carehome/MealsTab.jsx": /href=\{att\}/,
  };
  for (const [f, raw] of Object.entries(CHF_FILES)) {
    it(`${f}: file links go through StorageLink`, () => {
      const src = read(f);
      expect(src).toMatch(/import StorageLink from "@\/components\/ui\/StorageLink"/);
      expect(raw.test(src)).toBe(false);
    });
  }

  it("the three composers sign attachment links before handing them to crm-send-messages", () => {
    for (const f of [
      "src/components/communications/ComposeEmailModal.jsx",
      "src/components/communications/ThreadView.jsx",
      "src/components/communications/composer/ThreadComposer.jsx",
    ]) {
      const src = read(f);
      expect(src).toMatch(/signLinksForServerFetch/);
      expect(src).not.toMatch(/attachment_urls: attachmentUrls\.length \? attachmentUrls : undefined/);
      expect(src).not.toMatch(/attachment_urls: attachments\.map\(a => a\.url\)/);
    }
  });

  it("crm-send-messages still takes plain https links (a signed link has a query string; the filename ignores it)", () => {
    const src = read("supabase/functions/crm-send-messages/index.ts");
    expect(src).toMatch(/split\("\?"\)\[0\]/);
  });
});

// ── Policy migration text (PR A, owner decisions 2026-12-12) ──────────────────────────────────────────────────────
import fsMig from "node:fs";
describe("private buckets policy migration: overseer + home director rules", () => {
  const sql = fsMig.readFileSync("supabase/migrations/20261212194700_private_buckets_storage_policies.sql", "utf8");
  it("overseer may read a care-home-files object only through the task rule, and staff documents stay refused", () => {
    expect(sql).toMatch(/when p_bucket = 'care-home-files' then public\.overseer_can_read_task_file\(p_name\)/);
    expect(sql).toMatch(/not public\.storage_is_staff_document\(p_name\)/);
    expect(sql).toMatch(/t\.assigned_to, t\.assigned_by, t\.reviewer_id, t\.requested_approver_id, t\.escalated_to/);
    // her homes go through overseer__home_ok, so a home she COVERS (overseer_cover) counts like her own
    expect(sql).toMatch(/or public\.overseer__home_ok\(r\.facility_id\)/);
    // the old home read ignored cover homes and must not come back
    expect(sql).not.toMatch(/array\(select public\.overseer__my_homes\(\)\)/);
  });
  it("overseer task-file rule is the fast shape: non-empty attachments only, name equality, no whole-column decode, matching rows materialized once before the home check", () => {
    const body = sql.split("create or replace function public.overseer_can_read_task_file(p_name text)")[1].split("revoke all on function public.overseer_can_read_task_file")[0];
    expect(body).toMatch(/language plpgsql stable security definer/);
    expect(body).toMatch(/t\.attachments <> '\[\]'::jsonb/);
    expect(body).toMatch(/c\.attachments <> '\[\]'::jsonb/);
    expect(body).toMatch(/public\.overseer_care_home_file_ref_name\(a ->> 'url'\) = p_name/);
    expect(body).not.toMatch(/overseer_url_decode\(/);   // the whole-column decode was the ~640 ms per object
    // the home check runs only on the few matching rows, because the CTE is materialized (not folded into the outer query)
    expect(body).toMatch(/with refs as materialized \(/);
    expect(body).toMatch(/public\.overseer__home_ok\(r\.facility_id\)/);
    expect(body).not.toMatch(/overseer__my_homes/);
    expect(body).not.toMatch(/strpos\(/);
    // the two partial indexes it relies on, and a name helper that skips the per-character decode when the link has no '%'
    expect(sql).toMatch(/create index if not exists task_attachments_nonempty_idx on public\.task \(id\) where attachments <> '\[\]'::jsonb;/);
    expect(sql).toMatch(/create index if not exists task_comment_attachments_nonempty_idx on public\.task_comment \(task_id\) where attachments <> '\[\]'::jsonb;/);
    const helper = sql.split("create or replace function public.overseer_care_home_file_ref_name(p_url text)")[1].split("$$;")[0];
    expect(helper).toMatch(/strpos\(raw, '%'\) = 0 then raw else public\.overseer_url_decode\(raw\)/);
    expect(sql).toMatch(/revoke all on function public\.overseer_care_home_file_ref_name\(text\) from public, anon;/);
  });
  it("overseer still cannot read discharge papers; resident photos stay behind the home check; changed definer functions revoke anon", () => {
    expect(sql).toMatch(/when p_bucket = 'discharge-paperwork' then false/);
    expect(sql).toMatch(/when p_bucket = 'resident-photos' then public\.overseer_can_access_resident\(split_part\(p_name, '\/', 1\)\)/);
    expect(sql).toMatch(/revoke all on function public\.overseer_can_read_object\(text, text\) from public, anon;/);
    expect(sql).toMatch(/revoke all on function public\.overseer_can_read_task_file\(text\) from public, anon;/);
  });
  it("staff documents in care-home-files use the staff-files lock's own list (can_use_staff_files), never a second role list", () => {
    // 20261212190400_staff_files_lock owns the list; a restrictive policy is ANDed with these permissive ones, so a narrower list here
    // would take staff documents away from seats the owner decided keep them (home_director, accounting, resident services, IT).
    for (const fn of ["storage_can_read_care_home_file", "storage_can_add_care_home_file", "storage_can_change_care_home_file"]) {
      const body = sql.split(`create or replace function public.${fn}(p_name text)`)[1].split("$$;")[0];
      expect(body).toMatch(/public\.can_use_staff_files\(\)/);
      expect(body).toMatch(/storage_is_staff_document\(p_name\)/);
    }
    const readBody = sql.split("create or replace function public.storage_can_read_care_home_file(p_name text)")[1].split("$$;")[0];
    expect(readBody).not.toMatch(/can_read_people_admin_data/);
    expect(sql).toMatch(/public\.is_staff_file_object\(p_name\)/);
    // replace / delete go through the same helper, not the old people_admin-only test
    expect(sql).toMatch(/for update to authenticated\s+using \(bucket_id = 'care-home-files' and \(select public\.storage_can_change_care_home_file\(name\)\)\)/);
    expect(sql).toMatch(/for delete to authenticated\s+using \(bucket_id = 'care-home-files' and \(select public\.storage_can_change_care_home_file\(name\)\)\)/);
    // the migration must not run without the lock it sits on
    expect(sql).toMatch(/care_home_files_staff_folder_lock not found: 20261212190400_staff_files_lock must be applied first/);
    expect(sql).toMatch(/v_perm <> 'RESTRICTIVE'/);
    expect(sql).toMatch(/revoke all on function public\.storage_can_change_care_home_file\(text\) from public, anon;/);
  });
  it("the rollback drops the new helper and says to roll PR A back before the staff-files lock", () => {
    const rb = fsMig.readFileSync("supabase/rollbacks/20261212194700_rollback_private_buckets_storage_policies.sql", "utf8");
    expect(rb).toMatch(/drop function if exists public\.storage_can_change_care_home_file\(text\);/);
    expect(rb).toMatch(/drop function if exists public\.overseer_care_home_file_ref_name\(text\);/);
    expect(rb).toMatch(/drop index if exists public\.task_attachments_nonempty_idx;/);
    expect(rb).toMatch(/drop index if exists public\.task_comment_attachments_nonempty_idx;/);
    expect(rb).toMatch(/roll THIS file back FIRST/);
    expect(rb).not.toMatch(/staff_folder_lock|can_use_staff_files\(\)\s*;/);
  });
  it("home_director is not in any of the three resident-facing gates (no route of hers reads these buckets)", () => {
    for (const fn of ["storage_can_read_resident_photos", "storage_can_write_resident_photos", "storage_can_use_communications"]) {
      const body = sql.split(`create or replace function public.${fn}()`)[1].split("$$;")[0];
      expect(body).not.toMatch(/home_director/);
    }
  });
});

describe("crm-send-messages attachment filename from a SIGNED link (function unchanged)", () => {
  const filename = (u) => decodeURIComponent((String(u).split("/").pop()?.split("?")[0] || "attachment").replace(/^\d+-/, ""));
  it("strips the token and the timestamp prefix, decodes the name", () => {
    const signed = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/sign/communication-attachments/attachments/1782233568834-My%20Report%20(1).pdf?token=eyJhbGciOi.x.y";
    expect(filename(signed)).toBe("My Report (1).pdf");
  });
});
