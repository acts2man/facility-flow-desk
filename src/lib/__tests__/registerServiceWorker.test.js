import { describe, it, expect } from "vitest";
import { shouldRegisterServiceWorker } from "../registerServiceWorker.js";

describe("shouldRegisterServiceWorker", () => {
  it("registers on the production domain", () => {
    expect(shouldRegisterServiceWorker("sacseniorcarecrm.com")).toBe(true);
    expect(shouldRegisterServiceWorker("www.sacseniorcarecrm.com")).toBe(true);
  });

  it("skips local dev hosts", () => {
    for (const host of ["localhost", "app.localhost", "127.0.0.1", "[::1]", "::1"]) {
      expect(shouldRegisterServiceWorker(host)).toBe(false);
    }
  });

  it("skips preview hosts matching the index.html isPreview logic", () => {
    for (const host of [
      "abc.lovableproject.com",
      "abc.lovableproject-dev.com",
      "beta.lovable.dev",
      "foo.beta.lovable.dev",
      "id-preview--abc.lovable.app",
      "preview--abc.lovable.app",
      "abc-preview--def.lovable.app",
    ]) {
      expect(shouldRegisterServiceWorker(host)).toBe(false);
    }
  });

  it("still registers on the published lovable.app host", () => {
    expect(shouldRegisterServiceWorker("facility-flow-desk.lovable.app")).toBe(true);
  });

  it("returns false for a missing hostname", () => {
    expect(shouldRegisterServiceWorker("")).toBe(false);
    expect(shouldRegisterServiceWorker(undefined)).toBe(false);
  });
});
