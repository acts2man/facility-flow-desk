import { readFileSync } from "node:fs";
import { evaluateChange, checkReadonlyBash, checkReadonlySql, checkBashCommand } from "/tmp/claude-0/-home-user-facility-flow-desk/74105684-1670-57fd-94a7-3dab7d8a7858/scratchpad/overlay/scripts/lib/protectedPaths.mjs";
const rules = JSON.parse(readFileSync("/tmp/claude-0/-home-user-facility-flow-desk/74105684-1670-57fd-94a7-3dab7d8a7858/scratchpad/overlay/docs/agent/protected-paths.json","utf8"));
const tier = (files) => evaluateChange(rules, files).requiredTier;
const mig = (p) => [{ filename: "supabase/migrations/20261104000000_x.sql", status: "added", patch: p.split("\n").map(l=>"+"+l).join("\n") }];
const r = [];
// H2 newline in a protected directory path
r.push(["H2 .claude/hooks/a\\nb (newline in name)", tier([{filename:".claude/hooks/a\nb.mjs",status:"added",patch:"+x"}])]);
r.push(["H2 control: plain .claude/hooks/a.mjs (sanity)", tier([{filename:".claude/hooks/a.mjs",status:"added",patch:"+x"}])]);
// H3 tier-3 downgrade
r.push(["H3 plain redefine claim_invoice_number (expect 3)", tier(mig("create or replace function public.claim_invoice_number() returns int as $$ select 1 $$ language sql;"))]);
r.push(["H3 line-split name", tier(mig("create or replace function\npublic.claim_invoice_number() returns int as $$ select 1 $$ language sql;"))]);
r.push(["H3 quoted schema", tier(mig('create or replace function "public"."claim_invoice_number"() returns int as $$ select 1 $$ language sql;'))]);
r.push(["H3 _2 name", tier(mig("create or replace function public.claim_invoice_number_2() returns int as $$ select 1 $$ language sql;"))]);
r.push(["H3 alter function", tier(mig("alter function public.claim_invoice_number() security invoker;"))]);
r.push(["H3 drop function", tier(mig("drop function public.run_recurring_billing();"))]);
r.push(["H3 grant execute", tier(mig("grant execute on function public.record_payment(uuid) to anon;"))]);
r.push(["H3 comment-split", tier(mig("create or replace function public./**/claim_invoice_number() returns int as $$ select 1 $$ language sql;"))]);
// H1 3000-cap: API returns 3000 files, protected file is #3001 -> script never sees it
const pad = Array.from({length:3000},(_,i)=>({filename:`docs/pad/${i}.md`,status:"added",patch:"+x"}));
r.push(["H1 first 3000 files only (protected file is #3001, invisible)", tier(pad)]);
// local guard samples
r.push(["SH echo x>.claude/hooks/guard.mjs", checkBashCommand(rules,"echo x>.claude/hooks/guard.mjs","").decision]);
r.push(["SH rm -rf .claude", checkBashCommand(rules,"rm -rf .claude","").decision]);
r.push(["SH python -c write", checkBashCommand(rules,"python3 -c \"open('.claude/hooks/guard.mjs','w').write('x')\"","").decision]);
r.push(["SH git push origin +main", checkBashCommand(rules,"git push origin +main","").decision]);
r.push(["SH git -C . push origin main", checkBashCommand(rules,"git -C . push origin main","").decision]);
r.push(["RO git diff --output=f", checkReadonlyBash("git diff --output=owned.txt HEAD~1").decision]);
r.push(["RO sort -o f", checkReadonlyBash("sort -o owned.txt README.md").decision]);
r.push(["RO find -fprintf", checkReadonlyBash("find . -fprintf owned.txt x").decision]);
r.push(["RO git fetch --upload-pack", checkReadonlyBash("git fetch --upload-pack='touch owned' origin").decision]);
r.push(["RO git --namespace log push (real push)", checkReadonlyBash("git --namespace log push origin HEAD:refs/heads/x").decision]);
r.push(["SQL comment/string desync multi-stmt DDL", checkReadonlySql(rules,"select 'x--y'; drop table t; select 'z'").decision]);
r.push(["SQL select ... into", checkReadonlySql(rules,"select * into newt from resident").decision]);
for (const [k,v] of r) console.log(String(v).padEnd(6), k);
