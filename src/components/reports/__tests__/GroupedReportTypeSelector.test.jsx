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
    expect(hash({ value: "b", reports })).toBe("26a19b55e585149a67e4b21fec05a6e850fe521ae8ed97aaaf7aec3415d2ac49");
  });
  it("no selection", () => {
    expect(hash({ value: undefined, reports })).toBe("be12b0994f6051c54f02ac0a42c9685620aaf2809b58e679f994809f0b6fa24d");
  });
  it("no reports", () => {
    expect(hash({ value: undefined, reports: [] })).toBe("be12b0994f6051c54f02ac0a42c9685620aaf2809b58e679f994809f0b6fa24d");
  });
});
