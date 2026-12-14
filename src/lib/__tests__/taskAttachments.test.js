import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { taskAttachmentProblem, isVideoFile, TASK_ATTACHMENT_MAX_BYTES, TASK_ATTACHMENT_ACCEPT } from "../taskAttachments";

const f = (name, type, size = 1000) => ({ name, type, size });
const tasks = readFileSync("src/pages/Tasks.jsx", "utf8");
const picker = readFileSync("src/components/support/AttachmentPicker.jsx", "utf8");

describe("taskAttachmentProblem", () => {
  it("accepts photos, video and documents", () => {
    expect(taskAttachmentProblem(f("a.jpg", "image/jpeg"))).toBeNull();
    expect(taskAttachmentProblem(f("a.mp4", "video/mp4"))).toBeNull();
    expect(taskAttachmentProblem(f("a.mov", ""))).toBeNull();
    expect(taskAttachmentProblem(f("a.pdf", "application/pdf"))).toBeNull();
  });
  it("gives a clear message for oversize and unsupported files", () => {
    expect(taskAttachmentProblem(f("big.mp4", "video/mp4", TASK_ATTACHMENT_MAX_BYTES + 1))).toMatch(/25 MB/);
    expect(taskAttachmentProblem(f("x.exe", "application/x-msdownload"))).toMatch(/not a supported file/);
  });
  it("detects video", () => {
    expect(isVideoFile(f("a.MOV", ""))).toBe(true);
    expect(isVideoFile(f("a.png", "image/png"))).toBe(false);
  });
  it("accept list includes video", () => {
    expect(TASK_ATTACHMENT_ACCEPT).toContain("video/*");
  });
});

describe("create-task wiring", () => {
  it("uploads create-form files for every task type, before the insert", () => {
    expect(tasks).toMatch(/const attachmentFiles = Array\.isArray\(form\.attachment_files\)/);
    expect(tasks.indexOf("Upload failed for")).toBeLessThan(tasks.indexOf("reviewer_id: isApproval || isError"));
  });
  it("shows the picker except for approvals and passes video accept", () => {
    expect(tasks).toMatch(/\{!isApproval && \(\s*<div>\s*<Label>Screenshots and files/);
    expect(tasks).toContain("accept={TASK_ATTACHMENT_ACCEPT}");
  });
  it("picker default accept is unchanged for Support", () => {
    expect(picker).toContain('const ACCEPT = "image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt";');
    expect(picker).toContain("accept = ACCEPT");
  });
});
