# Sending a very large rolled-back SQL batch in small calls (local design and proof)

# 2026-12-03 UPDATE: ONE-LINE MODE (primary) and one-line pieces (fallback)

**This is proven when** each test named below has run and its line is in `RESULTS.txt`: the one-line statement built from the real 172,715-byte lock batch (sha256 `83bbda9d...8a74`) and from a ~400 KB batch returns what the direct path returns (O3, O4); one changed character in every segment, a CR anywhere, and a missing/doubled/extra `~N~` are each refused with "NOTHING WAS RUN" (O7, O8); the line has zero line breaks and zero bytes above 127 (O1); wrong, missing, reordered and edited pieces are refused in the fallback (P6, P7). Result of the last run of `run_all.sh`: see the last lines of `RESULTS.txt` (TOTAL line). Tags: **VERIFIED** = a test in this directory ran and its line is in `RESULTS.txt`; **REPORTED** = told to me (the owner's dashboard tests); **INFERRED** = my reasoning, not run.

**Why:** the Supabase dashboard turns every LF into CR+LF (REPORTED: the md5s it returned equal the CRLF versions), which the batch's integrity guard refuses. One-line canaries of 175,033 and 450,056 characters came back exact (REPORTED, md5 `377f9147...` and `7036c3ef...`). An earlier multi-line paste was cut at exactly 100,000 characters, cause unknown (REPORTED).

## A. Files changed or added (all under `supabase/tests/sql_batch_chunking/`; nothing outside it, no live call)
`oneline.py` (new: the one-line builder + checks), `chunk_batch.py` (new `--layout oneline`, `--max-chars`, `--marker`; the old layout is untouched), `run_oneline_tests.py` (new suite, 103 checks), `make_oneline_files.sh` + `generated/` (new: the two one-line files and `SHA256SUMS`), `build_real400.sh` and `make_synth.py` (env `GUARD_BUILD` / `GUARD_FLAGS` so the batches can be built with pr-b3's `guard_build.py --ascii`), `run_all.sh` (builds the pr-b3 lock batch, checks its sha256, runs suite 4, checks `generated/`; the test role is now a member of `anon/authenticated/service_role`, as Supabase's `postgres` is INFERRED to be), `README.md`, `RESULTS.txt`. **`guard_build.py` itself is not changed** (it lives on the overseer branches); the one-line statement wraps the unchanged batch.

## B. ONE-LINE MODE
`python3 oneline.py BATCH.sql OUT.sql` (needs an ASCII batch: `guard_build.py --ascii`; refuses TAB, CR, non-ASCII, top-level transaction control inside the part to run, two different `statement_timeout` values, and a marker that occurs anywhere in the batch or is ambiguous next to it: O2). Marker is `~N~` (the one your dashboard test used); the tool checks **every segment** one by one and refuses to build if it appears in any (O2: 11 segments of the lock batch, 35 of the ~400 KB batch).

What the line is (exact order of statements; each is on the same single line):
| shape | statements, in order |
|---|---|
| rollback (the lock batch; `guard_build.py --rollback`) | 1 `begin isolation level repeatable read;` 2 `set local lock_timeout = '3s';` 3 `set local statement_timeout = '240s';` 4 `do $ol$ ... $ol$;` 5 `rollback;` 6 `execute zz_lfc_report;` |
| plain (the ~400 KB batch; ends in its own planned RAISE) | 1 `set local lock_timeout = '3s';` 2 `set local statement_timeout = '50s';` 3 `do $ol$ ... $ol$;` |
It is **one line, not one statement**: 6 or 3 statements. Statements 1, 5, 6 cannot run inside a DO (O5a: `EXECUTE 'begin ...'` is refused, 0A000), and the SET LOCALs are placed in front of the DO because a SET LOCAL inside the executed text does not re-arm the running DO (O6c). Statement 4 does: decode `~N~` to LF; **refuse "ONE-LINE REFUSED - NOTHING WAS RUN" unless md5 and byte length of the whole batch equal the values written in the statement**; (rollback shape) refuse unless the isolation level is `repeatable read`; cut out the part between the `begin` and the `rollback`, check its md5 again; `EXECUTE` it inside `BEGIN .. EXCEPTION` passing on only message, SQLSTATE, detail, hint (an untrapped error would quote the whole statement: 403 KB measured in the earlier work). The decode happens **before** the unchanged inner guard recomputes each segment's md5 and length, so that guard still refuses anything that differs (O8b).

Sizes (VERIFIED, O1): lock batch 172,715 B / 2,268 lines -> **178,961 characters**, 6 statements; ~400 KB batch (ed658246 files + one duplicate segment, built with pr-b3 `--ascii`) 399,704 B / 3,795 lines -> **408,737 characters**, 3 statements; the 266-segment synthetic batch 426,471 B -> 439,652 characters. All three are below the 450,056 characters your dashboard test accepted (REPORTED).

**What it leaves on live: nothing.** No table, no function, no trigger, no large object (O9: every catalog row count equal before and after all runs, no prepared transaction). The `PREPARE zz_lfc_report` of the lock batch lives only in the connection that ran it (session level, INFERRED to disappear when the dashboard closes the connection; if the dashboard reuses one connection, the name stays until it closes). **Exact live statements, in order:** (optional, read-only) `07_canary_long.sql` of a piece-mode build, ~94,000 characters, to test the paste length; then paste `generated/oneline_lock_1de3967e.sql` (one paste, one run). Nothing else.

Tests (all VERIFIED, RESULTS.txt):
- **O3** one-line result = direct result on the real lock batch, the ~400 KB batch, the synthetic batch and a notice batch: same SQLSTATE, same message, same notices. Locally the real batches stop at file 1 (live base tables are absent here) after their per-file md5 check of all segments; the whole-run result of the real lock batch is therefore **not** shown locally (see section E).
- **O4** a probe batch built with the same `guard_build.py --ascii --rollback` shape that does run to its end (role switches, repeatable-read snapshot with a concurrent commit, a `PREPARE`d report read after the rollback): direct and one-line reports are identical.
- **O7** CR inserted at 54 places in the payload (both batches): refused every time; a CR before every marker; a real LF or CRLF typed into the payload; a marker removed (51-52), doubled (51-52), added inside a line (40), damaged to `~N` (20): refused every time; a CR/CRLF at 45 places outside the payload: never a run with other text (refused, syntax error, or whitespace that changes nothing); cut off at 38 lengths including 100,000 exactly: never runs (syntax error, nothing ran); cut before `rollback;`: the commit guard refuses the COMMIT (O7l).
- **O8** one changed character in **each** segment (11 + 35 + 266): refused by the whole-text check (O8a), and, with the outer check satisfied by re-wrapping the changed batch, refused by the unchanged inner guard naming the segment (O8b).

### Does anything differ when the text runs through EXECUTE inside a DO? (task item 3)
| thing | direct path | one-line | still means the same? |
|---|---|---|---|
| isolation level | `begin isolation level repeatable read;` | same statement kept at top level; the DO refuses if the level is not `repeatable read` (O5d) | yes (O4c). A DO alone runs at read committed (O5c) and cannot change it (`set transaction isolation level` inside a DO: 25001, O5b) |
| snapshot | taken at the first query after BEGIN | taken at the start of the DO (a few ms later) | yes: a concurrent commit stays invisible on both paths (O4e) |
| `set local role` | top level of the batch, and `execute 'set local role ...'` inside `do $run$` | the same two forms, now one DO deeper | yes (O4d). The existing batch already ran its files through EXECUTE inside a DO |
| `statement_timeout`, `lock_timeout` | `set local` before the DO; each top-level statement gets its own timer | the same values hoisted in front of the DO; one DO = one timer for the whole run | the heavy part was already one statement (`do $run$`), so the limit means the same (O6b, O6d: cancelled with 57014 after 1 s on both paths). A SET LOCAL **inside** the batch no longer shortens or lengthens anything (O6c), so a batch with two different values is refused (O2d) |
| error text | error with LINE/POSITION | message, SQLSTATE, detail, hint only | the guard's own messages are identical (O3); a syntax error of the **outer** line quotes the rest of the line (100,083 B when cut at 100,000 characters, O7k) |
| prepared report after the rollback | `rollback; execute NAME;` | same two statements, after the DO | yes (O4a, O4f). The real `10b` file does the PREPARE through `EXECUTE format(...)`; the probe does the same (INFERRED to behave the same on the real file, which cannot run locally) |

## C. PIECE MODE, one-line layout (fallback; needs ONE scratch table = live DDL, an owner exception to CLAUDE.md 0A rule 1)
`python3 chunk_batch.py BATCH.sql --batch-id ID --layout oneline --out DIR` (same ASCII batch; `--max-chars 95000` is the limit for the **whole** call, not just the payload). Every call is one line of ASCII (P1). Piece call = `do $pw$ ... $pw$; select seq, piece_bytes, piece_md5 ...;`: decode, **reject "PIECE k REJECTED - NOTHING STORED" unless md5 and length equal the typed values**, store the decoded text. The final call (one line, 2,326-2,486 characters) checks pieces 1..N against the manifest, re-checks the whole text, then does what the one-line statement does (same `begin`/`set local`/`rollback;`/`execute` handling, so it also runs the lock batch).
Sizes (VERIFIED, P1): lock batch -> **2 pieces** (largest call 94,717 characters); ~400 KB batch -> **5 pieces** (largest 94,781). Calls: lock batch 7 (`08_canary`, `07_canary_long`, `00_create_table`, 2 pieces, `91_final`, `99_drop`), ~400 KB batch 10; `90_status` is an optional read-only call. The two canaries are read-only; `00_create_table`, the pieces and `99_drop` write to live and need your explicit go.
Left on live: the table while it exists (5 pieces = 204,800 B on disk, P8), nothing after `99_drop.sql` (catalog row counts equal to before the table existed, P8). If a chat stops halfway the pieces stay; `90_status.sql` lists them; the final call refuses until all are present (P7e).
Tests (VERIFIED): P4/P5 final-call result = direct result on all three batches and on the rollback-shape probe; **P6b one changed character in each of the 5 pieces** rejected, nothing stored; P6c in every piece a marker removed, a marker doubled, a CR, a real LF: all rejected; P6d wrong typed md5; P6e wrong typed length; P6a same piece twice (23505); **P7a missing piece, P7b reordered pieces (2 and 3 swapped), P7c a piece edited at rest with its md5 re-computed, P7d extra piece, P7e partial, P7f stale pieces of an older cut**: the final call refuses each, naming the pieces, and runs nothing; P7h the untouched pieces still run afterwards; P7i an edit without a new md5 is refused by the table's CHECK.

## D. Numbers at a glance
| | one-line mode | piece mode (one-line layout) |
|---|---|---|
| lock batch | 1 paste, 178,961 characters | 7 calls (2 pieces of at most 94,717 characters) |
| ~400 KB batch | 1 paste, 408,737 characters | 10 calls (5 pieces of at most 94,781 characters) |
| leaves on live | nothing | one table until dropped |
| live schema change | none | one scratch table (DDL, needs an exception) |
| tokens to type (INFERRED, 2.8-3.8 bytes per token) | lock ~47k-64k; ~400 KB ~108k-146k | about the same in total |

## E. What I could NOT test locally
- **The dashboard itself**: its role (and whether it may `set local role authenticated`; my test role was granted that), its default `statement_timeout` (my hoisted `set local` overrides it for the DO, but the dashboard may impose its own wrapper or limit), whether it wraps your text in its own transaction, whether it splits or comments-strips a very long line (the batches contain 226 / 320 `--` sequences and 118 / 120 `$$` inside the line; your canaries had backslashes, quotes and brackets but I do not know about `--`; the piece-mode `08_canary.sql` now contains `--`, `/* */`, `;`, `$$`), editor behaviour at 409,000 characters in one line (your 450,056-character canary arrived whole, REPORTED), the cause of the earlier 100,000-character cut, and any confirmation prompt.
- **The real lock batch beyond file 1**: it needs live tables and storage; locally it stops at `before_10a` on both paths with identical messages. The semantics it relies on (role switches, repeatable-read snapshot, PREPARE then EXECUTE after the rollback, timeouts) are shown by the probe batch of the same shape (O4-O6), not by the real file.
- What a connector (not the dashboard) does with a call; the earlier sections below are about that path.

## F. Risks
1. A paste cut short gives a syntax error whose text quotes the rest of the line (VERIFIED size 100 KB), and nothing runs. Cut at a statement boundary in the rollback shape leaves BEGIN open: a later COMMIT is refused by the commit guard (VERIFIED, O7l); whether the dashboard then rolls back is not known.
2. The line is 6 (or 3) statements, three of them typed outside the md5 check. A missing `begin` is refused (O5d), a missing `rollback;` is caught by the commit guard (O7l), a missing `execute zz_lfc_report;` would only lose the printed report (INFERRED, not run).
3. The whole batch text is the statement: it can appear in server logs and `pg_stat_activity` (INFERRED, same as the direct path).
4. `generated/` holds derived files; they are stale if pr-b3 or the batch changes. `run_all.sh` fails (O10) when they differ from a fresh build.

---
# Earlier work (connector path, multi-line pieces)

**Local only.** Nothing here touched the live database, the Supabase API or any token. Every PASS below ran on a throwaway PostgreSQL 16.15
cluster (`bash run_all.sh`: **106 checks, 0 FAIL**, about 14 s). Evidence tags: **VERIFIED** = a check in this directory ran and passed (id given),
**REPORTED** = stated by the owner/another chat/repo docs, I did not observe it, **INFERRED** = my reasoning, not run.

## 1. Verdict

| Question | Answer |
|---|---|
| Does it work? | **VERIFIED (B1–B4, C1–C5, D, E, F, K, LO\*)**. A 400 KB guarded batch is stored in 11 pieces of at most 40 KB, then one 3 KB call glues, checks and runs it in one transaction ending in the planned rollback. The run gives the same SQLSTATE and the same message as sending the batch in one call (B2; the whole error text is 22,111 B through the glue vs 22,093 B direct). |
| Calls for the real ~400 KB batch | **15** (canary, create table, 11 pieces, glue, drop). 14 for the no-DDL variant. Plus 1-2 optional read-only status/verify calls. **VERIFIED** (arithmetic of the generated files). |
| Token cost | Typing: ~409 KB of call text = **~108k–146k output tokens** (3.8–2.8 bytes/token, **INFERRED**; the tokenizer was not available offline). Reading the pieces first costs about the same again as input. Largest single call: 40,197 B = **10.6k–14.4k tokens**. Chunking does **not** reduce the total; it caps the size of each call and lets *different chats* send different pieces. |
| Live schema change | **One scratch table** (`public.zz_batch_piece`, UNLOGGED, RLS on, no policy, every client role revoked) for the table variant. **This conflicts with `CLAUDE.md` §0A rule 1 ("never run DDL through `execute_sql`") and needs an explicit owner exception.** A variant with **no DDL at all** (pieces kept as PostgreSQL large objects) also passes locally (LO1–LO20); whether Supabase's role may use it is **not testable here**. |
| Not testable here | The connector's own size limit, its approval prompt per call, whether one call is one transaction, which role it runs as. See §6. |

## 2. How it works

`guard_build.py` (origin/claude/overseer-portal-pr-b2, ed658246) output is the payload, unchanged. `chunk_batch.py` cuts it at line ends into pieces and writes the calls:

1. **`08_canary.sql`** (read-only select): ~2 KB of awkward text (tab, multibyte, `$$`, backslashes, trailing spaces, a 1.9 KB line). `canary_intact = false` means the connector rewrites text in transit; stop before sending 400 KB.
2. **`00_create_table.sql`** (table variant only): one UNLOGGED table with `CHECK (md5(body) = piece_md5 AND octet_length(body) = piece_bytes)`.
3. **`piece_NN.sql`**: `insert ... values (batch, seq, $pcNN$<text>$pcNN$, '<md5>', <bytes>) returning seq, piece_bytes, piece_md5`. The database rejects the insert if the text it received does not hash to the md5 typed next to it. The chat copies the md5 from the file; it cannot compute it, so a mis-copied md5 is a safe rejection too.
4. **`91_final.sql`** (about 3 KB): `set local lock_timeout/statement_timeout`, then a `DO` that (a) requires pieces 1..N to exist, each equal to the manifest md5 typed in the call, (b) refuses extra pieces, (c) re-hashes the glued whole (md5 and bytes), (d) `EXECUTE`s it inside `BEGIN ... EXCEPTION`, passing on only the error message, (e) raises its own error if the text ever returns normally.
5. **`99_drop.sql`**, **`90_status.sql`** (read-only resume query), **`manifest.json`**.

The inner text is the existing guard: its deferred **commit-guard trigger**, its whole-file **md5 check of all 35 segments**, its per-file re-check, and its planned final `RAISE`. None of it is changed or re-implemented.

## 3. Live call sequence and cost (real batch: 400,343 B, md5 `a96c81d5e76716ab4df03b43d3455c88`)

The 400 KB is the real overseer set (34 segments from ed658246: 5 migrations, tests, probes, rollbacks, report; 338,791 B) plus **one duplicate segment of `post_merge_check_a.sql`** to reach ~400 KB. The unpadded batch is md5 `d789482d59af585f44791ec7f277a923`.

| Piece size (counts measured on the 420 KB synthetic batch, G1; +1 call for the canary) | Pieces | Calls (table / no-DDL) | Largest call | Tokens in the largest call (INFERRED) |
|---|---|---|---|---|
| 20 KB | 22 | 26 / 25 | 20.2 KB | 5.3k–7.2k |
| **40 KB (recommended)** | **11** | **15 / 14** | **40.2 KB** | **10.6k–14.4k** |
| 60 KB | 8 | 12 / 11 | 60.2 KB | 15.8k–21.5k |
| 100 KB | 5 | 9 / 8 | 100.2 KB | 26.4k–35.8k |

Sizing basis: single calls of 144 KB and 160 KB went through and a loaded chat failed at 197 KB (**REPORTED** by the owner). 40 KB is about a quarter of the largest size known to go through. Every size in the table stored and ran the 420 KB synthetic batch (G1, **VERIFIED**); PostgreSQL is not the limit (even a 420 KB cap, i.e. 2 pieces, stored and ran: G1). **The real limit is how much one chat can type in one call, which is not testable here.**

Per piece, a chat spends about 21k–29k tokens (read it, type it back). Pieces persist in the database, so **several chats (or one chat across compactions) can each send a few pieces**; `90_status.sql` tells the next chat which are stored and intact (F1, F2, F4 **VERIFIED**).

If every call needs an approval click (**REPORTED** that there is an approval prompt), 15 calls means 15 clicks versus 1.

## 4. What the local proof showed

**Does `EXECUTE` of the multi-statement text work? Yes.** B1/B2: 420 KB, 266 files, temp tables, a `create function pg_temp...`, a deferred constraint trigger, nested `DO` blocks: same SQLSTATE `P0001` and identical message as one direct call (B2). B4: the real 400,343 B batch passes the 35-line integrity check through the glue and stops at file 1 with the same message as a direct call. (**Limit:** locally it stops at `core` with `relation "public.user_profile" does not exist`, because the live base tables are not here. Files 2–34 were never executed in this environment, either way.)

**Do the guards still fire?**
- C1 **VERIFIED**: the batch cut before its planned error, with the glue's own closing raise removed: `COMMIT BLOCKED` from the deferred trigger, nothing persisted. C3: the same cut text sent as one call behaves the same.
- C4 **VERIFIED (control)**: the same shape with no guard and no closing raise *does* commit. So "nothing persisted" in C1/C2 is an observation, not an assumption.
- C2: with the glue's closing raise, the cut text is refused and nothing persists.
- C5 **VERIFIED**: a file whose text differs from its recorded md5 is refused: `INTEGRITY GUARD FAILED - NOTHING WAS RUN`, and the marker table was not created.

**Is a wrong piece rejected? Yes.** D1 **VERIFIED**: each of one character changed, one line dropped, final newline lost, last 100 bytes cut, `\n`→CRLF, multibyte→ASCII look-alike (`é—✓`→`e-v`; piece 3 really contains multibyte characters, 39,948 B vs 39,833 characters), two characters swapped, is rejected with SQLSTATE 23514 and **nothing is stored**. D2–D4: wrong md5, wrong length, upper-case md5 are rejected. D6: re-sending a stored piece is rejected (23505). The no-DDL variant gives the same results (LO5–LO7, error `PIECE 3 REJECTED`).

**Missing or reordered piece? Refused, nothing runs.** E1 missing piece 4; E2 pieces 2 and 3 swapped (each still self-consistent): refused naming `2 3`; E3 extra piece; E4 piece under another batch id; E5 piece edited at rest **with its md5 and length also edited** (passes the table's own CHECK, still refused naming 5); E6 wrong whole-text md5 or length typed into the glue; E8 stale pieces of an older cut. F3: only 6 of 11 pieces stored: refused naming 7..11. All **VERIFIED**; after all the refusals the untouched pieces still ran (E7).

**Stops halfway (F1–F7, K1–K2, LO16–LO18, VERIFIED).**
- Chat stops after k pieces: they stay; the status query lists them; the next chat sends the rest; the final call refuses until all are present.
- Backend killed during the glue (420 KB batch with a 30 s sleep inside): rolled back, nothing persisted, pieces intact (F5).
- Statement timeout during the glue: SQLSTATE 57014, nothing persisted, error text 184 B (F6, F7).
- Server crash: the **UNLOGGED table survives but is empty**; the glue then refuses and runs nothing (K1, K2). The large-object pieces survive a crash (LO18).

## 5. Defects my first draft had, found by these tests

1. **Error text blow-up.** An error escaping `EXECUTE` carries the whole statement in its CONTEXT line: **403,549 B instead of 3,152 B** returned to the caller (measured). The glue now traps and re-raises only the message, keeping SQLSTATE, detail and hint.
2. **Cancel escapes the trap.** `WHEN OTHERS` does not catch `query_canceled` (statement timeout, user cancel): it returned a **420,637 B** error (F7 failed first). There is now an explicit `WHEN query_canceled` branch (184 B).
3. **`set local statement_timeout` inside the batch no longer shortens anything** once the batch runs inside one `DO` (J2), whereas as a top-level statement it does (J1). The glue therefore sets the 3 s lock and 50 s statement caps *before* the `DO` (J3).
4. **Stale pieces.** Re-cutting into the same directory left old `piece_NN.sql` files that a later send would have included. `chunk_batch.py` now deletes them first.
5. **Hand-written `begin; ... rollback;` cannot run through `EXECUTE`** (`0A000: EXECUTE of transaction commands is not implemented`, L2). `chunk_batch.py` refuses such text (L1); `guard_build.py` output has none.

## 6. What cannot be tested locally

- The connector's **own size limit**, its **approval prompt**, per-call rate limits, and whether it rewrites text (the canary is the first live call for that reason).
- Whether **one connector call is one implicit transaction** over one connection. The existing batches already depend on this (commit guard, `set local`); the glue depends on it equally, no more. A pooler in transaction mode is also untested; because pieces persist in the database, the method does not need one connection across calls.
- The role the connector runs as (assumed: a non-superuser owner with BYPASSRLS, like Supabase's `postgres`; the test role is exactly that, A0), the default `statement_timeout` of that role, and whether `lo_*` functions are allowed there (no-DDL variant).
- Supabase advisors, `pg_stat_statements`, log retention.
- The real batch beyond file 1 (needs the live base tables).

## 7. What stays on live afterwards (table variant)

| Item | Measured locally | On live |
|---|---|---|
| Objects | 13 fingerprint items in `public` (the 5 columns plus the table's constraints/indexes; exact list in the H1 line of RESULTS.txt) (H1) | same, **INFERRED** |
| Size | 400,343 B of pieces = **204,800 B** (8 KB heap, 120 KB toast, 24 KB pkey), 0.51× the text, pglz-compressed (H2) | **INFERRED** similar |
| WAL | storing the pieces: **440 B** unlogged vs 125,784 B for an ordinary table (H3); the rolled-back run writes ~0.92 MB of WAL (catalog rows of the temporary objects) **the same with or without the glue** (H4); CREATE TABLE 217,752 B and DROP TABLE 5,528 B in one ad hoc measurement (not part of `run_all.sh`) | **INFERRED** |
| Baselines | `docs/agent/context/db-baseline.json` `counts.tables` 245 → 246 if refreshed while the table exists (and it would be listed as live-only by `--db-drift`); policy counts unchanged; the `public` fingerprint used by the overseer proofs (07a/07b) shows +13 items on both sides of a before/after comparison, so those proofs still balance. A Supabase advisor note "RLS enabled, no policy" is likely (**INFERRED**, not run) | |
| After `drop table` | `public` fingerprint **identical** to before (H7); catalog row counts in pg_class, pg_attribute, pg_type, pg_constraint, pg_index, pg_depend, pg_namespace **equal** the "before" counts (H8); no toast, type or stats leftover (H9) | **INFERRED** same |
| If the run stops early and nobody drops it | table + pieces stay (up to ~200 KB, the SQL text of the proof). It is locked: anon, authenticated and service_role get `42501` on select/insert/delete/truncate (A2). A forgotten table is the main hygiene risk. A crash empties it; the table remains | |
| `DELETE` vs `TRUNCATE` vs `DROP` | `DELETE` returns no space (H5); `TRUNCATE` leaves 32 KB of empty index pages (H6); `DROP` removes everything | |

**No-DDL variant (large objects, `--store lo`):** no relation is added and the catalog counts do not move (LO1); but the pieces are **not compressed and always WAL-logged** (420 KB → 590 KB in `pg_largeobject`, 465 KB of WAL, LO2), they survive a crash (LO18), cleanup is `lo_unlink` (LO20) and the freed pages are reclaimed only by vacuum. A non-superuser owner cannot even `count(*)` `pg_largeobject`. **Finding LO15b:** any role may *create* a large object (PUBLIC can execute `lo_from_bytea`); it can only squat on a number in our range, which makes our store refuse; it cannot read, overwrite or delete ours (LO15). It still writes data to a live system catalog, so the "writes need explicit confirmation" rule applies to both variants.

## 8. Rules this touches (stated plainly)

- **Table variant = the one live schema change, and it is DDL sent through `execute_sql`** (create and drop). `CLAUDE.md` §0A rule 1 forbids that. It needs a one-off written exception from the owner naming this table. It is not a migration and must never become one.
- Both variants **write** to live (piece inserts / large objects, then removal). The standing "this session is read-only for the live Supabase data; any write must be explicitly confirmed" rule applies to each call.
- Both variants run **text stored in the database** as the connector's role. The stored text can run only if its md5 equals the manifest typed into the glue call (E5), nothing but the owner role can write it (A2/LO15), and it is never run twice by accident (a stale batch cannot match a new manifest, E8).
- The simplest alternative with **no live write at all** is for the owner to run the file from their own machine with `psql` or the SQL editor. Not tested here and out of scope.

## 9. Recommendation

Use the **table variant at 40 KB pieces** if the owner grants the DDL exception for one table and its removal; otherwise use `--store lo` if a read-only canary plus one test piece (`lo_from_bytea` and `lo_get`) works on live. Send `08_canary.sql` first. Send the pieces from as many chats as needed; send `91_final.sql` last; then `99_drop.sql`; then check the table (or the large objects) is gone.

## 10. Files

`chunk_batch.py` (the tool; text only), `make_synth.py`, `build_real400.sh`, `run_local_tests.py` (A–F, L, M), `run_footprint_tests.py` (G, H, J, K), `run_lo_tests.py` (LO\*), `h.py` (one call = one fresh connection = one simple-protocol message), `run_all.sh` (everything, as the `postgres` OS user: `runuser -u postgres -- bash supabase/tests/sql_batch_chunking/run_all.sh`), `RESULTS.txt` (the PASS lines of the last run).
