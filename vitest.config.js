import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(process.cwd(), "src"),
      // The edge functions import this by URL; the same version is a dev dependency so tests fill a real PDF.
      "https://esm.sh/pdf-lib@1.17.1": "pdf-lib",
    },
  },
  test: {
    environment: "node",
    // Refuses any request to the live Supabase project from a test (see the file).
    setupFiles: ["./src/test/blockLiveSupabase.js"],
    include: [
      "src/**/__tests__/**/*.{test,spec}.{js,jsx}",
      // Edge-function logic that is pure enough to test. The Deno functions
      // themselves are not runnable here, but the shared modules they import
      // (supabase/functions/_shared/*) are plain TypeScript with no Deno
      // globals and no remote imports, and they decide what a payer reads on
      // an invoice — which is worth a test rather than a deploy.
      "supabase/functions/**/__tests__/**/*.{test,spec}.{js,ts}",
    ],
  },
});
