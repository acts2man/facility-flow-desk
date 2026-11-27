import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MarkdownView from "@/components/teamhub/MarkdownView";
import { SIGN_ON_READ_BUCKETS } from "@/lib/storageUrls";

// Storage lockdown, batch 1: ivr-audio, facility-images, kb-images, user-profile-photos.
const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const BUCKETS = ["facility-images", "ivr-audio", "kb-images", "user-profile-photos"];
const BASE = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public";

// Every screen that shows a photo from one of the four buckets (found by searching src/ for profile_picture_url and image_url).
const SCREENS = [
  "src/components/Layout.jsx",
  "src/components/ViewAsPicker.jsx",
  "src/components/mobile/MobileDrawer.jsx",
  "src/components/communications/SupervisorNavPanel.jsx",
  "src/components/UserProfileModal.jsx",
  "src/pages/UserManagement.jsx",
  "src/pages/FacilityDetail.jsx",
  "src/pages/CareHomeDetail.jsx",
];

describe("batch 1 buckets are signed on read", () => {
  it("all four are in SIGN_ON_READ_BUCKETS, and no bucket from a later batch is", () => {
    for (const b of BUCKETS) expect(SIGN_ON_READ_BUCKETS.has(b)).toBe(true);
    expect(SIGN_ON_READ_BUCKETS.size).toBe(4);
  });
});

describe("screens use SignedImage, never a raw <img> on these URLs", () => {
  for (const f of SCREENS) {
    it(`${f} imports SignedImage and has no raw <img> for a profile photo or facility image`, () => {
      const src = read(f);
      expect(src).toMatch(/import SignedImage from "@\/components\/ui\/SignedImage"/);
      expect(src).toMatch(/<SignedImage\b/);
      expect(src).not.toMatch(/<img\b[^>]*?\bsrc=\{[^}]*(profile_picture_url|facility\??\.image_url)/s);
    });
  }

  it("no .jsx file under src/ renders profile_picture_url or a facility image_url in a raw <img>", () => {
    const hits = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== "__tests__") walk(p); continue; }
        if (!p.endsWith(".jsx")) continue;
        if (/<img\b[^>]*?\bsrc=\{[^}]*(profile_picture_url|facility\??\.image_url)/s.test(fs.readFileSync(p, "utf8"))) hits.push(path.relative(ROOT, p));
      }
    };
    walk(path.join(ROOT, "src"));
    expect(hits).toEqual([]);
  });
});

describe("Team Hub article text (MarkdownView)", () => {
  const md = [
    `[Guide](${BASE}/kb-images/articles/1786567584181-Service_Time_Log_Guide.pdf)`,
    `![Pic](${BASE}/kb-images/articles/pic.png)`,
    `[Outside](https://example.com/page)`,
    `[Other bucket](${BASE}/resident-documents/abc/file.pdf)`,
  ].join("\n\n");
  const html = renderToStaticMarkup(<MarkdownView>{md}</MarkdownView>);

  it("never writes a kb-images public URL into the page (it would be a dead link once the bucket is private)", () => {
    expect(html).not.toContain("/object/public/kb-images/");
  });
  it("shows no image until its signed link is ready", () => {
    expect(html).not.toContain("<img");
  });
  it("leaves a link to another site, and a link into a bucket not flipped yet, exactly as written", () => {
    expect(html).toContain('href="https://example.com/page"');
    expect(html).toContain(`href="${BASE}/resident-documents/abc/file.pdf"`);
  });
  it("keeps the link text for a signed link", () => {
    expect(html).toContain(">Guide</a>");
  });
});

describe("the migration and its rollback (static properties)", () => {
  const migDir = path.join(ROOT, "supabase/migrations");
  const mig = fs.readdirSync(migDir).find((f) => f.endsWith("_storage_stage3_batch1_private_small_buckets.sql"));
  const rbDir = path.join(ROOT, "supabase/rollbacks");
  const rb = fs.readdirSync(rbDir).find((f) => f.endsWith("_rollback_storage_stage3_batch1_private_small_buckets.sql"));
  const strip = (s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

  it("both files exist and share one stamp", () => {
    expect(mig).toBeTruthy();
    expect(rb).toBeTruthy();
    expect(rb.split("_")[0]).toBe(mig.split("_")[0]);
    expect(rb).not.toBe(mig);
  });

  const sql = mig ? strip(read(`supabase/migrations/${mig}`)) : "";
  const back = rb ? strip(read(`supabase/rollbacks/${rb}`)) : "";

  it("flips exactly the four named buckets to private, and only those", () => {
    const ids = [...sql.matchAll(/where id in \(([^)]*)\)/gi)].map((m) => m[1].replace(/[\s']/g, "").split(",").sort().join(","));
    expect(ids).toEqual([BUCKETS.join(",")]);
    expect(sql).toMatch(/set public = false/i);
    expect(sql).not.toMatch(/public\s*=\s*true/i);
  });
  it("changes no data: no delete, no insert, no other update, no truncate, no function", () => {
    expect(sql).not.toMatch(/\b(delete\s+from|insert\s+into|truncate|create\s+(or\s+replace\s+)?function|alter\s+table|grant\b|revoke\b)/i);
    expect([...sql.matchAll(/\bupdate\s+(\S+)/gi)].map((m) => m[1])).toEqual(["storage.buckets"]);
  });
  it("replaces only the signed-out kb-images read policy, with a signed-in-only one", () => {
    expect([...sql.matchAll(/drop policy if exists (\w+) on/gi)].map((m) => m[1]).sort()).toEqual(["kb_images_authenticated_read", "kb_images_public_read"]);
    expect(sql).toMatch(/create policy kb_images_authenticated_read on storage\.objects\s+for select to authenticated\s+using \(bucket_id = 'kb-images'\)/i);
    expect(sql).not.toMatch(/to public|to anon/i);
  });
  it("the rollback restores the four buckets and the old policy", () => {
    expect(back).toMatch(/set public = true/i);
    expect(back).toMatch(/create policy kb_images_public_read on storage\.objects\s+for select to public\s+using \(bucket_id = 'kb-images'\)/i);
    expect(back).toMatch(/drop policy if exists kb_images_authenticated_read/i);
  });
  it("is never placed where the rollback could be applied by a merge", () => {
    expect(fs.readdirSync(migDir).filter((f) => f.includes("rollback_storage_stage3"))).toEqual([]);
  });
});
