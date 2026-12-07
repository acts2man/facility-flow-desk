import { describe, it, expect } from "vitest";
import { effectiveBaaStatus, EXPIRING_SOON_DAYS } from "@/lib/baaStatus";

// Fixed "today" so the suite never depends on the real clock.
const NOW = new Date("2026-06-15T12:00:00Z");

describe("effectiveBaaStatus", () => {
  it("uses a 60 day expiring-soon window", () => {
    expect(EXPIRING_SOON_DAYS).toBe(60);
  });

  it("is current when expiry is more than 60 days away", () => {
    expect(effectiveBaaStatus({ status: "current", expiry_date: "2026-08-15" }, NOW)).toBe("current"); // 61 days
    expect(effectiveBaaStatus({ status: "current", expiry_date: "2027-06-15" }, NOW)).toBe("current");
  });

  it("is expiring_soon from 60 days out down to the expiry day", () => {
    expect(effectiveBaaStatus({ status: "current", expiry_date: "2026-08-14" }, NOW)).toBe("expiring_soon"); // 60 days
    expect(effectiveBaaStatus({ status: "current", expiry_date: "2026-07-01" }, NOW)).toBe("expiring_soon");
    expect(effectiveBaaStatus({ status: "current", expiry_date: "2026-06-15" }, NOW)).toBe("expiring_soon"); // today
  });

  it("is expired once the expiry date is before today", () => {
    expect(effectiveBaaStatus({ status: "current", expiry_date: "2026-06-14" }, NOW)).toBe("expired");
    expect(effectiveBaaStatus({ status: "current", expiry_date: "2020-01-01" }, NOW)).toBe("expired");
  });

  it("computes from the date even when the stored status disagrees", () => {
    expect(effectiveBaaStatus({ status: "expired", expiry_date: "2027-01-01" }, NOW)).toBe("current");
    expect(effectiveBaaStatus({ status: "current", expiry_date: "2025-01-01" }, NOW)).toBe("expired");
  });

  it("keeps stored not_signed and pending_review regardless of expiry date", () => {
    for (const status of ["not_signed", "pending_review"]) {
      expect(effectiveBaaStatus({ status, expiry_date: "2020-01-01" }, NOW)).toBe(status);
      expect(effectiveBaaStatus({ status, expiry_date: "2030-01-01" }, NOW)).toBe(status);
      expect(effectiveBaaStatus({ status }, NOW)).toBe(status);
    }
  });

  it("falls back to the stored status (default current) without a usable expiry date", () => {
    expect(effectiveBaaStatus({ status: "expiring_soon" }, NOW)).toBe("expiring_soon");
    expect(effectiveBaaStatus({ expiry_date: null }, NOW)).toBe("current");
    expect(effectiveBaaStatus({ status: "current", expiry_date: "not-a-date" }, NOW)).toBe("current");
    expect(effectiveBaaStatus(null, NOW)).toBe("current");
    expect(effectiveBaaStatus(undefined, NOW)).toBe("current");
  });
});
