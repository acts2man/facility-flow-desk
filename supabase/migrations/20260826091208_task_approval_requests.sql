-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table public.task add column if not exists approval_amount numeric;
alter table public.task add column if not exists approval_category text;
alter table public.task add column if not exists approved_by uuid references public.user_profile(id);

alter table public.task drop constraint if exists task_approval_category_check;
alter table public.task add  constraint task_approval_category_check
  check (
    approval_category is null
    or approval_category in (
      'payment_plan',
      'write_off',
      'fee_waiver',
      'refund',
      'ap_disbursement',
      'rate_exception'
    )
  );
