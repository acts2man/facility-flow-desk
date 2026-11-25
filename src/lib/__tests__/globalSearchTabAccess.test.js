import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { canAccess } from "@/lib/permissions";

// Una's report: a Home Director with the "Residents" tab grant opened the
// resident directory fine, but the global search bar found no residents.
// The search hook called canAccess() WITHOUT the 5th argument (tabAccess), so
// the grant never counted. Pin both the rule and the call sites.

describe("canAccess honors tab grants (what the search bar must pass)", () => {
  it("Home Director WITH the Residents grant can search residents", () => {
    expect(canAccess("home_director", "user", "/residents", [], ["Residents"])).toBe(true);
  });
  it("Home Director WITHOUT the grant still cannot", () => {
    expect(canAccess("home_director", "user", "/residents", [], [])).toBe(false);
    expect(canAccess("home_director", "user", "/residents")).toBe(false);
  });
  it("the Residents grant does not open finance pages", () => {
    expect(canAccess("home_director", "user", "/finance-dashboard", [], ["Residents"])).toBe(false);
  });
});

describe("useGlobalSearch passes tabAccess to every canAccess call", () => {
  const src = readFileSync("src/hooks/useGlobalSearch.js", "utf8");
  const calls = src.match(/canAccess\([^)]*\)/g).filter((c) => !c.includes("canAccess()"));

  it("finds the three call sites", () => {
    expect(calls.length).toBe(3);
  });
  it("every call passes tabAccess as the 5th argument", () => {
    for (const c of calls) expect(c, c).toMatch(/additionalRoles,\s*tabAccess\)/);
  });
  it("reads tabAccess from useAuth in both hooks and lists it in the results memo deps", () => {
    expect((src.match(/tabAccess = \[\] \} = useAuth\(\)/g) || []).length).toBe(2);
    expect(src).toMatch(/additionalRoles,\s*tabAccess,\s*\]\);/);
  });
});
