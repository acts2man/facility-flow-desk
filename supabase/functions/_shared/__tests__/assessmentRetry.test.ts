import { describe, expect, it, vi } from "vitest";
import { canRetryAssessment, retryAssessment } from "../assessmentRetry.ts";

const issued = { kind: "assess", status: "sent", sent_at: "2026-11-30T12:00:00Z", issue_number: 42 };
const now = Date.parse("2026-11-30T12:15:00Z");
const response = (data: unknown) => Response.json(data);

describe("assessment recovery", () => {
  it("only retries sent assessments after the acknowledgement window", () => {
    expect(canRetryAssessment(issued, now)).toBe(true);
    expect(canRetryAssessment(issued, now - 1)).toBe(false);
    expect(canRetryAssessment({ ...issued, status: "accepted" }, now)).toBe(false);
    expect(canRetryAssessment({ ...issued, kind: "implement" }, now)).toBe(false);
  });

  it("withdraws approval before closing and records only the confirmed closure", async () => {
    const operations: string[] = [];
    let withdrawn = false;
    const github = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("events?per_page=100") || url.includes("/comments?")) return response([]);
      operations.push(String(init.method));
      if (init.method === "DELETE") { withdrawn = true; return new Response(null, { status: 204 }); }
      if (init.method === "PATCH") return response({ state: "closed", closed_by: { login: "app[bot]" } });
      return response({ state: "open", comments: 0, labels: withdrawn ? [] : [{ name: "care-hub:approved" }] });
    });
    const record = vi.fn(async () => { operations.push("record"); });
    expect(await retryAssessment(github as unknown as typeof fetch, "test", 42, record)).toBe(true);
    expect(operations).toEqual(["GET", "DELETE", "GET", "PATCH", "record"]);
    expect(record).toHaveBeenCalledWith("app[bot]");
  });

  it("leaves an issue open when the runner acknowledges it during the retry", async () => {
    let withdrawn = false;
    const github = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("events?per_page=100") || url.includes("/comments?")) return response([]);
      if (init.method === "DELETE") { withdrawn = true; return new Response(null, { status: 204 }); }
      return response({ state: "open", comments: 0, labels: [{ name: withdrawn ? "care-hub:accepted" : "care-hub:approved" }] });
    });
    const record = vi.fn();
    expect(await retryAssessment(github as unknown as typeof fetch, "test", 42, record)).toBe(false);
    expect(github.mock.calls.some(([, init]) => init.method === "PATCH")).toBe(false);
    expect(record).not.toHaveBeenCalled();
  });
});
