\set QUIET on
create function pg_temp.ok(cond boolean, label text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'FAIL: %', label; end if; raise notice 'PASS: %', label; end $$;

-- grants: PUBLIC and anon cannot execute; authenticated can
select pg_temp.ok(not has_function_privilege('anon','public.form_1099_filing_rows(int)','execute'), 'anon cannot run filing rows');
select pg_temp.ok(not has_function_privilege('anon','public.form_1099_iris_export(text,int,text)','execute'), 'anon cannot run export');
select pg_temp.ok(has_function_privilege('authenticated','public.form_1099_iris_export(text,int,text)','execute'), 'authenticated can run export');
select pg_temp.ok((select prosecdef and proconfig @> array['search_path=public, pg_temp'] from pg_proc where proname='form_1099_iris_export'), 'export is definer, search_path public, pg_temp');
select pg_temp.ok((select prosecdef and proconfig @> array['search_path=public, pg_temp'] from pg_proc where proname='form_1099_filing_rows'), 'filing rows is definer, search_path public, pg_temp');

-- filing rows: per-company split, per-company threshold, 'none' left out
select pg_temp.ok((select count(*) from form_1099_filing_rows(2026)) = 8, 'eight (company, recipient, form) rows; none-form excluded');
select pg_temp.ok((select meets_threshold from form_1099_filing_rows(2026) where llc_id='LLC-B'), 'LLC-B 2000.00 meets the 2026 floor');
select pg_temp.ok((select not meets_threshold from form_1099_filing_rows(2026) where form_type='misc_rent'), '1999.99 rent is below the floor');
select pg_temp.ok((select tin_unreadable and not has_tin from form_1099_filing_rows(2026) where recipient_name='Legacy Tin'), 'retired-format TIN flagged unreadable');
select pg_temp.ok((select not has_tin from form_1099_filing_rows(2026) where recipient_name='No Tin'), 'missing TIN flagged');
select pg_temp.ok(not exists (
  select 1 from information_schema.routines r join information_schema.parameters p on p.specific_name=r.specific_name
   where r.routine_name='form_1099_filing_rows' and p.parameter_name in ('tax_id_encrypted','tin')), 'filing rows never returns a full TIN column');

-- filing rows refuses a non-finance login
update proof_ctx set finance=false;
do $$ begin perform * from form_1099_filing_rows(2026); raise exception 'FAIL: non-finance read filing rows';
exception when insufficient_privilege then raise notice 'PASS: non-finance gets 42501'; end $$;
select pg_temp.ok((form_1099_iris_export('123456',2026,'LLC-A')->>'error') = 'not_authorized', 'export: non-finance refused');
update proof_ctx set finance=true, ssn=false;
select pg_temp.ok((form_1099_iris_export('123456',2026,'LLC-A')->>'error') = 'not_authorized', 'export: finance without SSN gate refused');
update proof_ctx set ssn=true, payout=false;
-- an accounting_manager / RSC seat: finance access AND the SSN gate, but not a payroll seat
select pg_temp.ok((form_1099_iris_export('123456',2026,'LLC-A')->>'error') = 'not_authorized', 'export: finance + SSN without payout seat refused');
select pg_temp.ok((select count(*) from pin_calls) = 0, 'refused callers never reach the PIN check');
update proof_ctx set payout=true;

-- unknown company (no llc row, e.g. UNASSIGNED) and 2027+ refused before the PIN
select pg_temp.ok((form_1099_iris_export('123456',2026,'UNASSIGNED')->>'error') = 'company_unknown', 'export: UNASSIGNED company refused');
select pg_temp.ok((form_1099_iris_export('123456',2026,'LLC-NOPE')->>'error') = 'company_unknown', 'export: company with no llc row refused');
select pg_temp.ok((form_1099_iris_export('123456',2027,'LLC-A')->>'error') = 'threshold_not_set', 'export: 2027 refused (no floor set)');
select pg_temp.ok((select count(*) from pin_calls) = 0, 'unknown company / 2027 never reach the PIN check');
select pg_temp.ok((select count(*) from ssn_access_log) = 0, 'unknown company / 2027 write no log row');
select pg_temp.ok((select bool_and(threshold is null and meets_threshold is null) from form_1099_filing_rows(2027)), 'filing rows 2027: no floor, nobody meets it');

-- wrong PIN: no numbers, a pin_failed log row
select pg_temp.ok((form_1099_iris_export('000000',2026,'LLC-A')->>'error') = 'INVALID_PIN', 'wrong PIN refused');
select pg_temp.ok((select count(*) from ssn_access_log where action='pin_failed') = 1, 'wrong PIN logged');
select pg_temp.ok((form_1099_iris_export('000000',2026,'LLC-A') ? 'attempt_failed') is false, 'internal attempt_failed flag not returned');

-- right PIN, LLC-A
do $$ declare j jsonb := form_1099_iris_export('123456',2026,'LLC-A'); begin
  perform pg_temp.ok(jsonb_array_length(j->'rows') = 1, 'LLC-A: one ready recipient returned');
  perform pg_temp.ok(j->'rows'->0->>'tin' = '123456789', 'LLC-A: decrypted TIN returned');
  perform pg_temp.ok(jsonb_array_length(j->'skipped') = 2, 'LLC-A: two skipped (no TIN, retired TIN); below-floor rent not listed');
  perform pg_temp.ok(not (j::text ~ '987654321'), 'LLC-A: below-floor recipient TIN never returned');
end $$;
select pg_temp.ok((select count(*) from ssn_access_log where action='iris_1099_export' and success) = 1, 'one log row per TIN returned');
select pg_temp.ok((select count(*) from pin_calls where purpose='iris_1099_export') = 3, 'every export call checks the PIN');

-- one company only
do $$ declare j jsonb := form_1099_iris_export('123456',2026,'LLC-B'); begin
  perform pg_temp.ok(jsonb_array_length(j->'rows') = 1 and j->>'llc_id' = 'LLC-B', 'LLC-B returns only its own recipient');
end $$;
select pg_temp.ok((form_1099_iris_export('123456',2026,'')->>'error') = 'company_and_year_required', 'blank company refused');

-- format checks: malformed ZIP / state and a missing TIN type are skipped, no number returned
do $$ declare j jsonb := form_1099_iris_export('123456',2026,'LLC-C'); begin
  perform pg_temp.ok(jsonb_array_length(j->'rows') = 0, 'LLC-C: no TIN returned');
  perform pg_temp.ok(j->'skipped' @> '[{"reason":"address_invalid"}]'::jsonb, 'LLC-C: malformed ZIP / state skipped');
  perform pg_temp.ok(j->'skipped' @> '[{"reason":"tin_type_missing"}]'::jsonb, 'LLC-C: missing TIN type skipped');
  perform pg_temp.ok(not (j::text ~ '555555555|666666666'), 'LLC-C: skipped TINs never returned');
end $$;
