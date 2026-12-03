#!/usr/bin/env python3
"""Split ONE large guarded SQL batch (built by guard_build.py) into small calls a chat can type, plus the one small call that glues them.

NOTHING HERE TALKS TO A DATABASE. It only writes text files.  (Design + local proof: supabase/tests/sql_batch_chunking/README.md)

usage: chunk_batch.py BATCH.sql --batch-id ID --max-bytes N --out DIR [--store table|lo] [--lo-base N] [--no-final-raise] [--allow-txn-control]
       chunk_batch.py BATCH.sql --batch-id ID --layout oneline [--max-chars 95000] [--marker "~N~"] --out DIR      (FALLBACK to oneline.py; table store only)

  --layout oneline  every call is ONE LINE of ASCII (no LF, no CR, no byte above 127), each whole call at most --max-chars characters, so an editor that turns
                    LF into CR+LF cannot change it. Needs an ASCII batch (guard_build.py --ascii) without TAB. Handles both batch shapes (plain, and the
                    "begin isolation level repeatable read; ... rollback; execute NAME;" shape of guard_build.py --rollback). The piece statement decodes the
                    marker, checks md5 + length of its piece, and only then stores it; the final call is built like oneline.py's statement but reads the pieces.

  --store table  (default) pieces go into ONE scratch table. Needs live DDL: CREATE TABLE and DROP TABLE (an owner exception to CLAUDE.md 0A rule 1).
  --store lo     pieces go into PostgreSQL large objects numbered LO_BASE+1.. : NO live DDL at all. Same checks, same glue.
  --no-final-raise  TEST ONLY: leaves out the glue's own closing raise, so the inner commit guard can be seen working on its own.

writes into DIR (old piece_NN.sql files in DIR are removed first, so a stale piece can never be sent with a new batch):
  08_canary.sql   READ-ONLY select of a ~2 KB text full of awkward characters. Send it FIRST: canary_intact = false means the connector changes text in transit.
  00_create_table.sql   (table store only) the scratch table
  piece_NN.sql    one call per piece: the piece text in a dollar-quote + its md5 + byte length; the database rejects a mismatch
  90_status.sql   read-only: which pieces are stored and intact (to resume after a stopped chat)
  91_final.sql    the one small call: checks every piece against the manifest, re-checks the whole text, runs it in ONE transaction
  99_drop.sql     removes the pieces (table store: drops the table; lo store: lo_unlink of each piece)
  manifest.json   batch id, piece count, bytes and md5 of every piece and of the whole text
Pieces are cut at line ends only (never inside a UTF-8 character) unless one single line is longer than --max-bytes.
"""
import hashlib, json, os, re, sys

TABLE = "public.zz_batch_piece"

CREATE_TABLE = f"""-- The ONLY live schema change of the table variant: one scratch table. UNLOGGED = no WAL, not replicated, emptied by a crash.
-- Secure by default (CLAUDE.md 0B): RLS on, no policy, every client role revoked. Only the owner role the connector uses can touch it.
create unlogged table {TABLE} (
  batch_id    text not null check (batch_id ~ '^[a-z0-9_-]{{1,40}}$'),
  seq         int  not null check (seq between 1 and 999),
  body        text not null,
  piece_md5   text not null check (piece_md5 ~ '^[0-9a-f]{{32}}$'),
  piece_bytes int  not null,
  primary key (batch_id, seq),
  constraint zz_batch_piece_integrity check (md5(body) = piece_md5 and octet_length(body) = piece_bytes)
);
alter table {TABLE} enable row level security;
revoke all on {TABLE} from public, anon, authenticated, service_role;
"""

TXN_WORDS = {"begin", "start", "commit", "end", "rollback", "abort", "savepoint", "release", "prepare", "vacuum", "listen", "unlisten", "reindex", "cluster"}

# awkward on purpose: tab, multibyte, backslashes, $$, quotes, %, trailing spaces, blank lines, one 1.9 KB line, comments
CANARY = ("canary: tab\there; multibyte é — ✓; backslash \\ and \\n; dollar $$ and $x$; quote ' and ''; percent %s %%; trailing spaces   \n"
          "\n\n  indented line\n" + "long line " + "0123456789abcdef" * 120 + "\n-- comment line\n/* block */\nend of canary\n")


def top_level_statements(text):
    """The statements of TEXT with every string, dollar-quoted block and comment blanked out (what a transaction-control check must look at)."""
    out, i, n = [], 0, len(text)
    while i < n:
        two = text[i:i + 2]
        if two == "--":
            j = text.find("\n", i); i = n if j < 0 else j
        elif two == "/*":
            j = text.find("*/", i + 2); i = n if j < 0 else j + 2
        elif text[i] == "'":
            j = i + 1
            while j < n:
                if text[j] == "'" and text[j + 1:j + 2] == "'": j += 2
                elif text[j] == "'": break
                else: j += 1
            i = j + 1; out.append(" ")
        elif text[i] == "$":
            m = re.match(r"\$([A-Za-z_\u0080-￿][\w\u0080-￿]*)?\$", text[i:])
            if m:
                tag = m.group(0); j = text.find(tag, i + len(tag)); i = n if j < 0 else j + len(tag); out.append(" ")
            else:
                out.append(text[i]); i += 1
        else:
            out.append(text[i]); i += 1
    return [x.strip() for x in "".join(out).split(";") if x.strip()]


def txn_control_findings(text):
    bad = []
    for st in top_level_statements(text):
        w = st.split(None, 1)[0].lower()
        if w in TXN_WORDS or re.search(r"\bconcurrently\b", st, re.I) or re.match(r"alter\s+system\b", st, re.I): bad.append(st[:60])
    return bad


def split(text, max_bytes):
    """list of str pieces; each ends at a newline; sizes in UTF-8 bytes."""
    pieces, cur, cur_b = [], [], 0
    for line in text.splitlines(keepends=True):
        lb = len(line.encode("utf-8"))
        if lb > max_bytes:                       # one huge line: cut inside it at a character boundary
            if cur: pieces.append("".join(cur)); cur, cur_b = [], 0
            buf, bb = "", 0
            for ch in line:
                cb = len(ch.encode("utf-8"))
                if bb + cb > max_bytes: pieces.append(buf); buf, bb = "", 0
                buf += ch; bb += cb
            if buf: pieces.append(buf)
            continue
        if cur_b + lb > max_bytes and cur:
            pieces.append("".join(cur)); cur, cur_b = [], 0
        cur.append(line); cur_b += lb
    if cur: pieces.append("".join(cur))
    return pieces


def glue_tail(final_raise):
    """The run step shared by both stores. Only the message is passed on: an untrapped error would print the whole statement text in its CONTEXT line
    (measured: 403,549 bytes instead of 3,152). QUERY_CANCELED is not caught by WHEN OTHERS, so it has its own branch."""
    extra = "  raise exception 'GLUE: the batch returned without its planned final error. Rolled back.';\n" if final_raise else ""
    return f"""  begin
    execute v_text;
  exception
    when query_canceled then   -- statement_timeout or a cancel request
      raise exception 'GLUE: the run was cancelled (statement timeout or cancel request). Rolled back; the stored pieces are untouched.' using errcode = '57014';
    when others then
      get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate, v_detail = pg_exception_detail, v_hint = pg_exception_hint;
      raise exception using message = v_msg, errcode = v_state, detail = coalesce(v_detail, ''), hint = coalesce(v_hint, '');
  end;
{extra}end $glue$;
"""


def table_files(out, batch_id, pieces, man, raw, final_raise):
    for i, p in enumerate(pieces, 1):
        tag = f"$pc{i:02d}$"; pm = man["pieces"][i - 1]
        open(os.path.join(out, f"piece_{i:02d}.sql"), "w", encoding="utf-8", newline="").write(
            f"insert into {TABLE} (batch_id, seq, body, piece_md5, piece_bytes) values ('{batch_id}', {i}, {tag}{p}{tag}, '{pm['md5']}', {pm['bytes']}) "
            f"returning seq, piece_bytes, piece_md5;\n")
    n = len(pieces); arr = ",\n    ".join(f"'{x['md5']}'" for x in man["pieces"])
    final = f"""set local lock_timeout = '3s';
set local statement_timeout = '50s';
do $glue$
declare
  c_batch  constant text   := '{batch_id}';
  c_n      constant int    := {n};
  c_bytes  constant bigint := {len(raw)};
  c_md5    constant text   := '{man["md5"]}';
  c_pieces constant text[] := array[
    {arr}];
  v_text text; v_bad text := ''; v_i int; v_msg text; v_state text; v_detail text; v_hint text;
begin
  -- 1. pieces 1..N must exist, each with exactly the md5 the manifest lists AND a body that really hashes to it
  for v_i in 1..c_n loop
    if not exists (select 1 from {TABLE} p where p.batch_id = c_batch and p.seq = v_i and p.piece_md5 = c_pieces[v_i] and md5(p.body) = c_pieces[v_i]) then
      v_bad := v_bad || v_i || ' ';
    end if;
  end loop;
  if v_bad <> '' then raise exception 'GLUE REFUSED - NOTHING WAS RUN. Pieces missing or different from the manifest: %', v_bad; end if;
  if (select count(*) from {TABLE} where batch_id = c_batch) <> c_n then
    raise exception 'GLUE REFUSED - NOTHING WAS RUN. Extra pieces stored for batch %: %', c_batch,
      (select string_agg(seq::text, ',' order by seq) from {TABLE} where batch_id = c_batch and seq > c_n);
  end if;
  -- 2. the whole text, in order
  select string_agg(body, '' order by seq) into v_text from {TABLE} where batch_id = c_batch;
  if md5(v_text) <> c_md5 or octet_length(v_text) <> c_bytes then
    raise exception 'GLUE REFUSED - NOTHING WAS RUN. Whole text is % bytes md5 %, expected % bytes md5 %', octet_length(v_text), md5(v_text), c_bytes, c_md5;
  end if;
  -- 3. run it. The inner text carries its own commit guard + integrity guard + planned final error.
""" + glue_tail(final_raise)
    open(os.path.join(out, "91_final.sql"), "w", encoding="utf-8", newline="").write(final)
    open(os.path.join(out, "00_create_table.sql"), "w").write(CREATE_TABLE)
    open(os.path.join(out, "90_status.sql"), "w").write(
        f"select seq, piece_bytes, piece_md5, (md5(body) = piece_md5) as intact from {TABLE} where batch_id = '{batch_id}' order by seq;\n")
    open(os.path.join(out, "99_drop.sql"), "w").write(f"drop table {TABLE};\n")
    return len(final.encode())


def lo_files(out, batch_id, pieces, man, raw, final_raise, lo_base):
    """No scratch table: piece k is large object lo_base+k. A DO block rejects a piece whose md5/length differ (an error, nothing stored)."""
    for i, p in enumerate(pieces, 1):
        tag = f"$pc{i:02d}$"; pm = man["pieces"][i - 1]
        assert "$st$" not in p, f"tag clash in piece {i}"
        open(os.path.join(out, f"piece_{i:02d}.sql"), "w", encoding="utf-8", newline="").write(
            f"do $st$ declare b bytea := convert_to({tag}{p}{tag}, 'UTF8');\nbegin\n"
            f"  if md5(b) <> '{pm['md5']}' or octet_length(b) <> {pm['bytes']} then raise exception 'PIECE {i} REJECTED: text received is % bytes md5 %, expected {pm['bytes']} bytes md5 {pm['md5']}', octet_length(b), md5(b); end if;\n"
            f"  perform lo_from_bytea({lo_base + i}, b);\nend $st$;\n")
    n = len(pieces); arr = ",\n    ".join(f"'{x['md5']}'" for x in man["pieces"])
    final = f"""set local lock_timeout = '3s';
set local statement_timeout = '50s';
do $glue$
declare
  c_base   constant int    := {lo_base};
  c_n      constant int    := {n};
  c_bytes  constant bigint := {len(raw)};
  c_md5    constant text   := '{man["md5"]}';
  c_pieces constant text[] := array[
    {arr}];
  v_text text; v_bad text := ''; v_i int; v_msg text; v_state text; v_detail text; v_hint text;
begin
  for v_i in 1..c_n loop
    if (select case when exists (select 1 from pg_largeobject_metadata where oid = c_base + v_i) then md5(lo_get(c_base + v_i)) end) is distinct from c_pieces[v_i] then
      v_bad := v_bad || v_i || ' ';
    end if;
  end loop;
  if v_bad <> '' then raise exception 'GLUE REFUSED - NOTHING WAS RUN. Pieces missing or different from the manifest: %', v_bad; end if;
  if (select count(*) from pg_largeobject_metadata where oid between c_base + 1 and c_base + 999) <> c_n then
    raise exception 'GLUE REFUSED - NOTHING WAS RUN. Extra pieces stored in the range %..%', c_base + 1, c_base + 999;
  end if;
  select string_agg(convert_from(lo_get(c_base + g), 'UTF8'), '' order by g) into v_text from generate_series(1, c_n) g;
  if md5(v_text) <> c_md5 or octet_length(v_text) <> c_bytes then
    raise exception 'GLUE REFUSED - NOTHING WAS RUN. Whole text is % bytes md5 %, expected % bytes md5 %', octet_length(v_text), md5(v_text), c_bytes, c_md5;
  end if;
""" + glue_tail(final_raise)
    open(os.path.join(out, "91_final.sql"), "w", encoding="utf-8", newline="").write(final)
    open(os.path.join(out, "90_status.sql"), "w").write(
        f"select oid::int - {lo_base} as seq, md5(lo_get(oid)) as piece_md5, octet_length(lo_get(oid)) as piece_bytes from pg_largeobject_metadata "
        f"where oid between {lo_base + 1} and {lo_base + 999} order by 1;\n")
    open(os.path.join(out, "99_drop.sql"), "w").write(f"select lo_unlink(oid) from pg_largeobject_metadata where oid between {lo_base + 1} and {lo_base + 999};\n")
    return len(final.encode())


# ------------------------------------------------------------------------------------------------ one-line layout (fallback to oneline.py)
CREATE_TABLE_1 = " ".join(x.strip() for x in CREATE_TABLE.splitlines() if not x.strip().startswith("--"))
CANARY_1 = ("canary: backslash \\ and \\n and \\x41; dollar $$ and $x$ and $1; quote ' and ''; percent %s %% %L; angle <b> &amp; ; tilde ~ ~N ~~; at @@U20ACx1@@; "
            "braces {} [] (); semicolon ; -- not a comment /* nor this */ end; trailing spaces   \n\n\n  indented\n-- a comment line\nlong "+ "0123456789abcdef" * 120 + "\nend\n")


def split_oneline(text, M, limit):
    """pieces of TEXT cut at line ends; the encoded payload of each (LF -> M) is at most LIMIT characters; one over-long line is cut inside."""
    pieces, cur, cur_n = [], [], 0
    for line in text.splitlines(keepends=True):
        n = len(line) - line.endswith("\n") + (len(M) if line.endswith("\n") else 0)
        if n > limit:
            if cur: pieces.append("".join(cur)); cur, cur_n = [], 0
            k = limit - len(M)
            for i in range(0, len(line), k): pieces.append(line[i:i + k])
            continue
        if cur_n + n > limit and cur: pieces.append("".join(cur)); cur, cur_n = [], 0
        cur.append(line); cur_n += n
    if cur: pieces.append("".join(cur))
    return pieces


def piece_stmt(batch_id, i, p, M, md5v, nbytes):
    payload = p.replace("\n", M)
    import oneline
    tag = oneline.pick_tag(payload, 1).replace("$ol", "$pq")
    assert tag not in payload and (payload + tag).find(tag) == len(payload)
    body = (f"declare v text := replace({tag}{payload}{tag}, '{M}', chr(10)); begin if md5(v) <> '{md5v}' or octet_length(v) <> {nbytes} then "
            f"raise exception 'PIECE {i} REJECTED - NOTHING STORED: the text received is % bytes md5 % (% carriage returns), expected {nbytes} bytes md5 {md5v}', "
            f"octet_length(v), md5(v), length(v) - length(replace(v, chr(13), '')); end if; "
            f"insert into {TABLE} (batch_id, seq, body, piece_md5, piece_bytes) values ('{batch_id}', {i}, v, '{md5v}', {nbytes}); end")
    assert "$pw$" not in body
    return f"do $pw$ {body} $pw$; select seq, piece_bytes, piece_md5 from {TABLE} where batch_id = '{batch_id}' and seq = {i};"


def oneline_layout(out, batch_id, text, raw, M, max_chars, final_raise):
    import oneline
    a = oneline.analyze(text)
    if a["errors"]: sys.exit("REFUSED: " + "; ".join(a["errors"]))
    oneline.check_marker(text, M)
    overhead = len(piece_stmt(batch_id, 999, "", M, "0" * 32, 99999999)) + 200
    pieces = split_oneline(text, M, max_chars - overhead)
    assert "".join(pieces) == text
    man = {"batch_id": batch_id, "store": "table", "layout": "oneline", "marker": M, "pieces": [], "bytes": len(raw), "md5": hashlib.md5(raw).hexdigest(),
           "shape": a["shape"]}
    for i, p in enumerate(pieces, 1):
        pb = p.encode(); man["pieces"].append({"seq": i, "bytes": len(pb), "md5": hashlib.md5(pb).hexdigest()})
        st = piece_stmt(batch_id, i, p, M, man["pieces"][-1]["md5"], len(pb))
        assert len(st) <= max_chars and "\n" not in st and "\r" not in st and st.isascii(), f"piece {i}: {len(st)} chars"
        open(os.path.join(out, f"piece_{i:02d}.sql"), "w", newline="").write(st)
    n = len(pieces); arr = ", ".join(f"'{x['md5']}'" for x in man["pieces"])
    inner = text[a["inner_from"]:a["inner_from"] + a["inner_len"]]
    body = oneline.one_line(f"""
 declare c_batch constant text := '{batch_id}'; c_n constant int := {n}; c_bytes constant int := {len(raw)}; c_md5 constant text := '{man["md5"]}';
   c_pieces constant text[] := array[{arr}]; v_bad text := ''; v_i int; {oneline.DECLARE_TAIL}
 begin
   for v_i in 1..c_n loop
     if not exists (select 1 from {TABLE} p where p.batch_id = c_batch and p.seq = v_i and p.piece_md5 = c_pieces[v_i] and md5(p.body) = c_pieces[v_i]) then v_bad := v_bad || v_i || ' '; end if;
   end loop;
   if v_bad <> '' then raise exception 'GLUE REFUSED - NOTHING WAS RUN. Pieces missing or different from the manifest: %', v_bad; end if;
   if (select count(*) from {TABLE} where batch_id = c_batch) <> c_n then
     raise exception 'GLUE REFUSED - NOTHING WAS RUN. Extra pieces stored for batch %: %', c_batch, (select string_agg(seq::text, ',' order by seq) from {TABLE} where batch_id = c_batch and seq > c_n);
   end if;
   select string_agg(body, '' order by seq) into v_all from {TABLE} where batch_id = c_batch;
   if md5(v_all) <> c_md5 or octet_length(v_all) <> c_bytes then
     raise exception 'GLUE REFUSED - NOTHING WAS RUN. Whole text is % bytes md5 %, expected % bytes md5 %', octet_length(v_all), md5(v_all), c_bytes, c_md5;
   end if;
   {oneline.inner_step(a, inner)}
 end""")
    if not final_raise: body = body.replace(" raise exception 'ONE-LINE: the batch returned without its planned final error. Rolled back.';", "")
    final, nst = oneline.assemble(a, "glue", body)
    assert "\n" not in final and final.isascii()
    open(os.path.join(out, "91_final.sql"), "w", newline="").write(final)
    open(os.path.join(out, "00_create_table.sql"), "w", newline="").write(CREATE_TABLE_1)
    open(os.path.join(out, "90_status.sql"), "w", newline="").write(
        f"select seq, piece_bytes, piece_md5, (md5(body) = piece_md5) as intact from {TABLE} where batch_id = '{batch_id}' order by seq;")
    open(os.path.join(out, "99_drop.sql"), "w", newline="").write(f"drop table {TABLE};")
    cb = CANARY_1.encode("ascii"); payload = CANARY_1.replace("\n", M)
    open(os.path.join(out, "08_canary.sql"), "w", newline="").write(
        f"select md5(t) = '{hashlib.md5(cb).hexdigest()}' and octet_length(t) = {len(cb)} as canary_intact, octet_length(t) as bytes_received, md5(t) as md5_received "
        f"from (select replace($cn${payload}$cn$, '{M}', chr(10)) as t) s;")
    lc, info = oneline.long_canary(max_chars - 200)
    open(os.path.join(out, "07_canary_long.sql"), "w", newline="").write(lc)
    json.dump(man, open(os.path.join(out, "manifest.json"), "w"), indent=1)
    sizes = [os.path.getsize(os.path.join(out, f"piece_{i:02d}.sql")) for i in range(1, n + 1)]
    print(f"[oneline/table] batch {len(raw)} bytes md5 {man['md5']} shape {a['shape']} marker {M} -> {n} pieces, largest piece call {max(sizes)} chars, "
          f"final call {len(final)} chars, {nst} statements")
    return man


def main():
    a = sys.argv[1:]; a_all = list(a)
    def flag(name):
        if name in a: a.remove(name); return True
        return False
    def opt(name, default=None):
        if name in a:
            k = a.index(name); v = a[k + 1]; del a[k:k + 2]; return v
        return default
    allow_txn = flag("--allow-txn-control"); final_raise = not flag("--no-final-raise")
    store = opt("--store", "table"); lo_base = int(opt("--lo-base", "880000000"))
    layout = opt("--layout", "multiline"); max_chars = int(opt("--max-chars", "95000")); marker = opt("--marker", "~N~")
    batch_id = opt("--batch-id"); max_bytes = int(opt("--max-bytes", "40000")); out = opt("--out")
    if not (batch_id and out and len(a) == 1 and store in ("table", "lo") and layout in ("multiline", "oneline")): sys.exit(__doc__)
    if layout == "oneline" and store != "table": sys.exit("--layout oneline is built for the table store only")
    if not re.fullmatch(r"[a-z0-9_-]{1,40}", batch_id): sys.exit("batch id must match [a-z0-9_-]{1,40}")
    raw = open(a[0], "rb").read()
    if b"\r" in raw or b"\x00" in raw: sys.exit("batch contains CR or NUL; refusing")
    text = raw.decode("utf-8")
    if layout == "oneline":
        os.makedirs(out, exist_ok=True)
        for old in os.listdir(out):
            if re.fullmatch(r"piece_\d+\.sql", old): os.remove(os.path.join(out, old))
        return oneline_layout(out, batch_id, text, raw, marker, max_chars, final_raise)
    bad = txn_control_findings(text)
    if bad and not allow_txn:
        sys.exit("REFUSED: the text has top-level transaction control, which cannot run inside the glue's EXECUTE: " + "; ".join(bad) +
                 "\n(guard_build.py output has none. Wrap hand-written dry runs with guard_build.py instead, or pass --allow-txn-control to override.)")
    pieces = split(text, max_bytes)
    assert "".join(pieces) == text
    os.makedirs(out, exist_ok=True)
    for old in os.listdir(out):          # a stale piece_NN.sql from an earlier, larger cut must never be sent with this batch
        if re.fullmatch(r"piece_\d+\.sql", old): os.remove(os.path.join(out, old))
    man = {"batch_id": batch_id, "store": store, "pieces": [], "bytes": len(raw), "md5": hashlib.md5(raw).hexdigest()}
    for i, p in enumerate(pieces, 1):
        assert f"$pc{i:02d}$" not in p, f"dollar-quote tag clash in piece {i}"
        pb = p.encode("utf-8"); man["pieces"].append({"seq": i, "bytes": len(pb), "md5": hashlib.md5(pb).hexdigest()})
    if store == "lo":
        man["lo_base"] = lo_base; fb = lo_files(out, batch_id, pieces, man, raw, final_raise, lo_base)
    else:
        fb = table_files(out, batch_id, pieces, man, raw, final_raise)
    cb = CANARY.encode("utf-8")
    open(os.path.join(out, "08_canary.sql"), "w", encoding="utf-8", newline="").write(
        f"select md5(b) = '{hashlib.md5(cb).hexdigest()}' and octet_length(b) = {len(cb)} as canary_intact, octet_length(b) as bytes_received, md5(b) as md5_received "
        f"from (select convert_to($cn${CANARY}$cn$, 'UTF8') as b) s;\n")
    json.dump(man, open(os.path.join(out, "manifest.json"), "w"), indent=1)
    n = len(pieces); sizes = [os.path.getsize(os.path.join(out, f"piece_{i:02d}.sql")) for i in range(1, n + 1)]
    print(f"[{store}] batch {len(raw)} bytes md5 {man['md5']} -> {n} pieces (max {max_bytes} B), largest call {max(sizes)} B, final call {fb} B")
    return man


if __name__ == "__main__":
    main()
