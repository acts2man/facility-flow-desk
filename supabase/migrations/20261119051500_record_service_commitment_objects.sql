-- ─────────────────────────────────────────────────────────────────────────────
-- RECORD ONLY — no behaviour change.
--
-- ⚠ MERGE THIS BEFORE 20261119052500_service_commitment_status_gate.sql.
--   This file reproduces live as it is TODAY, which includes the open anon
--   EXECUTE grant on service_commitment_status (line ~191) and a bare
--   `current_date` in its body. The gate migration two versions later closes
--   both. Because this version sorts FIRST, a normal in-order deploy applies
--   this and then the gate, and the end state is gated — correct.
--   But if the gate were somehow applied first, THIS FILE WOULD UNDO IT: its
--   CREATE OR REPLACE restores the ungated `LANGUAGE sql` body and its GRANT
--   re-opens anon. In practice the production applier refuses a pending file
--   older than the ledger max (§0A rule 3), so that ordering fails loudly
--   rather than silently reopening the hole — but do not force it.
--   If this lands and the gate stalls, the repo asserts the open grant as
--   intended state. Land the gate promptly.
--
-- WHY THIS FILE EXISTS
-- Six live objects behind the admin service-day commitment feature exist in
-- production but in NO committed migration and in NO ledger row:
--
--   admin_personnel.service_days_committed      (numeric(5,1), default 11)
--   admin_personnel.service_commitment_exempt   (boolean not null default false)
--   admin_personnel.service_year_basis          (text not null default 'calendar')
--   public.service_day_shortfall                (table, 184 rows on 2026-11-19)
--   public.service_commitment_status(integer)   (function)
--   public.admin_pay_window(date)               (function)
--
-- They were NOT applied through the MCP `apply_migration` path. An MCP apply
-- writes a ledger row, and §0A rule 1 explains that such a row with no file on
-- main blocks every later deploy. Checked on 2026-11-19: the ledger holds 467
-- rows, supabase/migrations holds 467 files, and the two version sets are
-- IDENTICAL — zero orphan rows either way.
--
-- On WHY there is no version to record them at: an `ilike` scan of every ledger
-- row's `statements` for all six names returns nothing, but that alone proves
-- little, because 95 of the 467 ledger rows carry EMPTY `statements`. The
-- conclusive check is the repo itself — a grep of all 467 committed migration
-- files for the six names also returns nothing. So no file and no recorded
-- statement has ever created them: they were made by raw DDL (execute_sql or
-- the dashboard SQL editor), which leaves no ledger trace at all.
--
-- Consequence: there is no "ledger version" to record them at. This is a NEW
-- migration at a fresh UTC version, and it writes its own ledger row.
--
-- WHY IT CANNOT RE-RUN ANYTHING ON DEPLOY
-- Every statement is idempotent and guarded, so applying it against production
-- (where all six objects already exist) changes nothing:
--   * ADD COLUMN IF NOT EXISTS            — skipped, all three columns exist
--   * CREATE TABLE IF NOT EXISTS          — skipped, the table exists (184 rows
--                                           are NOT touched; there is no INSERT,
--                                           UPDATE, DELETE or TRUNCATE below)
--   * ADD CONSTRAINT inside an IF NOT EXISTS lookup on pg_constraint
--   * CREATE INDEX IF NOT EXISTS          — skipped, both indexes exist
--   * DROP POLICY / TRIGGER IF EXISTS then CREATE — same definition back
--   * CREATE OR REPLACE FUNCTION          — same body back, byte for byte
--   * GRANT                               — already held, so a no-op
-- The deploy therefore applies the file, writes ledger version 20261119051500
-- with created_by = null, and leaves the database exactly as it was. That
-- ledger row is the proof the pipeline ran (see the PR body).
--
-- The two function bodies below are reproduced from live VERBATIM, including
-- the bare `current_date` in service_commitment_status and the open EXECUTE
-- grants. Those are live's real behaviour today; this file only records them.
-- The permission gate and the Pacific-time date are a SEPARATE follow-up PR, so
-- that recording and changing are never mixed in one file.
--
-- NOT RECORDED HERE (deliberate, out of scope):
--   * The `admin_personnel` TABLE itself has no CREATE TABLE in any migration
--     either. It is one of the 83 pre-existing tables named in CLAUDE.md §
--     "AI Developer knowledge system". Baselining it is a separate decision.
--     This file only ALTERs it, which is the existing house pattern.
--   * public.get_admin_personnel(text) is also live with no migration file.
--     It touches admin_personnel but is unrelated to service commitment and is
--     reported for a decision rather than recorded here.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. The three admin_personnel columns ───────────────────────────────────────
alter table public.admin_personnel
  add column if not exists service_days_committed numeric(5,1) default 11;

alter table public.admin_personnel
  add column if not exists service_commitment_exempt boolean not null default false;

alter table public.admin_personnel
  add column if not exists service_year_basis text not null default 'calendar';

-- Postgres has no ADD CONSTRAINT IF NOT EXISTS; look it up by name first.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.admin_personnel'::regclass
       and conname  = 'admin_personnel_service_year_basis_check'
  ) then
    alter table public.admin_personnel
      add constraint admin_personnel_service_year_basis_check
      check (service_year_basis = any (array['calendar'::text, 'anniversary'::text]));
  end if;
end $$;

-- 2. The service_day_shortfall table ─────────────────────────────────────────
create table if not exists public.service_day_shortfall (
  id                     uuid        not null default gen_random_uuid(),
  admin_personnel_id     uuid,
  staff_id               uuid,
  person_name            text        not null,
  service_date           date        not null,
  day_fraction           numeric(3,2) not null default 1.0,
  fee_adjustment_applied boolean     not null default false,
  fee_adjustment_amount  numeric(12,2),
  fee_adjustment_date    date,
  recorded_by            text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint service_day_shortfall_pkey primary key (id),
  constraint service_day_shortfall_fraction
    check (day_fraction = any (array[0.5, 1.0])),
  constraint service_day_shortfall_admin_personnel_id_fkey
    foreign key (admin_personnel_id) references public.admin_personnel(id) on delete cascade,
  constraint service_day_shortfall_staff_id_fkey
    foreign key (staff_id) references public.staff(id) on delete cascade
);

create index if not exists idx_sds_admin
  on public.service_day_shortfall using btree (admin_personnel_id);

create unique index if not exists idx_sds_unique
  on public.service_day_shortfall using btree (person_name, service_date);

-- 3. RLS exactly as live: one FOR ALL policy, is_exec() both ways ────────────
alter table public.service_day_shortfall enable row level security;

drop policy if exists sds_exec_only on public.service_day_shortfall;
create policy sds_exec_only on public.service_day_shortfall
  for all to authenticated
  using (is_exec())
  with check (is_exec());

-- Live table grants (Supabase's defaults for a dashboard-created table).
--
-- Two things worth stating precisely rather than waving at:
--
--  * RLS is what stops anon READING or WRITING rows here — anon holds the
--    grants below but no policy, and `sds_exec_only` is the only policy. But
--    RLS does NOT cover TRUNCATE, so the TRUNCATE grant is not restrained by
--    it. anon cannot log in and reaches the database only through PostgREST,
--    which has no truncate verb, so this is not reachable today. It is still
--    a wider grant than the feature needs, and it is PRE-EXISTING live state
--    that this file records rather than introduces. Narrowing it is a separate
--    decision, because revoking is a behaviour change.
--
--  * Live's ACL is `arwdDxtm` — the trailing `m` is PostgreSQL 17 MAINTAIN.
--    It is deliberately NOT granted below: the pre-merge verify job runs on
--    PostgreSQL 16, where `maintain` is a syntax error. A GRANT never revokes,
--    so live keeps its MAINTAIN either way; the only consequence is that a
--    database rebuilt purely from migrations would lack it. Add it here once
--    the verify cluster moves to 17.
grant select, insert, update, delete, truncate, references, trigger
  on public.service_day_shortfall to anon, authenticated, service_role;

-- 4. updated_at trigger ──────────────────────────────────────────────────────
drop trigger if exists trg_sds_updated on public.service_day_shortfall;
create trigger trg_sds_updated
  before update on public.service_day_shortfall
  for each row execute function set_updated_at();

-- 5. admin_pay_window(date) — VERBATIM from live ─────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_pay_window(p_date date)
 RETURNS TABLE(window_start date, window_end date, pay_date date, window_label text)
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case when extract(day from p_date) <= 15
              then date_trunc('month', p_date)::date
              else (date_trunc('month', p_date) + interval '15 days')::date end,
         case when extract(day from p_date) <= 15
              then (date_trunc('month', p_date) + interval '14 days')::date
              else (date_trunc('month', p_date) + interval '1 month - 1 day')::date end,
         case when extract(day from p_date) <= 15
              then (date_trunc('month', p_date) + interval '19 days')::date
              else (date_trunc('month', p_date) + interval '1 month 4 days')::date end,
         to_char(p_date,'Mon') || case when extract(day from p_date) <= 15 then ' 1-15' else ' 16-EOM' end;
$function$
;

-- 6. service_commitment_status(integer) — VERBATIM from live ─────────────────
-- Recorded as-is, bare `current_date` and all. The follow-up PR changes it.
CREATE OR REPLACE FUNCTION public.service_commitment_status(p_year integer DEFAULT 2026)
 RETURNS TABLE(person_name text, total_logged numeric, counting_days numeric, partial_days numeric, beyond_commitment numeric, exempt boolean, this_window text, pay_date date, adjust_this_window numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with ranked as (
    select d.person_name, d.service_date, d.day_fraction,
           sum(case when d.day_fraction = 1.0 then 1 else 0 end)
             over (partition by d.person_name order by d.service_date
                   rows between unbounded preceding and current row) as running_whole
    from service_day_shortfall d
    where extract(year from d.service_date) = p_year
  ),
  cur as (select window_start, window_label, pay_date from admin_pay_window(current_date)),
  agg as (
    select r.person_name,
           sum(r.day_fraction) as total_logged,
           sum(case when r.day_fraction = 1.0 then 1 else 0 end)::numeric as counting_days,
           sum(case when r.day_fraction = 0.5 then 0.5 else 0 end)::numeric as partial_days,
           sum(case when r.day_fraction = 1.0 and r.running_whole > 11
                     and (select w.window_start from admin_pay_window(r.service_date) w) = (select window_start from cur)
                    then 1 else 0 end)::numeric as adjustable
    from ranked r group by 1
  )
  select a.person_name, a.total_logged, a.counting_days, a.partial_days,
         greatest(a.counting_days - coalesce(ap.service_days_committed,11), 0),
         coalesce(ap.service_commitment_exempt,false),
         (select window_label from cur), (select pay_date from cur),
         case when coalesce(ap.service_commitment_exempt,false) then 0 else a.adjustable end
  from agg a
  left join admin_personnel ap on ap.full_legal_name = a.person_name
  order by 5 desc, 3 desc;
$function$
;

-- Live EXECUTE grants, reproduced so this file is a faithful record. The
-- follow-up PR revokes the anon and PUBLIC grants on service_commitment_status.
grant execute on function public.admin_pay_window(date) to anon, authenticated, service_role;
grant execute on function public.service_commitment_status(integer) to anon, authenticated, service_role;
