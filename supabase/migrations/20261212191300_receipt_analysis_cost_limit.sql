-- analyze-receipt: a cost limit on paid model calls.
--
-- analyze-receipt (verify_jwt off, service key) sends each receipt to the Anthropic API. Nothing limited how often one
-- login or one receipt request could do that. The function now claims budget here BEFORE each model call:
--   per login            30 / trailing hour
--   per receipt request  10 / trailing day
--   all callers         300 / trailing day
-- (the numbers are arguments the function passes, constants in supabase/functions/_shared/receiptAnalysisAccess.ts).
-- A claim counts whether or not the model then succeeds: the call is what costs money.
--
-- WHO CAN READ / WRITE: only service_role. The table has RLS on with no policy and no privilege for anon / authenticated /
-- PUBLIC; the claim function is SECURITY DEFINER and executable by service_role only (PUBLIC and anon revoked, authenticated
-- not granted). Tested with real roles: scripts/verify-receipt-analysis-limit-sql.sh.
--
-- The claim is serialised with a transaction-level advisory lock, so two simultaneous requests cannot both take the last slot.
-- DEPLOY ORDER: apply this migration (it applies on merge) BEFORE deploying the new analyze-receipt; with the function missing,
-- the new analyze-receipt refuses to call the model (fails closed) and the page falls back to manual coding.

create table if not exists public.receipt_analysis_log (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id    uuid not null,
  pending_id uuid not null
);

comment on table public.receipt_analysis_log is
  'One row per paid analyze-receipt model call (cost ledger). Service-role only; rows older than 8 days are pruned by receipt_analysis_claim.';

create index if not exists receipt_analysis_log_user_time_idx    on public.receipt_analysis_log (user_id, created_at desc);
create index if not exists receipt_analysis_log_pending_time_idx on public.receipt_analysis_log (pending_id, created_at desc);
create index if not exists receipt_analysis_log_time_idx         on public.receipt_analysis_log (created_at desc);

alter table public.receipt_analysis_log enable row level security;

revoke all on table public.receipt_analysis_log from public;
revoke all on table public.receipt_analysis_log from anon;
revoke all on table public.receipt_analysis_log from authenticated;
revoke all on table public.receipt_analysis_log from service_role;
grant select, insert, delete on table public.receipt_analysis_log to service_role;

create or replace function public.receipt_analysis_claim(
  p_user_id uuid, p_pending_id uuid, p_per_user_hour integer, p_per_pending_day integer, p_global_day integer
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare n integer;
begin
  if p_user_id is null or p_pending_id is null
     or coalesce(p_per_user_hour, 0) < 1 or coalesce(p_per_pending_day, 0) < 1 or coalesce(p_global_day, 0) < 1 then
    return jsonb_build_object('ok', false, 'reason', 'bad_arguments');
  end if;

  -- One claim at a time, so the counts below cannot be raced past the limits.
  perform pg_advisory_xact_lock(hashtextextended('receipt_analysis_claim', 0));

  delete from public.receipt_analysis_log where created_at < now() - interval '8 days';

  select count(*) into n from public.receipt_analysis_log where user_id = p_user_id and created_at > now() - interval '1 hour';
  if n >= p_per_user_hour then return jsonb_build_object('ok', false, 'reason', 'user_limit'); end if;

  select count(*) into n from public.receipt_analysis_log where pending_id = p_pending_id and created_at > now() - interval '1 day';
  if n >= p_per_pending_day then return jsonb_build_object('ok', false, 'reason', 'request_limit'); end if;

  select count(*) into n from public.receipt_analysis_log where created_at > now() - interval '1 day';
  if n >= p_global_day then return jsonb_build_object('ok', false, 'reason', 'global_limit'); end if;

  insert into public.receipt_analysis_log (user_id, pending_id) values (p_user_id, p_pending_id);
  return jsonb_build_object('ok', true);
end
$fn$;

revoke all on function public.receipt_analysis_claim(uuid, uuid, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.receipt_analysis_claim(uuid, uuid, integer, integer, integer) to service_role;
