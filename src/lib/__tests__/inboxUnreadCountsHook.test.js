import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

describe("sidebar team-inbox unread counts (14 days, counted in the database)", () => {
  it("hook asks the database for a 14-day window and skips view-as", () => {
    const s = read("hooks/useInboxUnreadCounts.js");
    expect(s).toMatch(/communication_new_email_counts/);
    expect(s).toMatch(/14 \* 24 \* 60 \* 60 \* 1000/);
    expect(s).toMatch(/isImpersonating/);
  });
  it("both nav panels use it for department counts and keep the old count as fallback", () => {
    for (const f of ["components/communications/SupervisorNavPanel.jsx", "components/communications/MultiDepartmentNavPanel.jsx"]) {
      const s = read(f);
      expect(s).toMatch(/useInboxUnreadCounts\(\)/);
      expect(s).toMatch(/serverUnread\s*\n?\s*\?/);
      expect(s).toMatch(/isThreadUnread\(t\)/);
    }
  });
  it("opening a thread refreshes the counts", () => {
    expect(read("hooks/useThreadReadState.js")).toMatch(/INBOX_UNREAD_14D_KEY/);
  });
});
