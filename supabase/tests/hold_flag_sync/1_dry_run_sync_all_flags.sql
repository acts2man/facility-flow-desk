-- Dry run: every derived billing flag the NEW sync_resident_billing_flags(NULL)
-- (migration 20261117192500, after the partial index of 20261117192000) would ADD or
-- DELETE if it ran for ALL residents.
--
-- READ-ONLY. One transaction, ends in ROLLBACK. No DDL, no writes: the new
-- function does not exist on live yet, so this reproduces its logic as a single
-- SELECT. The `want` CTE is the function's six INSERT INTO _want statements
-- copied clause for clause; `to_delete` / `to_add` are its DELETE and INSERT.
-- (Delete only removes rows whose key is NOT wanted; add only inserts wanted keys
-- with no row, so the two sets are disjoint and can both be read from the
-- pre-state.) Keep this file in step with the function if either changes.
--
-- Output, one result set:
--   action    ADD | DELETE | DISMISSED_* (every dismissed row; none may ever be in
--             DELETE, a row labelled DISMISSED_ROW_IN_DELETE_LIST is a bug) |
--             OLD_LIVE_FN_WOULD_ALSO_DELETE (the current live
--             function's extra deletes the new one does NOT do: derived rows
--             whose rule key it does not compute, i.e. 'payment_plan')
--   flag_name, rule_key, resident (name), resident_id, source/dismissed info.
--
--   psql "$DB" -f supabase/tests/hold_flag_sync/1_dry_run_sync_all_flags.sql
begin read only;

with want0 as (
  select distinct bp.resident_id, 'ceps'::text rule_key from billing_profile bp
   where coalesce(bp.is_soft_deleted,false)=false and bp.billing_active
     and (bp.billing_contact_email ilike '%cepsonline.org%' or bp.billing_contact_name ilike '%CEPS%')
  union all
  select distinct bp.resident_id, 'charity' from billing_profile bp
   where coalesce(bp.is_soft_deleted,false)=false and bp.billing_active
     and bp.payer_name = 'Charity (Subsidy)'
  union all
  select distinct h.resident_id, 'out_of_facility' from resident_hold_event h
   where h.status = 'active'
  union all
  select distinct bp.resident_id, 'rate_exception' from billing_profile bp
   where coalesce(bp.is_soft_deleted,false)=false and bp.billing_active and bp.rate_exception
  union all
  select distinct a.resident_id,
         case when a.method_kind ilike '%ach%' or a.method_kind ilike '%bank%'
              then 'autopay_ach' else 'autopay_cc' end
    from resident_autopay a where a.status = 'active'
  union all
  select r.id,
    case
      when r.income_setup_status in ('approved','established') then 'income_established'
      when r.income_setup_status = 'submitted_to_payee' then 'income_ceps_pending'
      when r.income_setup_status in ('packet_in_progress','needs_ssi_application',
                                     'ssi_applied','ssi_approved','payee_service_needed')
           then 'income_in_process'
      when coalesce(r.income_setup_status,'') not in ('no_income','na')
           and exists (select 1 from billing_profile b
                        where b.resident_id = r.id and b.billing_active
                          and coalesce(b.is_soft_deleted,false)=false
                          and b.payer_name = 'Charity (Subsidy)')
           then 'income_none'
    end
  from resident r where coalesce(r.is_soft_deleted,false)=false
),
want as (select * from want0 where rule_key is not null),
keys(k) as (values ('ceps'),('charity'),('out_of_facility'),('rate_exception'),
                   ('autopay_ach'),('autopay_cc'),
                   ('income_established'),('income_ceps_pending'),
                   ('income_in_process'),('income_none')),
to_delete as (
  select rbf.id, rbf.resident_id, bf.name flag_name, bf.derived_rule_key rule_key, rbf.dismissed_at
    from resident_billing_flag rbf
    join billing_flag bf on bf.id = rbf.billing_flag_id
   where rbf.source = 'derived'
     and rbf.dismissed_at is null          -- dismissed rows are history: never deleted
     and bf.derived_rule_key in (select k from keys)
     and not exists (select 1 from want w
                      where w.resident_id = rbf.resident_id and w.rule_key = bf.derived_rule_key)
),
cur_hold as (select h.resident_id, max(h.hold_start) hold_start from resident_hold_event h
              where h.status = 'active' group by 1),
blocks as (   -- a row blocks a new one: any ACTIVE row; a dismissed row too, except a dismissed
              -- Out of Facility row made BEFORE the start of the current active hold
  select x.id, x.resident_id, x.billing_flag_id, bf.derived_rule_key,
         (x.dismissed_at is null
          or bf.derived_rule_key <> 'out_of_facility'
          or x.dismissed_at >= (select ch.hold_start from cur_hold ch where ch.resident_id = x.resident_id)) blocking
    from resident_billing_flag x join billing_flag bf on bf.id = x.billing_flag_id
),
to_add as (
  select distinct w.resident_id, bf.name flag_name, w.rule_key
    from want w
    join billing_flag bf on bf.derived_rule_key = w.rule_key and bf.is_active
   where not exists (select 1 from blocks b
                      where b.resident_id = w.resident_id and b.billing_flag_id = bf.id and b.blocking)
),
dismissed_report as (   -- every dismissed row, and what the new sync does with it
  select rbf.id, rbf.resident_id, bf.name flag_name, bf.derived_rule_key rule_key, rbf.dismissed_at,
         exists (select 1 from want w where w.resident_id = rbf.resident_id and w.rule_key = bf.derived_rule_key) still_wanted,
         exists (select 1 from to_delete d where d.id = rbf.id) in_delete_list,
         (select b.blocking from blocks b where b.id = rbf.id) blocking
    from resident_billing_flag rbf join billing_flag bf on bf.id = rbf.billing_flag_id
   where rbf.dismissed_at is not null
),
old_extra as (   -- what the CURRENT live function deletes that the new one will not
  select rbf.id, rbf.resident_id, bf.name flag_name, bf.derived_rule_key rule_key, rbf.dismissed_at
    from resident_billing_flag rbf
    join billing_flag bf on bf.id = rbf.billing_flag_id
   where rbf.source = 'derived'
     and not exists (select 1 from want w
                      where w.resident_id = rbf.resident_id and w.rule_key = bf.derived_rule_key)
     and not exists (select 1 from to_delete d where d.id = rbf.id)
),
out as (
  select 'ADD' action, a.flag_name, a.rule_key, a.resident_id, null::timestamptz dismissed_at from to_add a
  union all
  select 'DELETE', d.flag_name, d.rule_key, d.resident_id, d.dismissed_at from to_delete d
  union all
  select 'OLD_LIVE_FN_WOULD_ALSO_DELETE', o.flag_name, o.rule_key, o.resident_id, o.dismissed_at from old_extra o
  union all   -- one row per dismissed row: KEPT (still wanted) / KEPT (condition ended, old logic would have deleted it)
  select case when r.in_delete_list then 'DISMISSED_ROW_IN_DELETE_LIST (BUG)'
              when r.still_wanted and r.blocking then 'DISMISSED_KEPT_suppressing_the_flag'
              when r.still_wanted then 'DISMISSED_KEPT_old_hold_new_hold_gets_fresh_row (see ADD)'
              else 'DISMISSED_KEPT_condition_ended' end,
         r.flag_name, r.rule_key, r.resident_id, r.dismissed_at from dismissed_report r
  union all   -- a FUTURE hold (starting now) for a resident with a dismissed Out of Facility row:
              -- the dismissal predates it, so the sync would add a fresh active row
  select 'WHATIF_future_hold_adds_fresh_flag', r.flag_name, r.rule_key, r.resident_id, r.dismissed_at
    from dismissed_report r where r.rule_key = 'out_of_facility'
)
select o.action, o.flag_name, o.rule_key,
       trim(coalesce(r.first_name,'') || ' ' || coalesce(r.last_name,'')) as resident,
       o.resident_id, o.dismissed_at
  from out o
  left join resident r on r.id = o.resident_id
 order by o.action, o.flag_name, resident;

rollback;
