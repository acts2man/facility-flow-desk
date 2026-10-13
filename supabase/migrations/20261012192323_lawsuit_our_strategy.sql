-- ─────────────────────────────────────────────────────────────────────────────
-- Lawsuits: "Our strategy" box at the top of each case.
--
-- WHAT: three nullable columns on legal_case —
--   our_strategy         text, max 5000 characters (CHECK)
--   strategy_updated_at  timestamptz
--   strategy_updated_by  uuid (user id only)
-- and ONE write path, legal_case_set_strategy(p_case_id, p_strategy).
--
-- WHO: is_legal_exec() only, exactly like every other legal_* object. Nothing
-- here calls or changes is_legal_exec(), is_exec_projects_access() or
-- is_licensing_access(). anon has no grant on anything new.
--
-- WRITES: legal_case_set_strategy copies the legal_case_log_update pattern:
-- SECURITY INVOKER (RLS still applies inside), an is_legal_exec() check, and
-- the transaction-local flag app.legal_case_rpc, turned off again before it
-- returns. legal_stamp_actor() (redefined below, unchanged except for the
-- marked lines) refuses a direct update of any of the three columns without
-- that flag, and blanks them on insert. Last save wins; no locking.
--
-- PRIVACY: the strategy text is NOT added to legal_case_summary,
-- review_due_items(), task titles/comments, alerts, emails or any search.
-- legal_audit_write() (redefined below) drops the our_strategy key from the
-- old/new row snapshots, so legal_audit records who and when (actor_id,
-- strategy_updated_at / _by) but never the text.
--
-- Existing cases get NULL. No row is updated or seeded.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. legal_case: three nullable columns ───────────────────────────────────

alter table public.legal_case
  add column our_strategy        text,
  add column strategy_updated_at timestamptz,
  add column strategy_updated_by uuid,
  add constraint legal_case_our_strategy_length_check
    check (our_strategy is null or char_length(our_strategy) <= 5000);

comment on column public.legal_case.our_strategy is
  'Owner''s plan for this lawsuit. Written only through legal_case_set_strategy. Never copied into the summary view, review_due_items(), tasks, alerts, emails or legal_audit.';

-- ── 2. Stamp trigger: the strategy columns change only through the RPC ──────

create or replace function public.legal_stamp_actor()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_rpc boolean := coalesce(current_setting('app.legal_case_rpc', true), '') = 'on';
begin
  if tg_table_name = 'legal_case' then
    if tg_op = 'INSERT' then
      if not v_rpc then
        raise exception 'Create a case from the Lawsuits page (legal_case_create).' using errcode = '42501';
      end if;
      new.created_by := coalesce(v_uid, new.created_by);
      new.created_at := now();
      -- [strategy] a new case starts with no strategy; set it afterwards.
      new.our_strategy        := null;
      new.strategy_updated_at := null;
      new.strategy_updated_by := null;
    else
      new.created_by := old.created_by;
      new.created_at := old.created_at;
      -- [strategy] only legal_case_set_strategy (flag on) may change these.
      if not v_rpc and (
           new.our_strategy        is distinct from old.our_strategy
        or new.strategy_updated_at is distinct from old.strategy_updated_at
        or new.strategy_updated_by is distinct from old.strategy_updated_by
      ) then
        raise exception 'The strategy changes only through Our strategy (legal_case_set_strategy).'
          using errcode = '42501';
      end if;
      if not v_rpc and (
           new.stage is distinct from old.stage
        or new.task_id is distinct from old.task_id
        or new.resolved_on is distinct from old.resolved_on
      ) then
        raise exception 'Stage, review task and resolution change only through Move stage / Resolve.'
          using errcode = '42501';
      end if;
    end if;
    new.updated_at := now();
  elsif tg_table_name = 'legal_case_stage_event' then
    if tg_op = 'INSERT' then new.recorded_by := coalesce(v_uid, new.recorded_by); new.created_at := now(); end if;
  elsif tg_table_name = 'legal_case_update' then
    if tg_op = 'INSERT' then new.author_id := coalesce(v_uid, new.author_id); new.created_at := now(); end if;
  elsif tg_table_name = 'legal_payment' then
    if tg_op = 'INSERT' then
      new.created_by := coalesce(v_uid, new.created_by);
      new.created_at := now();
    else
      new.created_by := old.created_by;
      new.created_at := old.created_at;
      new.case_id := old.case_id;
    end if;
  elsif tg_table_name = 'legal_document' then
    if tg_op = 'INSERT' then
      new.uploaded_by := coalesce(v_uid, new.uploaded_by);
      new.uploaded_at := now();
      new.deleted_at := null;
      new.deleted_by := null;
    else
      new.uploaded_by  := old.uploaded_by;
      new.uploaded_at  := old.uploaded_at;
      new.case_id      := old.case_id;
      new.storage_path := old.storage_path;
      if new.deleted_at is not null and old.deleted_at is null then
        new.deleted_by := coalesce(v_uid, new.deleted_by);
      elsif new.deleted_at is null then
        new.deleted_by := null;
      else
        new.deleted_at := old.deleted_at;
        new.deleted_by := old.deleted_by;
      end if;
    end if;
  end if;
  return new;
end;
$$;

-- ── 3. Audit: never copy the strategy text into legal_audit ────────────────

create or replace function public.legal_audit_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- our_strategy is dropped from both snapshots (a no-op for the other tables).
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) - 'our_strategy' end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) - 'our_strategy' end;
begin
  insert into public.legal_audit (table_name, row_id, action, actor_id, old_row, new_row)
  values (tg_table_name, (coalesce(v_new, v_old) ->> 'id')::uuid, lower(tg_op), auth.uid(), v_old, v_new);
  return null;
end;
$$;
revoke all on function public.legal_audit_write() from public, anon, authenticated;

-- ── 4. RPC ──────────────────────────────────────────────────────────────────

create or replace function public.legal_case_set_strategy(p_case_id uuid, p_strategy text)
returns public.legal_case
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  -- Trim ALL leading/trailing whitespace (btrim alone strips only spaces, so
  -- a box of blank lines would be stored as "\n"); empty becomes NULL.
  v_text text := nullif(regexp_replace(coalesce(p_strategy, ''), '^\s+|\s+$', '', 'g'), '');
  v_case public.legal_case;
begin
  if not public.is_legal_exec() then
    raise exception 'Not authorized.' using errcode = '42501';
  end if;
  if v_text is not null and char_length(v_text) > 5000 then
    raise exception 'The strategy is too long (5000 characters max).' using errcode = '22001';
  end if;
  perform 1 from public.legal_case where id = p_case_id for update;
  if not found then
    raise exception 'Case not found.' using errcode = 'P0002';
  end if;

  perform set_config('app.legal_case_rpc', 'on', true);
  update public.legal_case
     set our_strategy        = v_text,
         strategy_updated_at = now(),
         strategy_updated_by = auth.uid()
   where id = p_case_id
  returning * into v_case;
  perform set_config('app.legal_case_rpc', 'off', true);

  return v_case;
end;
$$;
revoke all on function public.legal_case_set_strategy(uuid, text) from public, anon;
grant execute on function public.legal_case_set_strategy(uuid, text) to authenticated;

notify pgrst, 'reload schema';
