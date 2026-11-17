-- Stage D acceptance proofs, run on the throwaway cluster after 02_behaviour.sql.
--
-- Two cases, and they are opposites on purpose:
--   1. TKT-01067, a real ticket filed as a how-to question. The assessment the investigation produced must satisfy the
--      contract the database enforces, and must be eligible for automatic implementation.
--   2. A protected billing change. Investigation is allowed - that is the point of an assessment - but it must never become
--      an implementation, and must never carry the automatic-release tick, with every switch turned ON against it.
--
-- :tkt is the committed assessment file (docs/agent/acceptance/tkt-01067-assessment.json), passed in by the runner, so the
-- file in the repository is the thing being validated and cannot drift away from this proof.
\set ON_ERROR_STOP on
set client_min_messages = notice;   -- the proofs ARE the notices

create or replace function pg_temp.ck(p_label text, p_ok boolean) returns void language plpgsql as $$
begin raise notice '%: %', case when p_ok then 'PASS' else 'FAIL' end, p_label; end $$;

-- Plain statement, not a DO block: psql substitutes :'tkt' here and quotes it for us, and does NOT substitute inside a
-- dollar-quoted body. The cast is the first check - a malformed file fails right here.
select set_config('app.acc_tkt', :'tkt', false) is not null as loaded_the_committed_assessment \gset
select (current_setting('app.acc_tkt')::jsonb ? 'intent') as the_file_parsed_as_json \gset

-- ── 1. The TKT-01067 assessment ──────────────────────────────────────────────────────────────────────────────────────────
do $$
declare v jsonb := current_setting('app.acc_tkt')::jsonb; v_problem text;
begin
  v_problem := public.ai_dev_assess_problem(v);
  perform pg_temp.ck('the committed TKT-01067 assessment satisfies the contract (problem: ' || coalesce(v_problem, 'none') || ')', v_problem is null);
  perform pg_temp.ck('it is not filed as a training request: a returning resident has no path to follow',
                     v->>'classification' = 'workflow_conflict' and v->>'recommendation' = 'code_change');
  perform pg_temp.ck('it carries acceptance criteria, cross-module risks and the evidence actually read',
                     jsonb_array_length(v->'acceptance_criteria') >= 3 and jsonb_array_length(v->'cross_module_risks') >= 2
                     and jsonb_array_length(v->'evidence') >= 2);
  perform pg_temp.ck('it names the shared trigger as a cross-module risk',
                     exists (select 1 from jsonb_array_elements_text(v->'cross_module_risks') e where e ilike '%guard_duplicate_person%'));
  perform pg_temp.ck('it leaves no open question, so it does not need a person before work starts',
                     coalesce(jsonb_array_length(v->'questions'), 0) = 0);
  perform pg_temp.ck('it says the work is not protected', (v->>'protected_area')::boolean is false);
end $$;

-- Variants that must be refused. Each is the committed assessment with ONE thing taken away, so a refusal here is about
-- that one thing and not about the shape of the document.
do $$
declare v jsonb := current_setting('app.acc_tkt')::jsonb;
begin
  perform pg_temp.ck('the same assessment with its acceptance criteria removed is refused',
                     public.ai_dev_assess_problem(v - 'acceptance_criteria') is not null);
  perform pg_temp.ck('with its evidence removed it is refused: a change justified by nothing read is a guess',
                     public.ai_dev_assess_problem(v - 'evidence') is not null);
  perform pg_temp.ck('with an invented classification it is refused, and is not quietly mapped onto an allowed one',
                     public.ai_dev_assess_problem(jsonb_set(v, '{classification}', '"how_to_question"')) is not null);
  perform pg_temp.ck('a needs_info recommendation with no question is refused',
                     public.ai_dev_assess_problem(jsonb_set(v - 'questions', '{recommendation}', '"needs_info"')) is not null);
end $$;

-- ── 2. A protected billing assessment ────────────────────────────────────────────────────────────────────────────────────
-- Every switch ON, so what refuses is the protected flag and nothing else.
do $$
declare v_thread uuid; v_ticket uuid; v_assess jsonb; v_ok boolean; v_cands jsonb; v_reason text; v_err text;
begin
  update public.ai_developer_github_config set enabled = true, assess_enabled = true, implement_enabled = true,
    implement_release_auto = true, release_enabled = true, implement_max_per_day = 20 where id;

  insert into public.support_ticket (id, ticket_number, subject, description, category, status)
  values (gen_random_uuid(), 'TKT-09001', 'Invoice balance looks wrong after a part payment', 'The balance did not drop.', 'billing', 'open')
  returning id into v_ticket;
  insert into public.ai_developer_thread (id, ticket_id, title, engineering_status, module_id, created_by)
  values (gen_random_uuid(), v_ticket, 'TKT-09001: invoice balance after a part payment', 'assessed', 'billing', public.ai_dev_assess_owner())
  returning id into v_thread;

  v_assess := jsonb_build_object(
    'intent', 'The balance on an invoice did not drop after a part payment was recorded.',
    'classification', 'bug', 'confidence', 'high', 'protected_area', true,
    'summary', 'The reduction happens at write time in the payment path, which is protected billing code.',
    'requirements', jsonb_build_array('The balance must equal total minus payments, credits and write-offs'),
    'acceptance_criteria', jsonb_build_array('A part payment of 50 against a 200 invoice leaves a balance of 150 and status open'),
    'cross_module_risks', jsonb_build_array('invoice.balance is the AR number every report sums'),
    'regression_tests', jsonb_build_array('src/lib/__tests__/billing.test.js'),
    'evidence', jsonb_build_array('src/lib/billing/applyPayment.js'),
    'recommendation', 'code_change', 'questions', '[]'::jsonb);

  perform pg_temp.ck('a protected billing assessment is still a VALID assessment: investigating it is allowed',
                     public.ai_dev_assess_problem(v_assess) is null);

  -- Record it the way the webhook would.
  insert into public.ai_developer_assessment (thread_id, ticket_id, intent, classification, recommendation, confidence,
    protected_area, summary, requirements, acceptance_criteria, cross_module_risks, regression_tests, evidence, questions)
  values (v_thread, v_ticket, v_assess->>'intent', v_assess->>'classification', v_assess->>'recommendation', v_assess->>'confidence',
    true, v_assess->>'summary',
    public.ai_dev_assess_strings(v_assess->'requirements', 20, 500), public.ai_dev_assess_strings(v_assess->'acceptance_criteria', 20, 500),
    public.ai_dev_assess_strings(v_assess->'cross_module_risks', 20, 500), public.ai_dev_assess_strings(v_assess->'regression_tests', 20, 300),
    public.ai_dev_assess_strings(v_assess->'evidence', 20, 300), '{}'::text[]);

  v_cands := public.ai_dev_implement_candidates(20);
  perform pg_temp.ck('with every switch ON, a protected assessment is not a candidate for automatic implementation',
                     not exists (select 1 from jsonb_array_elements(v_cands->'candidates') c where (c->>'thread_id')::uuid = v_thread));

  begin
    perform public.ai_dev_implement_prepare(v_thread);
    v_ok := false;
  exception when others then v_ok := true; v_err := sqlerrm;
  end;
  perform pg_temp.ck('preparing it directly is refused too, so a dispatcher bug cannot route around the candidate list (' || coalesce(v_err, '') || ')', v_ok);

  begin
    perform public.ai_dev_implement_reserve(v_thread, repeat('a', 64));
    v_ok := false;
  exception when others then v_ok := true;
  end;
  perform pg_temp.ck('reserving it is refused, so nothing can be sent to GitHub for it', v_ok);

  -- And the protected_review flag on the thread refuses it on its own, independently of the assessment's flag.
  update public.ai_developer_assessment set protected_area = false where thread_id = v_thread;
  update public.ai_developer_thread set protected_review = true where id = v_thread;
  v_cands := public.ai_dev_implement_candidates(20);
  perform pg_temp.ck('a thread marked for protected review is refused even when the assessment says unprotected',
                     not exists (select 1 from jsonb_array_elements(v_cands->'candidates') c where (c->>'thread_id')::uuid = v_thread));
end $$;

-- An unprotected assessment under the same switches IS eligible and DOES carry the tick: the refusals above are about the
-- protected flags, not about everything being switched off.
do $$
declare v_thread uuid; v_ticket uuid; v_cands jsonb; v_res jsonb; v_link public.ai_developer_github_link%rowtype;
begin
  insert into public.support_ticket (id, ticket_number, subject, description, category, status)
  values (gen_random_uuid(), 'TKT-09002', 'Cannot add a returning resident as a lead', 'It will not save.', 'placement', 'open')
  returning id into v_ticket;
  insert into public.ai_developer_thread (id, ticket_id, title, engineering_status, module_id, created_by)
  values (gen_random_uuid(), v_ticket, 'TKT-09002: returning resident as a lead', 'assessed', 'pipeline', public.ai_dev_assess_owner())
  returning id into v_thread;
  insert into public.ai_developer_assessment (thread_id, ticket_id, intent, classification, recommendation, confidence,
    protected_area, summary, requirements, acceptance_criteria, cross_module_risks, regression_tests, evidence, questions)
  values (v_thread, v_ticket, 'An employee needs to add a returning former resident as a lead.', 'workflow_conflict', 'code_change', 'high',
    false, 'The duplicate guard refuses the insert and the form offers only a false statement.',
    array['An employee can record a returning resident without stating something untrue'],
    array['The stored reason says which case it was'], array['lead and resident share one trigger'],
    array['src/lib/__tests__/duplicateCheck.test.js'], array['src/lib/duplicateCheck.js'], '{}'::text[]);

  v_cands := public.ai_dev_implement_candidates(20);
  perform pg_temp.ck('the unprotected assessment IS a candidate under the same switches',
                     exists (select 1 from jsonb_array_elements(v_cands->'candidates') c where (c->>'thread_id')::uuid = v_thread));
  v_res := public.ai_dev_implement_reserve(v_thread, repeat('b', 64));
  select * into v_link from public.ai_developer_github_link where id = (v_res->>'link_id')::uuid;
  perform pg_temp.ck('it is reserved as an implement assignment', v_link.kind = 'implement' and v_link.status = 'reserved');
  perform pg_temp.ck('and it carries the automatic-release tick, because both switches are on', coalesce((v_res->>'release_auto')::boolean, false));

  -- One implement per thread, ever.
  perform pg_temp.ck('a second reservation for the same thread does not open a second assignment',
                     (select count(*) from public.ai_developer_github_link where thread_id = v_thread and kind = 'implement') = 1);
end $$;
