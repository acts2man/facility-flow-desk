-- Approval requests gain one category: 'reimbursement' (a request to be paid back for something already bought, receipt attached).
-- It can point at the requester's earlier purchase approval (task.source_entity_type 'approval_request', source_entity_id = that task)
-- or be an urgent purchase with no prior approval. It is a REQUEST AND DECISION ONLY: nothing here sends or records a payment.
-- The list is live's plus one value. approval_is_money() already treats it as money (readable by the accountant like other money approvals).
set local lock_timeout = '3s';

alter table public.task drop constraint if exists task_approval_category_check;
alter table public.task add constraint task_approval_category_check check (
  approval_category is null or approval_category = any (array[
    'payment_plan','write_off','fee_waiver','refund','ap_disbursement','rate_exception',
    'subscription','software','equipment','supplies','vendor_contract','repair','marketing','travel',
    'hiring','contractor_rate','bonus','holiday_pay','policy_exception','other','task_extension','reimbursement']));
