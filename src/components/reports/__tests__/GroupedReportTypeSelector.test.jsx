/**
 * @vitest-environment jsdom
 *
 * The grouped Report Type dropdown is shared by Placement Reports and Care Home Reports. It was extracted from
 * PlacementReportTypeSelector WITHOUT changing a character of its markup: these SHA-256 hashes are of what the
 * original component (on main at 68fd471f) rendered for the same props, taken before the extraction. If one fails,
 * Placement Reports' dropdown no longer renders as it did on main.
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
    expect(hash({ value: "b", reports })).toBe("875222ec1dc07652d57d86927495955597100c95bd023500facd2b6d820f1f1c");
  });
  it("no selection", () => {
    expect(hash({ value: undefined, reports })).toBe("19c7128a860331aa29b2008e7f7f63c06f23e0ca4e5cce1105e94386de8dd1f9");
  });
  it("no reports", () => {
    expect(hash({ value: undefined, reports: [] })).toBe("19c7128a860331aa29b2008e7f7f63c06f23e0ca4e5cce1105e94386de8dd1f9");
  });
});
