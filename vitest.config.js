import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(process.cwd(), "src"),
    },
  },
  test: {
    environment: "node",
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
