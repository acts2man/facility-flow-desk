#!/usr/bin/env python3
"""ONE-LINE MODE: turn a guarded batch into ONE LINE of ASCII that survives a paste into an editor which rewrites line endings (the Supabase
dashboard turns every LF into CR+LF; REPORTED, with the md5s the dashboard returned).  NOTHING HERE TALKS TO A DATABASE; it only writes text.

usage:  oneline.py BATCH.sql OUT.sql [--marker M]   batch -> one line  (prints length, marker, shape, statements)
        oneline.py --long-canary CHARS OUT.sql  a read-only select over a ~CHARS-character one-line payload (tests paste length, never writes)

What the line does (shape "plain": the batch ends in its own planned RAISE;  shape "rollback": guard_build.py --rollback, i.e. it starts with
"begin isolation level repeatable read;" and ends with "rollback;" + "execute NAME;"):
   [begin isolation level repeatable read;]            rollback shape only: must stay a TOP-LEVEL statement (PostgreSQL cannot run it inside a DO)
   set local lock_timeout = '3s'; set local statement_timeout = 'T';   copied from the batch: a SET LOCAL inside the text does not re-arm the
                                                                      timer of the already-running DO (measured, J2), so it is hoisted in front of it
   do $ol$ ... $ol$;      decodes the marker back to LF, refuses ("NOTHING WAS RUN") unless md5 and byte length of the WHOLE batch equal the
                          values written in the statement, then EXECUTEs the batch (inner part, between the begin and the rollback) inside
                          BEGIN .. EXCEPTION, passing on only message/SQLSTATE/detail/hint (same trap as the piece mode's glue)
   [rollback; execute NAME;]                           rollback shape only: the report is read AFTER the rollback, as in the direct path
The line has 2 statements (plain) or 5 (rollback), NOT one: the extra statements are fixed short text that PostgreSQL cannot run inside the DO.
"""
import hashlib, re, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

PREFIX = "begin isolation level repeatable read;\n"
SUFFIX_RE = re.compile(r"rollback;\nexecute ([a-z_][a-z0-9_]*);\n\Z")
SET_RE = re.compile(r"^set local (statement_timeout|lock_timeout) = '([0-9]+(?:ms|s|min))';$", re.M)
DEFAULT_MARKER = "~N~"      # the marker the dashboard paste test used (REPORTED: it survived the paste)
SEG_RE = re.compile(r"\((\d+), '([^']*)', \$G(\d+)x\$(.*?)\$G\3x\$, '([0-9a-f]{32})', (\d+)\)", re.S)
MAX_NAMES = "abcdefghijklmnop"


def md5(b): return hashlib.md5(b).hexdigest()


def analyze(text):
    """-> dict(errors=[...], shape, inner_from, inner_len, report, timeouts{name:value}).  errors empty = the batch can be sent one-line."""
    import chunk_batch
    err = []
    if not text.isascii(): err.append("the batch has non-ASCII characters (build it with guard_build.py --ascii)")
    if "\r" in text or "\0" in text: err.append("the batch contains CR or NUL")
    if "\t" in text: err.append("the batch contains TAB characters (an editor may turn them into spaces)")
    if any(ord(c) < 32 and c not in "\n\t\r\0" for c in text): err.append("the batch contains control characters")
    has_pre = text.startswith(PREFIX); m = SUFFIX_RE.search(text)
    if has_pre != bool(m): err.append("a batch must have BOTH 'begin isolation level repeatable read;' first and 'rollback; execute NAME;' last, or NEITHER")
    if has_pre and m:
        shape, a, b, report = "rollback", len(PREFIX), m.start(), m.group(1)
    else:
        shape, a, b, report = "plain", 0, len(text), None
    inner = text[a:b]
    bad = chunk_batch.txn_control_findings(inner)
    if bad: err.append("top-level transaction control inside the batch cannot run inside a DO: " + "; ".join(bad))
    scan = SEG_RE.sub('', inner)      # the embedded files are data, not statements of the batch: only the guard's own lines count
    found = SET_RE.findall(scan)
    top = [s for s in chunk_batch.top_level_statements(inner) if re.match(r"set\s+local\s+(statement_timeout|lock_timeout)\b", s, re.I)]
    to = {}
    if len(found) != len(top): err.append("a statement_timeout/lock_timeout SET LOCAL is not in the plain form the tool can read")
    for k, v in found:
        if to.setdefault(k, v) != v: err.append(f"{k} is set to more than one value; one value for the whole run could change its meaning")
    return dict(errors=err, shape=shape, inner_from=a, inner_len=b - a, report=report, timeouts=to)


def segments(text):
    """[(seq, name, body)] of a guard_build.py batch: the files embedded in 'insert into src values ...'."""
    return [(int(m.group(1)), m.group(2), m.group(4)) for m in SEG_RE.finditer(text)]


def check_marker(text, M):
    """refuse unless M occurs in NO segment and in no other part of the batch, and decoding the encoded text gives the text back exactly."""
    if not M or "$" in M or "'" in M or "\\" in M or not M.isascii() or "\n" in M: raise SystemExit(f"REFUSED: marker {M!r} is not usable")
    for seq, name, body in segments(text):
        if M in body: raise SystemExit(f"REFUSED: the marker {M!r} occurs in segment {seq} ({name}); choose another with --marker")
    if M in text: raise SystemExit(f"REFUSED: the marker {M!r} occurs in the batch text; choose another with --marker")
    enc = text.replace("\n", M)
    if enc.replace(M, "\n") != text or enc.count(M) != text.count("\n"):
        raise SystemExit(f"REFUSED: the marker {M!r} is ambiguous next to this text (decoding does not give the batch back); choose another with --marker")
    return M


def pick_tag(payload, start):
    """first dollar-quote tag whose closing '$tag$' first appears exactly where we put it (not earlier, e.g. across the junction)."""
    for k in MAX_NAMES[start:]:
        tag = f"$ol{k}$"
        if tag not in payload and (payload + tag).find(tag) == len(payload): return tag
    raise SystemExit("no dollar-quote tag free")


def one_line(s): return " ".join(x.strip() for x in s.strip().splitlines())


TRAP = one_line("""
   begin
     execute v_text;
   exception
     when query_canceled then raise exception 'ONE-LINE: the run was cancelled (statement timeout or cancel request). Rolled back.' using errcode = '57014';
     when others then
       get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate, v_detail = pg_exception_detail, v_hint = pg_exception_hint;
       raise exception using message = v_msg, errcode = v_state, detail = coalesce(v_detail, ''), hint = coalesce(v_hint, '');
   end;""")
DECLARE_TAIL = "v_all text; v_text text; v_msg text; v_state text; v_detail text; v_hint text;"


def iso_check(rb):
    return (f"if current_setting('transaction_isolation') <> 'repeatable read' then raise exception 'ONE-LINE REFUSED - NOTHING WAS RUN. The first statement of the line "
            f"(begin isolation level repeatable read;) did not run: the isolation level is %.', current_setting('transaction_isolation'); end if; ") if rb else ""


def inner_step(a, inner):
    """the part shared by the one-line statement and the piece mode's glue: cut the part to run out of the whole text, re-check it, run it."""
    rb = a["shape"] == "rollback"
    return (f"{iso_check(rb)}v_text := substr(v_all, {a['inner_from'] + 1}, {a['inner_len']}); "
            f"if md5(v_text) <> '{md5(inner.encode())}' then raise exception 'ONE-LINE REFUSED - NOTHING WAS RUN. The part to run does not match its md5.'; end if; "
            + TRAP + (" raise exception 'ONE-LINE: the batch returned without its planned final error. Rolled back.';" if not rb else ""))


def assemble(a, tag, do_body):
    """-> (statement, number of statements): [begin;] [set local ...;] do $tag$ body $tag$; [rollback; execute NAME;]"""
    rb = a["shape"] == "rollback"; pre = []
    if rb: pre.append("begin isolation level repeatable read;")
    for k in ("lock_timeout", "statement_timeout"):
        if k in a["timeouts"]: pre.append(f"set local {k} = '{a['timeouts'][k]}';")
    assert f"${tag}$" not in do_body, "outer tag clash"
    stmt = " ".join(pre + [f"do ${tag}$ {do_body} ${tag}$;"] + ([f"rollback; execute {a['report']};"] if rb else []))
    return stmt, len(pre) + 1 + (2 if rb else 0)


def build(text, marker=DEFAULT_MARKER):
    """-> (statement, info).  Raises SystemExit if the batch cannot be sent as one line."""
    a = analyze(text)
    if a["errors"]: raise SystemExit("REFUSED: " + "; ".join(a["errors"]))
    raw = text.encode("ascii"); M = check_marker(text, marker); payload = text.replace("\n", M)
    ptag = pick_tag(payload, 1)
    inner = text[a["inner_from"]:a["inner_from"] + a["inner_len"]]
    body = one_line(f"""
 declare c_md5 constant text := '{md5(raw)}'; c_bytes constant int := {len(raw)}; {DECLARE_TAIL}
 begin
   v_all := replace({ptag}{payload}{ptag}, '{M}', chr(10));
   if md5(v_all) <> c_md5 or octet_length(v_all) <> c_bytes then
     raise exception 'ONE-LINE REFUSED - NOTHING WAS RUN. The text received is % bytes md5 % (% line breaks, % carriage returns), expected % bytes md5 %.',
       octet_length(v_all), md5(v_all), length(v_all) - length(replace(v_all, chr(10), '')), length(v_all) - length(replace(v_all, chr(13), '')), c_bytes, c_md5;
   end if;
   {inner_step(a, inner)}
 end""")
    stmt, nstmt = assemble(a, "ol", body)
    info = dict(shape=a["shape"], marker=M, bytes=len(raw), md5=md5(raw), sha256=hashlib.sha256(raw).hexdigest(), lines=text.count("\n"),
                chars=len(stmt), statements=nstmt, timeouts=a["timeouts"], report=a["report"], payload_tag=ptag)
    return stmt, info


def long_canary(chars):
    """read-only select; the payload is ~CHARS characters of one line (no write, no table). Tells whether the paste arrived whole."""
    M = "`"; lines = []; i = 0; total = 0
    while total < chars - 700:
        ln = ("%06d " % i) + "canary-line " + "0123456789abcdef" * 4; lines.append(ln); total += len(ln) + 1; i += 1
    text = "\n".join(lines) + "\n"; raw = text.encode("ascii"); payload = text.replace("\n", M)
    stmt = one_line(f"""select octet_length(t) = {len(raw)} and md5(t) = '{md5(raw)}' as long_canary_intact, octet_length(t) as bytes_received,
      length(t) - length(replace(t, chr(10), '')) as line_breaks_decoded, length(t) - length(replace(t, chr(13), '')) as carriage_returns,
      {len(raw)} as bytes_expected, {text.count(chr(10))} as line_breaks_expected from (select replace($olc${payload}$olc$, '{M}', chr(10)) as t) s;""")
    return stmt, dict(bytes=len(raw), chars=len(stmt))


def extract_payload(stmt):
    """test helper: -> the decoded batch text from a statement made by build()."""
    m = re.search(r"replace\((\$ol[a-z]\$)(.*?)\1, '([^']+)', chr\(10\)\)", stmt)
    return m.group(2).replace(m.group(3), "\n")


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) == 3 and a[0] == "--long-canary":
        s, info = long_canary(int(a[1])); open(a[2], "w", newline="").write(s + "\n"); print(info); sys.exit(0)
    mk = DEFAULT_MARKER
    if "--marker" in a: k = a.index("--marker"); mk = a[k + 1]; del a[k:k + 2]
    if len(a) != 2: sys.exit(__doc__)
    s, info = build(open(a[0], "rb").read().decode("utf-8"), mk)
    assert "\n" not in s and "\r" not in s and s.isascii()
    open(a[1], "w", newline="").write(s)      # no trailing newline: the file is exactly one line
    print(info)
