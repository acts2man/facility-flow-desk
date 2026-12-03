# Sending a very large rolled-back SQL batch in small calls (local design and proof)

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
- Both variants run **text stored in the database** as the connector's role. The stored text can run only if its md5 matches the manifest typed into the glue call (E5), nothing but the owner role can write it (A2/LO15), and it is never run twice by accident (a stale batch cannot match a new manifest, E8).
- The simplest alternative with **no live write at all** is for the owner to run the file from their own machine with `psql` or the SQL editor. Not tested here and out of scope.

## 9. Recommendation

Use the **table variant at 40 KB pieces** if the owner grants the DDL exception for one table and its removal; otherwise use `--store lo` if a read-only canary plus one test piece (`lo_from_bytea` and `lo_get`) works on live. Send `08_canary.sql` first. Send the pieces from as many chats as needed; send `91_final.sql` last; then `99_drop.sql`; then check the table (or the large objects) is gone.

## 10. Files

`chunk_batch.py` (the tool; text only), `make_synth.py`, `build_real400.sh`, `run_local_tests.py` (A–F, L, M), `run_footprint_tests.py` (G, H, J, K), `run_lo_tests.py` (LO\*), `h.py` (one call = one fresh connection = one simple-protocol message), `run_all.sh` (everything, as the `postgres` OS user: `runuser -u postgres -- bash supabase/tests/sql_batch_chunking/run_all.sh`), `RESULTS.txt` (the PASS lines of the last run).
