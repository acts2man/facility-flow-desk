import { describe, it, expect } from "vitest";
import { recordRepair, signatureOf, normalizeFailure, MAX_REPAIRS } from "../../../../scripts/lib/repairLedger.mjs";

describe("repair ledger (max 3 repair cycles per failure)", () => {
  it("allows exactly three repairs of the same failure, then stops", () => {
    let state = { failures: {} };
    const sig = signatureOf("FAIL src/lib/__tests__/x.test.js > adds up\nAssertionError: expected 1 to be 2");
    for (let i = 1; i <= MAX_REPAIRS; i++) {
      const r = recordRepair(state, sig, `try ${i}`);
      expect(r.allowed).toBe(true);
      expect(r.attempt).toBe(i);
      state = r.state;
    }
    const fourth = recordRepair(state, sig, "try 4");
    expect(fourth.allowed).toBe(false);
    expect(fourth.message).toMatch(/STOP/);
  });
  it("different failures have separate budgets", () => {
    let state = { failures: {} };
    const a = signatureOf("error A");
    const b = signatureOf("error B");
    for (let i = 0; i < 3; i++) state = recordRepair(state, a).state;
    expect(recordRepair(state, b).allowed).toBe(true);
    expect(recordRepair(state, a).allowed).toBe(false);
  });
  it("the same failure with different line numbers, timings and hashes has the same signature", () => {
    const one = "FAIL src/pages/X.test.jsx:12:5 > renders (31ms)\n at /home/u/app/src/lib/y.js:88:3 deadbeef123";
    const two = "FAIL src/pages/X.test.jsx:99:1 > renders (640ms)\n at /work/other/src/lib/y.js:7:3 cafebabe999";
    expect(signatureOf(one)).toBe(signatureOf(two));
    expect(normalizeFailure(one)).not.toMatch(/\d{2}ms/);
  });
  it("different assertion text is a different failure", () => {
    expect(signatureOf("expected 1 to be 2")).not.toBe(signatureOf("expected 'a' to be 'b'"));
  });
});
