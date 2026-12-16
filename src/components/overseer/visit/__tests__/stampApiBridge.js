// Test helper: StampPanel talks to the server only through src/lib/stampApi.js, which calls supabase.rpc directly (it no longer goes through
// overseerPortalApi). These GuidedVisit tests drive the stamp through the SAME mocked overseerPortalApi stampArrival / stampDeparture they always
// used, so this bridges the seam's stampWithPhoto to them. Every stampApi call is replaced, so no test can reach the Supabase client.
//   skipStamp / saveLocation / loadStampState are Stamp's own functions and are tested in the Stamp files; here they only answer ok.
import { __setStampApiForTests } from "@/lib/stampApi";

/** @param {{stampArrival: Function, stampDeparture: Function}} portal the (mocked) overseerPortalApi module. Returns the restore function. */
export function bridgeStampApi(portal, { onLocation, loadStampState } = {}) {
  return __setStampApiForTests({
    stampWithPhoto: async (kind, walkthroughId, photoPath) => {
      const call = kind === "departure" ? portal.stampDeparture : portal.stampArrival;
      const r = await call(walkthroughId, photoPath);
      if (!r?.ok) return { ok: false, error: r?.error || "Not available yet." };
      return { ok: true, at: (kind === "departure" ? r.departure_at : r.arrival_at) ?? null };
    },
    skipStamp: async () => ({ ok: true, at: new Date().toISOString() }),
    saveLocation: async (...a) => { if (onLocation) onLocation(...a); return { ok: true }; },
    loadStampState: loadStampState || (async () => ({ ok: true, sides: null })),
  });
}
