/**
 * @vitest-environment jsdom
 *
 * The grouped Report Type dropdown is shared by Placement Reports and Care Home Reports. It was extracted from
 * PlacementReportTypeSelector WITHOUT changing a character of its markup: these SHA-256 hashes are of what the
 * original component (on main at 68fd471f) rendered for the same props, taken before the extraction. If one fails,
 * Placement Reports' dropdown no longer renders as it did on main.
 *
 * Re-taken 2026-12-15: the only change is the shared ui/select.jsx trigger gaining phone-only classes
 * (`max-md:h-11 max-md:text-base`, so a select is as tall as an input and iOS does not zoom on focus).
 * Desktop markup of the selector itself is unchanged.
 * Re-taken again 2026-12-15 (phone pass 2): the trigger also gained phone-only classes so a long choice is cut
 * with "..." instead of pushing the arrow off the box (`max-md:gap-2 max-md:[&>span]:truncate ...`). Desktop unchanged.
 */
import { describe, it, expect } from "vitest";
import React from "react";
import crypto from "node:crypto";
import { renderToString } from "react-dom/server";
import GroupedReportTypeSelector from "@/components/reports/GroupedReportTypeSelector";

const reports = [
  { id: "a", label: "Alpha", group: "Placement" },
  { id: "b", label: "Beta", group: "Placement" },
  { id: "c", label: "Gamma", group: "Other" },
];
const hash = (props) => crypto.createHash("sha256")
  .update(renderToString(React.createElement(GroupedReportTypeSelector, { onChange() {}, ...props }))).digest("hex");

describe("GroupedReportTypeSelector renders exactly what PlacementReportTypeSelector rendered on main", () => {
  it("a selected report", () => {
    expect(hash({ value: "b", reports })).toBe("27c1c768ca8ea70bb3c2eb7c15d028c1f8d0963ddc5839b8c572efa287b19d6f");
  });
  it("no selection", () => {
    expect(hash({ value: undefined, reports })).toBe("df840c8667c096e6beb4e769f388ce8a72a4c58d50b7f7affa4ff7c304625f6f");
  });
  it("no reports", () => {
    expect(hash({ value: undefined, reports: [] })).toBe("df840c8667c096e6beb4e769f388ce8a72a4c58d50b7f7affa4ff7c304625f6f");
  });
});
