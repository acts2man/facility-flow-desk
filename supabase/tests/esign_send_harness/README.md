Runs the real `pandadoc-send` handler (single-form and packet send, preview included) with Supabase, SignWell and PandaDoc faked.
Checks: the accept/decline and notice tags are in the Word file, the draft-then-field-check-then-send order, the fallback tag spelling,
"nothing sent" when no tick boxes are stored, and that the PandaDoc path still sends.

    deno run -A --node-modules-dir=none --no-lock --import-map=import_map.json run.ts   (from this folder)

Not covered: SignWell's real behaviour (the fake stores whatever the test says it stores).
