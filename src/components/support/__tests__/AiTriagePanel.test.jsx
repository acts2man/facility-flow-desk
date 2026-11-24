import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// A ticket that was JUST saved has no ai_diagnosis yet, so AiTriagePanel renders its "no diagnosis" branch. That branch
// used to read `superseded` before the const was declared further down the component, which threw
// "ReferenceError: Cannot access ... before initialization" and blanked the whole page right after a ticket was saved.

// src/lib/utils.js reads window.self/top at module load; stub it before imports.
vi.hoisted(() => {
  const win = {};
  win.self = win;
  win.top = win;
  globalThis.window = win;
});

vi.mock("../supportApi", () => ({ triggerAiTriage: vi.fn() }));

import AiTriagePanel from "../AiTriagePanel";

const freshTicket = { id: "t1", created_at: new Date().toISOString(), ai_diagnosis: null };

describe("AiTriagePanel on a freshly saved ticket (no diagnosis yet)", () => {
  it("renders without throwing when there is no assessment", () => {
    const html = renderToStaticMarkup(<AiTriagePanel ticket={freshTicket} assessment={null} />);
    expect(html).toContain("AI Triage");
  });

  it("renders without throwing when the assessment is undefined", () => {
    expect(() => renderToStaticMarkup(<AiTriagePanel ticket={freshTicket} />)).not.toThrow();
  });
});
