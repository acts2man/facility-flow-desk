#!/usr/bin/env node
// Prints the single SQL statement for the storage stage 3 batch 4 LIVE DRY RUN (always ends in RAISE EXCEPTION = rolled back).
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const mig = fs.readdirSync(path.join(root, "supabase/migrations")).find((f) => f.endsWith("_storage_stage3_batch4_private_discharge_paperwork.sql"));
const migSql = fs.readFileSync(path.join(root, "supabase/migrations", mig), "utf8");
if (migSql.includes("$mig$")) throw new Error("migration contains the $mig$ quote tag");
const tpl = fs.readFileSync(path.join(root, "supabase/tests/storage_stage3_batch4/02_live_dry_run.sql"), "utf8");
process.stdout.write(tpl.replace("{{MIGRATION}}", () => migSql));
