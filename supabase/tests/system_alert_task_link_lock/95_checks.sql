-- part 4: expectations. BEFORE = live today. TRUSTED = the real guard installed, probes issued from inside a function (extra call frame = server code).
-- LOGIC = the guard with ONLY the one-frame test switched off, so the seat rules can be driven from functions.
create function pg_temp.cell(p_stage text, p_vec text, p_seat text) returns text language sql as $$
  select v from pg_temp.pr_t where stage = p_stage and vec like p_vec || '%' and seat = p_seat limit 1 $$;
create function pg_temp.expect(p_stage text, p_vec text, p_seat text, p_like text) returns void language plpgsql as $$
declare g text := pg_temp.cell(p_stage, p_vec, p_seat);
begin perform pg_temp.ck(p_stage || ' ' || p_vec || ' ' || p_seat || ' ~ ' || p_like, g like p_like, 'got ' || coalesce(g, 'NULL')); end $$;
do $chk$
declare s text; v text;
begin
  foreach s in array array['OV','CG','TL','HD','EX','ACCT','ADDR'] loop
    foreach v in array array['A ','B ','C1','C2','C3','D ','H ','E ','F ','G '] loop
      perform pg_temp.expect('1_before', v, s, 'ok');
      perform pg_temp.expect('2_after_trusted', v, s, 'ok');
    end loop;
    perform pg_temp.expect('1_before', 'X ', s, 'alert ACCEPTED; task is cancelled');
    perform pg_temp.expect('2_after_trusted', 'X ', s, 'alert ACCEPTED; task is cancelled');
    foreach v in array array['A ','B ','H '] loop perform pg_temp.expect('3_after_logic', v, s, 'ERR:42501'); end loop;
    perform pg_temp.expect('3_after_logic', 'D ', s, case when s = 'ADDR' then 'ok' else 'ERR:42501' end);  -- ADDR is already the addressee: no change, so allowed
    perform pg_temp.expect('3_after_logic', 'X ', s, 'alert REFUSED 42501');
    foreach v in array array['E ','F ','G '] loop perform pg_temp.expect('3_after_logic', v, s, 'ok'); end loop;
    perform pg_temp.expect('3_after_logic', 'C1', s, case when s in ('ADDR','EX','HD') then 'ok' else 'ERR:42501' end);
    perform pg_temp.expect('3_after_logic', 'C2', s, case when s in ('ACCT','EX','HD') then 'ok' else 'ERR:42501' end);
    perform pg_temp.expect('3_after_logic', 'C3', s, case when s in ('EX','HD') then 'ok' else 'ERR:42501' end);
  end loop;
  perform pg_temp.expect('1_before', 'A ', 'ANON', 'ERR:42501'); perform pg_temp.expect('3_after_logic', 'A ', 'ANON', 'ERR:42501');
  perform pg_temp.expect('1_before', 'E ', 'ANON', 'ERR:42501'); perform pg_temp.expect('3_after_logic', 'E ', 'ANON', 'ERR:42501');
  -- end to end with the server sweep
  foreach s in array array['ADDR','ACCT','EX'] loop
    perform pg_temp.expect('1_before', 'L  legit', s, 'resolve ACCEPTED; task is cancelled'); perform pg_temp.expect('3_after_logic', 'L  legit', s, 'resolve ACCEPTED; task is cancelled');
  end loop;
  foreach s in array array['OV','CG'] loop
    perform pg_temp.expect('1_before', 'L  stranger', s, 'resolve ACCEPTED; task is cancelled');
    perform pg_temp.expect('3_after_logic', 'L  stranger', s, 'resolve REFUSED 42501');
  end loop;
end $chk$;
