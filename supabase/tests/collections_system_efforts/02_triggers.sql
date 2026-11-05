-- Triggers as on live (2026-11-02), installed after the pre-change functions.
create trigger collection_effort_stamp_actor before insert on public.collection_effort
  for each row execute function public.stamp_collection_effort_actor();
create trigger trg_normalize_collection_effort before insert or update of contact_method, outcome on public.collection_effort
  for each row execute function public.normalize_collection_effort_values();
create trigger collection_effort_no_update before update on public.collection_effort
  for each row execute function public.block_collection_effort_mutation();
create trigger collection_effort_no_delete before delete on public.collection_effort
  for each row execute function public.block_collection_effort_mutation();
create trigger collection_effort_followup after insert on public.collection_effort
  for each row execute function public.apply_collection_effort_followup();
create trigger trg_mc_report_efforts after update of status on public.mastercare_report_dispatch
  for each row execute function public.log_mastercare_report_as_efforts();
create trigger trg_payment_clears_collections_queue after insert on public.accounting_payment
  for each row execute function public.payment_clears_collections_queue();
