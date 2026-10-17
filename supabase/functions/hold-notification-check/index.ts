// Disabled. This function used to send MasterCare 48-hour and return hold
// notices by email. It now does nothing: no email, no table reads, no writes.
// The original (version 65) is in git history; see the commit before this one.
Deno.serve(() =>
  new Response(
    JSON.stringify({ ok: false, error: "Disabled. Replaced by a click-to-send flow." }),
    { status: 410, headers: { "Content-Type": "application/json" } },
  )
);
