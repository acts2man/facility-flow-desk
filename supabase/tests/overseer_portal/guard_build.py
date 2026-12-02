#!/usr/bin/env python3
"""Integrity guard for rolled-back batches.

Builds ONE sql batch from real files:
  1. every file is embedded verbatim as a dollar-quoted text block in a temp table, with the md5 and byte length
     computed LOCALLY from the real file on disk;
  2. a check block recomputes md5 and byte length INSIDE the database from the text it received and compares them.
     Any mismatch raises before a single statement of any file has run;
  3. only then does a runner EXECUTE each block, in order, from that same stored text (so what ran is what was checked);
  4. the runner catches the final report (each file set ends in RAISE EXCEPTION) and prints the md5 table above it.

usage: guard_build.py OUT.sql NAME=path [NAME=path ...]     (segments run in the order given)
       prints one line per file: name, bytes, md5 (the same md5 the database must report).
Nothing here talks to a database.
"""
import hashlib, sys

def build(pairs):
    segs = []
    for i, (name, path) in enumerate(pairs, 1):
        raw = open(path, "rb").read()
        if b"\r" in raw or b"\x00" in raw:
            sys.exit(f"{path}: contains CR or NUL; the guard cannot prove it")
        text = raw.decode("utf-8")
        tag = f"$G{i}x$"
        assert tag not in text, f"tag clash in {path}"
        segs.append((i, name, path, text, hashlib.md5(raw).hexdigest(), len(raw), tag))
    out = []
    out.append("create temp table src (seq int primary key, name text not null, body text not null, expected_md5 text not null, expected_bytes int not null);\n")
    out.append("create temp table guardlog (v text);\n")
    # SAFETY: a batch that creates policies and triggers holds table locks on live tables until it ends. Never queue behind someone else's lock
    # for more than 3 seconds (a waiting lock request blocks everyone behind it), and never run longer than 50 seconds in total.
    out.append("set local lock_timeout = '3s';\nset local statement_timeout = '50s';\n")
    out.append("insert into src values\n")
    vals = []
    for i, name, path, text, md5, n, tag in segs:
        vals.append(f"({i}, '{name}', {tag}{text}{tag}, '{md5}', {n})")
    out.append(",\n".join(vals) + ";\n")
    out.append("""do $chk$
declare r record; bad text := ''; lg text := '';
begin
  for r in select * from src order by seq loop
    lg := lg || format(E'%s  %s  bytes: database=%s file=%s  md5: database=%s file=%s  %s\\n',
      lpad(r.seq::text, 2), rpad(r.name, 34), octet_length(r.body), r.expected_bytes, md5(r.body), r.expected_md5,
      case when md5(r.body) = r.expected_md5 and octet_length(r.body) = r.expected_bytes then 'MATCH' else 'MISMATCH' end);
    if md5(r.body) <> r.expected_md5 or octet_length(r.body) <> r.expected_bytes then bad := bad || r.name || ' '; end if;
  end loop;
  insert into guardlog values (lg);
  if bad <> '' then
    raise exception E'INTEGRITY GUARD FAILED - NOTHING WAS RUN. Text that differs from its file: %\\n%', bad, lg;
  end if;
end $chk$;
""")
    out.append("""do $run$
declare r record; msg text; st text; lg text := (select v from guardlog limit 1);
begin
  for r in select seq, name from src order by seq loop
    begin
      reset role;
      if (select md5(body) <> expected_md5 or octet_length(body) <> expected_bytes from src where seq = r.seq) then
        raise exception 'INTEGRITY GUARD: file % does not match its md5 - not executed', r.name;
      end if;
      execute (select body from src where seq = r.seq);
    exception when others then
      get stacked diagnostics msg = message_text;
      st := sqlstate;
      if msg like 'INTEGRITY GUARD:%' then raise exception '%', msg; end if;
      raise exception E'INTEGRITY GUARD: ALL FILES MATCHED (table below). Run stopped in file % with state %.\\n\\n%\\n\\nRESULT FROM THAT FILE:\\n%', r.name, st, lg, msg;
    end;
  end loop;
  raise exception E'INTEGRITY GUARD: ALL FILES MATCHED (table below). No file raised a final report.\\n%', lg;
end $run$;
""")
    return "".join(out), segs

if __name__ == "__main__":
    out_path = sys.argv[1]
    pairs = [a.split("=", 1) for a in sys.argv[2:]]
    sql, segs = build(pairs)
    open(out_path, "w", encoding="utf-8", newline="").write(sql)
    for i, name, path, text, md5, n, tag in segs:
        print(f"{i:2d}  {name:34s} bytes={n:7d} md5={md5}  {path}")
    print(f"batch bytes={len(sql.encode('utf-8'))} md5={hashlib.md5(sql.encode('utf-8')).hexdigest()}")
