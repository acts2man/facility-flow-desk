-- Old form vs chr(160) form of the two NBSP-aware helpers, side by side. THROWAWAY CLUSTER ONLY (it creates schemas ov and eq_t).
--
-- WHY: the live batch carries the migration text through a connector that turns the six characters backslash, u, 0, 0, a, 0 into one real U+00A0
-- character, so the segment arrived 12 bytes short (3 occurrences x 4 bytes) and the in-database md5 guard refused it. The migration now
-- builds the character with chr(160) instead. This file proves the two forms behave the same.
--
-- ov.*  = a FROZEN copy of the old form (the regex carries the six-character escape: backslash, u, 0, 0, a, 0, which the regex engine reads as U+00A0).
-- The schema named by the psql variable new_schema is the form under test:
--     psql -v ON_ERROR_STOP=1 -v new_schema=public -f 08_nbsp_regex_equivalence.sql     (the migration's own functions, after it was applied)
--     psql -v ON_ERROR_STOP=1 -v new_schema=nv     -f 08_nbsp_regex_equivalence.sql     (scratch: a nv schema made by hand before the migration was edited)
-- It prints both outputs for every named string, then compares 60000 pseudo-random strings, and ends in an error if anything differs.
-- This file contains only ASCII; every special character is built with chr() or an E'' escape.

create schema if not exists ov;

create or replace function ov.walkthrough_visit__blank(p_text text) returns boolean
language sql immutable set search_path = public as $$
  select coalesce(regexp_replace(p_text, '[\s\u00a0]', '', 'g'), '') = ''
$$;

create or replace function ov.walkthrough_visit__trim(p_text text) returns text
language sql immutable set search_path = public as $$
  select regexp_replace(coalesce(p_text, ''), '^[\s\u00a0]+|[\s\u00a0]+$', '', 'g')
$$;

create schema if not exists eq_t;
drop table if exists eq_t.named;
create table eq_t.named (n serial primary key, label text not null, s text);

insert into eq_t.named (label, s) values
  ('empty string', ''),
  ('NULL', null),
  ('one space', ' '),
  ('only spaces (5)', '     '),
  ('only a tab', E'\t'),
  ('only a newline', E'\n'),
  ('only CR LF', E'\r\n'),
  ('form feed and vertical tab', chr(12) || chr(11)),
  ('only NBSP', chr(160)),
  ('only NBSP x3', chr(160) || chr(160) || chr(160)),
  ('only NBSP x500', repeat(chr(160), 500)),
  ('space, tab, newline, NBSP, space', E' \t\n' || chr(160) || ' '),
  ('NBSP at start + text', chr(160) || 'abc'),
  ('text + NBSP at end', 'abc' || chr(160)),
  ('NBSP in the middle', 'a' || chr(160) || 'b'),
  ('NBSP at both ends + text', chr(160) || 'abc' || chr(160)),
  ('NBSP x3 both ends + text + inner NBSP', repeat(chr(160), 3) || 'a' || chr(160) || 'b' || repeat(chr(160), 3)),
  ('normal text', 'abc'),
  ('text with an inner space', 'a b'),
  ('leading and trailing spaces', '  abc  '),
  ('tabs at both ends', E'\tabc\t'),
  ('newlines at both ends', E'\nabc\n'),
  ('inner newline', E'a\nb'),
  ('newline, text, newline, spaces', E'\n a \n'),
  ('mixed whitespace both ends', E' \t\n' || chr(160) || 'x' || chr(160) || E'\n\t '),
  ('U+2003 em space (not trimmed by either form)', chr(8195) || 'x' || chr(8195)),
  ('U+3000 ideographic space', chr(12288) || 'x'),
  ('U+200B zero width space', chr(8203) || 'x'),
  ('U+FEFF byte order mark', chr(65279) || 'x'),
  ('U+0085 next line', chr(133) || 'x'),
  ('U+2028 line separator', chr(8232) || 'x'),
  ('U+00A1 inverted exclamation (neighbour of NBSP)', chr(161)),
  ('U+009F (neighbour of NBSP)', chr(159)),
  ('U+00E9 e with acute', 'caf' || chr(233)),
  ('the letters u00a0 as plain text', 'u00a0'),
  ('the six characters backslash u 0 0 a 0', chr(92) || 'u00a0'),
  ('backslash s as plain text', chr(92) || 's'),
  ('long: 10000 NBSP + x + 10000 spaces', repeat(chr(160), 10000) || 'x' || repeat(' ', 10000)),
  ('long: only 10000 mixed NBSP and spaces', repeat(chr(160) || ' ', 5000));

-- psql does not substitute variables inside a $$ body, so the schema name goes through a session setting
select set_config('eq.sch', :'new_schema', false);

-- both outputs, side by side, through dynamic SQL so the schema under test is a parameter
do $$
declare r record; sch text := current_setting('eq.sch'); ob boolean; nb boolean; ot text; nt text; diffs int := 0; shown int := 0;
begin
  create temp table if not exists eq_out (n int, label text, ov_blank text, new_blank text, ov_trim text, new_trim text, same boolean) on commit drop;
  truncate eq_out;
  for r in select * from eq_t.named order by n loop
    ob := ov.walkthrough_visit__blank(r.s);
    ot := ov.walkthrough_visit__trim(r.s);
    execute format('select %I.walkthrough_visit__blank($1)', sch) into nb using r.s;
    execute format('select %I.walkthrough_visit__trim($1)', sch) into nt using r.s;
    insert into eq_out values (r.n, r.label, ob::text, nb::text,
      case when ot is null then 'NULL' else length(ot) || ' chars, hex ' || left(encode(convert_to(ot, 'UTF8'), 'hex'), 40) end,
      case when nt is null then 'NULL' else length(nt) || ' chars, hex ' || left(encode(convert_to(nt, 'UTF8'), 'hex'), 40) end,
      ob is not distinct from nb and ot is not distinct from nt);
    if not (ob is not distinct from nb and ot is not distinct from nt) then diffs := diffs + 1; end if;
  end loop;
  raise notice 'NAMED STRINGS: % compared, % differ', (select count(*) from eq_out), diffs;
  for r in select * from eq_out order by n loop
    raise notice E'%  | blank old=% new=% | trim old=[%] new=[%] | %', lpad(r.n::text, 2), rpad(coalesce(r.ov_blank, 'NULL'), 5), rpad(coalesce(r.new_blank, 'NULL'), 5), r.ov_trim, r.new_trim,
      case when r.same then 'EQUAL' else 'DIFFERENT  <<<<<<' end || '  ' || r.label;
  end loop;
  if diffs > 0 then raise exception 'EQUIVALENCE FAILED: % named strings differ', diffs; end if;
end $$;

-- 60000 pseudo-random strings of 0..14 fragments, same seed every run
do $$
declare
  sch text := current_setting('eq.sch');
  frag text[] := array[' ', ' ', E'\t', E'\n', E'\r', chr(12), chr(11), chr(160), chr(160), chr(160), chr(133), chr(5760), chr(8194), chr(8195), chr(8202),
    chr(8203), chr(8232), chr(8233), chr(8239), chr(8287), chr(12288), chr(65279), chr(159), chr(161), chr(233),
    'a', 'Z', '0', 'x', '-', '_', 'u00a0', chr(92) || 'u00a0', chr(92) || 's', '[', ']', '^', '$', '+'];
  i int; k int; j int; s text; ob boolean; nb boolean; ot text; nt text; diffs int := 0; first_bad text := null; nonblank int := 0; blank int := 0;
begin
  perform setseed(0.4242);
  for i in 1..60000 loop
    s := '';
    k := floor(random() * 15)::int;
    for j in 1..k loop s := s || frag[1 + floor(random() * array_length(frag, 1))::int]; end loop;
    ob := ov.walkthrough_visit__blank(s);
    ot := ov.walkthrough_visit__trim(s);
    execute format('select %I.walkthrough_visit__blank($1)', sch) into nb using s;
    execute format('select %I.walkthrough_visit__trim($1)', sch) into nt using s;
    if ob then blank := blank + 1; else nonblank := nonblank + 1; end if;
    if ob is distinct from nb or ot is distinct from nt then
      diffs := diffs + 1;
      if first_bad is null then first_bad := encode(convert_to(s, 'UTF8'), 'hex'); end if;
    end if;
  end loop;
  raise notice 'RANDOM STRINGS: 60000 compared, % differ (% were blank, % not blank); first differing string (hex) = %', diffs, blank, nonblank, coalesce(first_bad, '-');
  if diffs > 0 then raise exception 'EQUIVALENCE FAILED: % random strings differ', diffs; end if;
end $$;

do $$ begin raise notice 'EQUIVALENCE: old and new forms gave equal output on every string tested'; end $$;
