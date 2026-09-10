-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.task DROP CONSTRAINT task_approval_category_check;

ALTER TABLE public.task ADD CONSTRAINT task_approval_category_check CHECK (
  approval_category IS NULL OR approval_category = ANY (ARRAY[
    'payment_plan','write_off','fee_waiver','refund','ap_disbursement','rate_exception',
    'subscription','software','equipment','supplies','vendor_contract','repair','marketing','travel',
    'hiring','contractor_rate','bonus',
    'policy_exception','other'
  ]::text[])
);

ALTER TABLE public.task ADD COLUMN IF NOT EXISTS approval_recurrence text;
ALTER TABLE public.task ADD CONSTRAINT task_approval_recurrence_check CHECK (
  approval_recurrence IS NULL OR approval_recurrence = ANY (ARRAY['one_time','monthly','quarterly','annual']::text[])
);

ALTER TABLE public.task ADD COLUMN IF NOT EXISTS requested_approver_id uuid REFERENCES public.user_profile(id);
CREATE INDEX IF NOT EXISTS idx_task_requested_approver ON public.task(requested_approver_id) WHERE requested_approver_id IS NOT NULL;

NOTIFY pgrst, 'reload schema';
