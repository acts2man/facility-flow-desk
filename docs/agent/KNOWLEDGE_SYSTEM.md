# The CRM knowledge system

What the AI Developer is allowed to believe about this CRM, where each belief comes from, and how it stops being believed when
the code moves. Three layers, all machine-readable, all checked in CI by `node scripts/agent/arch-index.mjs --check`:

| Layer | Built by | Answers |
|---|---|---|
| Architecture index | `infra/agent/lib/archIndex.mjs` (rebuilt from the checkout every run) | Which files exist, what imports what, which routes and permission gates exist, which tables and RPCs each file names, which domain a file belongs to, which tests cover it. |
| Database model | `infra/agent/lib/dbIndex.mjs` (folds the committed migrations) + `docs/agent/context/db-baseline.json` (read once from live) | What a table's columns, constraints, indexes, policies and triggers are; which function is SECURITY DEFINER; what a cron job runs; **and which of those facts the repository cannot explain at all.** |
| Knowledge store | `docs/agent/context/knowledge.json` via `infra/agent/lib/knowledge.mjs` | The rules that make a change safe or unsafe - and, for each one, whether it is verified, merely documented, an assumption, or an open question. |


## Why the database half exists

The architecture index knows that `src/pages/Tasks.jsx` names the table `task`. It does not know that `task`'s policies branch on
`task_type`, that eleven triggers fire on it, or that it has 62 columns - and the migrations do not know either, because `task`
reached its name through `alter table compliance_task rename to task` and the original table predates the migration ledger.

Measured on 2026-11-17: **83 of the 245 live tables have no `CREATE TABLE` in any committed migration**, 41 more appear only
through later `ALTER`s, live has 43 cron jobs where the folded migrations can see 14, and 414 statements inside `DO` blocks are
dynamic (`execute format(...)`) and cannot be read statically at all. An agent working from the repository alone would have to
invent columns. `db-baseline.json` is the committed, live-read answer for exactly those gaps, and
`node scripts/agent/arch-index.mjs --db-drift` prints where the two still disagree.

## Provenance: the five levels

Every knowledge record carries one, and the bottom two are **never** served as fact:

- **`verified_code`** - computed from or quoted out of committed source. Evidence paths are pinned by git blob sha.
- **`verified_live`** - read from the live database by read-only introspection. Carries `verified_at` and goes stale after `max_age_days` (default 120).
- **`documented`** - a person wrote it in a repository document. Pinned by sha too, but by the sha of **the cited section**, not the whole file: adding an unrelated section to CLAUDE.md must not stale fifteen records, while editing the section they cite must. A section is the heading and its **own body**, stopping at the next heading of any level - subsections are not included, because a `##` section of CLAUDE.md spans tens of thousands of characters (57798 for `## 10. USER ROLES AND ACCESS` against 1482 for its own body), which is barely narrower than pinning the file. **Cite the narrowest heading that contains the claim**, which is usually a `###`.
- **`assumption`** - a working belief. Must carry `how_to_verify`.
- **`open_question`** - a known hole. Must carry `what_would_answer_it`.

`queryKnowledge()` returns `{ facts, unverified, questions }` as three separate lists precisely so a caller cannot blur them,
and `arch.mjs know` prints them with the instruction that `facts` may be stated, `unverified` must be re-checked and said to be
unverified, and `questions` must not be answered by guessing.

**Staleness is not an error.** When a pinned evidence file changes, the record moves from `facts` to `unverified` with the
reason. CI does **not** fail for that - otherwise every CLAUDE.md edit would be a red build. CI fails only when the store's
shape is invalid, a record points at a file that no longer exists, or the baseline no longer describes the live schema.

## Using it (the agent's read-only tools)

```
node /opt/agent/tools/arch.mjs db <table>        # columns, constraints, RLS, policies, triggers, and the file each fact came from
node /opt/agent/tools/arch.mjs fn <name>         # every committed definition of a database function, newest last
node /opt/agent/tools/arch.mjs users <table>     # what inside the database reads or writes it (functions, triggers, views, crons)
node /opt/agent/tools/arch.mjs dbsearch "<words>"
node /opt/agent/tools/arch.mjs know "<words>"    # facts / unverified / open questions
node /opt/agent/tools/arch.mjs drift             # repository vs live
```

Outside the sandbox the same queries are `node scripts/agent/knowledge.mjs query ...` and `node scripts/agent/arch-index.mjs`.

## Contributing knowledge from a finished task

A finished engineering task is the only moment when someone has actually read the code. Leave the finding behind:

```
node scripts/agent/knowledge.mjs add --id lead-status-drives-tentative-hold --topic pipeline \
  --provenance verified_code --evidence src/lib/tentativeHold.js --tables lead --domains leads-pipeline \
  --by "issue #1234" --statement "..."
node scripts/agent/knowledge.mjs repin --id some-existing-id     # after re-reading changed evidence
node scripts/agent/knowledge.mjs check                           # what CI runs
```

`add` refuses a record that cannot be checked: no evidence for a `verified_code`/`documented` claim, an unknown domain or table,
an assumption with no `how_to_verify`, an open question with no `what_would_answer_it`.

## Refreshing the live baseline

The baseline is schema only: **no rows, no function bodies, no cron command text** (function bodies and cron commands have
historically carried secrets - see CLAUDE.md section 11), and the generator refuses to write a file that trips the repository's
own secret scanner. Run these read-only queries against the live project, save each result verbatim into one directory, then
rebuild:

```
mkdir -p /tmp/live     # one file per query, exactly as returned

# tables.txt / views.txt / crons.txt  (three columns of one row)
select
 (select string_agg(name||'|'||cols||'|'||case when rls then 1 else 0 end,'~' order by name) from (
    select c.relname as name, c.relrowsecurity as rls,
           (select count(*) from information_schema.columns k where k.table_schema='public' and k.table_name=c.relname) as cols
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relkind='r') t) as tables,
 (select string_agg(c.relname||'|'||(select count(*) from information_schema.columns k where k.table_schema='public' and k.table_name=c.relname),'~' order by c.relname)
    from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='v') as views,
 (select string_agg(jobname||'|'||schedule||'|'||case when active then 1 else 0 end||'|'||
    coalesce(substring(command from 'functions/v1/([a-z0-9_-]+)'),'')||'|'||
    coalesce(substring(command from '(?:select|perform)\s+(?:public\.)?([a-z_]+)\s*\('),''),'~' order by jobname) from cron.job) as crons;

# cols1.txt ... colsN.txt  - columns ONLY for tables that have no CREATE TABLE in a migration.
# The list comes from: node scripts/agent/arch-index.mjs --db-drift  (live_only_tables + tables_without_a_create_file).
# Batch them so each result stays readable:
with want(n) as (select unnest(string_to_array('<comma,separated,table,names>',',')))
select string_agg(t.row,'~' order by t.tbl) from (
  select cl.relname as tbl, cl.relname||'|'||string_agg(a.attname||':'||
    replace(replace(replace(format_type(a.atttypid,a.atttypmod),'timestamp with time zone','timestamptz'),
            'character varying','varchar'),'time without time zone','time')||':'||
    case when a.attnotnull then 1 else 0 end, ',' order by a.attnum) as row
    from pg_attribute a join pg_class cl on cl.oid=a.attrelid join pg_namespace ns on ns.oid=cl.relnamespace
   where ns.nspname='public' and cl.relkind='r' and a.attnum>0 and not a.attisdropped and cl.relname in (select n from want)
   group by cl.relname) t;

# fns.txt - one comma-separated list of function names, a trailing * meaning SECURITY DEFINER.
# Extension functions (pg_trgm, fuzzystrmatch) are excluded on purpose.
select string_agg(p.proname||case when p.prosecdef then '*' else '' end, ',' order by p.proname)
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f';

# policies.txt
select string_agg(tablename||'|'||policyname||'|'||cmd||'|'||coalesce(array_to_string(roles,'+'),'')||'|'||permissive||'|'||
  case when coalesce(qual,'')='true' then 'OPEN' when qual is null then ''
       when qual ~ '^\(?\s*[a-z_]+\(\)\s*\)?$' then regexp_replace(qual,'[()\s]','','g')||'()' else 'expr' end||'|'||
  case when coalesce(with_check,'')='true' then 'OPEN' when with_check is null then ''
       when with_check ~ '^\(?\s*[a-z_]+\(\)\s*\)?$' then regexp_replace(with_check,'[()\s]','','g')||'()' else 'expr' end,
  '~' order by tablename, policyname) from pg_policies where schemaname='public';

# triggers.txt
select string_agg(c.relname||'|'||t.tgname||'|'||
  case when (t.tgtype::int & 2)>0 then 'before' when (t.tgtype::int & 64)>0 then 'instead' else 'after' end||'|'||
  concat_ws('+', case when (t.tgtype::int & 4)>0 then 'insert' end, case when (t.tgtype::int & 8)>0 then 'delete' end,
                 case when (t.tgtype::int & 16)>0 then 'update' end, case when (t.tgtype::int & 32)>0 then 'truncate' end)||'|'||
  case when (t.tgtype::int & 1)>0 then 'row' else 'stmt' end||'|'||p.proname||'|'||
  case when t.tgenabled='D' then 'disabled' else 'enabled' end, '~' order by c.relname, t.tgname)
  from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace join pg_proc p on p.oid=t.tgfoid
 where n.nspname='public' and not t.tgisinternal;
```

Then:

```
node scripts/agent/db-baseline.mjs --in /tmp/live --read-at <YYYY-MM-DD> --ledger-max <max(version) in the ledger>
node scripts/agent/arch-index.mjs --check
```

A policy predicate is reduced to a shape on purpose: **`OPEN` means the predicate is literally `true`** - every authenticated
caller passes, so that table's real gate is application code or a SECURITY DEFINER function. 112 of the 246 live policies were
`OPEN` when this was written, including on `resident`, `accounting_invoice`, `accounting_payment`, `lead`, `staff`, `timecard`
and `user_profile`. A plan must never be justified with "RLS will stop it".

## The re-pin gate: why the agent has to open the store, not only write to it

A knowledge store nobody maintains is worse than none, because it keeps reading as verified while the code has moved. So:

```
node scripts/agent/knowledge.mjs check --changed-since <base-ref>
```

fails when a file this change touches is cited as evidence by a record whose sha no longer matches - that record has to be
re-read and re-pinned (`node scripts/agent/knowledge.mjs repin --id <id>`). It runs in the `care-hub tests` job against the
pull request's base commit.

It blames only the change that staled a record. A record staled by somebody else's earlier change is **not** listed: failing
on those would turn every documentation edit into a red build for whoever opened the next pull request, and a signal that
cries wolf gets switched off. Those records simply stop being served as fact (`queryKnowledge` returns them under
`unverified`) until someone re-reads them.

Re-pinning is not a rubber stamp: it records that a person or a run **re-read the evidence and the claim still holds**. If the
claim no longer holds, edit the statement, or change the provenance to `open_question`, instead of re-pinning it.


## What this layer does NOT do

It finds candidates and records grounds. It does not prove behaviour: the static analysis is regexes over SQL and JavaScript,
`DO`-block dynamic SQL is invisible to it, and a `documented` record is only as true as the document. Nothing here authorises a
change: the protected-path policy (`infra/agent/lib/policy.mjs`), the release gate and human review are unchanged.
