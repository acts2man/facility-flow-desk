#!/usr/bin/env node
// CLI for the repair-cycle cap (max 3 repair cycles per failure).
//
//   node scripts/agent/repair-ledger.mjs record "<failing output or test name>" ["what you will change"]
//        prints REPAIR n/3, or STOP and exits 3 when the failure already had 3 repairs
//   echo "<output>" | node scripts/agent/repair-ledger.mjs record -
//   node scripts/agent/repair-ledger.mjs status
//   node scripts/agent/repair-ledger.mjs reset
//
// State lives in .claude/state/repair-ledger.json (gitignored, per checkout).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { recordRepair, signatureOf, MAX_REPAIRS } from "../lib/repairLedger.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FILE = join(ROOT, ".claude/state/repair-ledger.json");
const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { failures: {} });
const save = (s) => { mkdirSync(dirname(FILE), { recursive: true }); writeFileSync(FILE, JSON.stringify(s, null, 2)); };

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "record") {
  const text = a === "-" ? readFileSync(0, "utf8") : a;
  if (!text) { console.error('usage: record "<failing output>" ["note"]'); process.exit(2); }
  const r = recordRepair(load(), signatureOf(text), b || "");
  save(r.state);
  console.log(r.message);
  process.exit(r.allowed ? 0 : 3);
} else if (cmd === "status") {
  const s = load();
  const rows = Object.entries(s.failures);
  if (!rows.length) console.log("No repairs recorded.");
  for (const [sig, v] of rows) console.log(`${sig}  ${v.attempts}/${MAX_REPAIRS}  ${v.notes.filter(Boolean).join(" | ")}`);
} else if (cmd === "reset") {
  save({ failures: {} });
  console.log("Repair ledger cleared.");
} else {
  console.error("usage: repair-ledger.mjs record|status|reset");
  process.exit(2);
}
