// An OLD task attachment (public link in care-home-files) renders exactly the link it always did; a NEW one (private bucket) renders a button
// that signs on click, so it never shows a dead public link.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { storage: { from: () => ({}) } } }));
vi.mock("@/components/ui/use-toast", () => ({ toast: vi.fn() }));
import TaskAttachmentLink from "@/components/tasks/TaskAttachmentLink";

const BASE = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public";
const OLD = `${BASE}/care-home-files/a0000000-0000-0000-0000-000000000001/1700-old.png`;
const NEW = `${BASE}/task-attachments/a0000000-0000-0000-0000-000000000001/1800-new.png`;
const render = (url) => renderToStaticMarkup(<TaskAttachmentLink file={{ name: "f", url }} className="c">label</TaskAttachmentLink>);

describe("TaskAttachmentLink", () => {
  it("OLD attachment (care-home-files, private since PR B3): a button signed on click, no href to the public link", () => {
    const html = render(OLD);
    expect(html).toMatch(/^<button type="button" class="c">label<\/button>$/);
    expect(html).not.toContain("href");
    expect(html).not.toContain("/object/public/");
  });
  it("NEW attachment: a button, with NO href to the (private, dead) public link", () => {
    const html = render(NEW);
    expect(html).toMatch(/^<button type="button" class="c">label<\/button>$/);
    expect(html).not.toContain("href");
    expect(html).not.toContain("/object/public/");
  });
  it("an external link or a blank url is left a plain anchor", () => {
    expect(render("https://example.com/a.pdf")).toMatch(/^<a href="https:\/\/example\.com\/a\.pdf"/);
    expect(render(undefined)).toMatch(/^<a /);
  });
});
