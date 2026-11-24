#!/usr/bin/env node
// Prints the single SQL statement for the app_config write-gate LIVE DRY RUN (supabase/tests/app_config_rls/02_live_dry_run.sql
// with the migration spliced in). The statement always ends in RAISE EXCEPTION, so running it changes nothing.
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const mig = fs.readdirSync(path.join(root, "supabase/migrations")).find((f) => f.endsWith("_app_config_write_gate.sql"));
const migSql = fs.readFileSync(path.join(root, "supabase/migrations", mig), "utf8");
if (migSql.includes("$mig$")) throw new Error("migration contains the $mig$ quote tag");
const tpl = fs.readFileSync(path.join(root, "supabase/tests/app_config_rls/02_live_dry_run.sql"), "utf8");
process.stdout.write(tpl.replace("{{MIGRATION}}", () => migSql));
