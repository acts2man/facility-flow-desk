// Vitest setup: no test may call the live Supabase project.
// src/lib/supabaseConfig.js holds the live project address and public key, so a test that mounts a screen
// without mocking "@/lib/supabaseClient" would send real requests (seen 2026-12-29: ~100 refused calls
// every 5 minutes from CI, user agent "node"). Any request to the live host is refused here before it
// leaves the machine. A test that stubs fetch itself still wins, because its stub replaces this one.
const LIVE_HOST = "ntkmjjfjlipdqxkykrtw.supabase.co";
const realFetch = globalThis.fetch;

globalThis.fetch = function guardedFetch(input, init) {
  const url = typeof input === "string" ? input : input?.url || String(input);
  if (url.includes(LIVE_HOST)) {
    return Promise.reject(
      new Error(`Test tried to call the live Supabase project (${url.split("?")[0]}). Mock "@/lib/supabaseClient" in this test.`)
    );
  }
  return realFetch(input, init);
};
