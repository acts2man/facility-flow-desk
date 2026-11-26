#!/usr/bin/env node
// Prints the single SQL statement for the time-off cron_token LIVE DRY RUN (always ends in RAISE EXCEPTION = rolled back).
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const mig = fs.readdirSync(path.join(root, "supabase/migrations")).find((f) => f.endsWith("_time_off_callers_send_cron_token.sql"));
const migSql = fs.readFileSync(path.join(root, "supabase/migrations", mig), "utf8");
if (migSql.includes("$mig$") || migSql.includes("$dry$")) throw new Error("migration contains a reserved quote tag");
const tpl = fs.readFileSync(path.join(root, "supabase/tests/time_off_cron_token/02_live_dry_run.sql"), "utf8");
process.stdout.write(tpl.replace("{{MIGRATION}}", () => migSql));
