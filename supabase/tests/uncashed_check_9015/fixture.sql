create table public.check_register (id uuid primary key, amount numeric, llc_id text, status text, check_number text, check_date date,
  voided_at timestamptz, voided_reason text, matched_bank_transaction_id uuid, disbursement_entry_id uuid, check_type text, vendor_id uuid, memo text);
create table public.contractor_payment (id uuid primary key, status text check (status in ('recorded','cleared','voided')), source text, staff_id uuid,
  net_amount numeric, loan_deduction numeric, taxable_1099 boolean, covered_timecard_ids uuid[], applied_adjustment_ids uuid[],
  check_register_id uuid, notes text, pay_date date);
create table public.staff (id uuid primary key, notes text);
create table public.timecard (id uuid primary key, contractor_payment_id uuid);
create table public.disbursement_entry (id uuid primary key, contractor_payment_id uuid, payment_status text, voided_at timestamptz, voided_reason text);
create table public.transaction_allocation (id uuid primary key, notes text);
create table public.bank_transaction (id uuid primary key, llc_id text, direction text, amount numeric, transaction_date date);
-- live body of tg_check_register_void_cascade (read 2026-12-30)
create function public.tg_check_register_void_cascade() returns trigger language plpgsql as $f$
BEGIN
  IF NEW.status = 'void' AND COALESCE(OLD.status,'') <> 'void' AND NEW.disbursement_entry_id IS NOT NULL THEN
    UPDATE disbursement_entry SET payment_status='voided', voided_at=COALESCE(NEW.voided_at, now()),
      voided_reason=COALESCE(NEW.voided_reason, voided_reason)
     WHERE id = NEW.disbursement_entry_id AND payment_status <> 'voided';
    UPDATE contractor_payment SET status='voided',
      notes = btrim(COALESCE(notes,'')||' — VOIDED: '||COALESCE(NEW.voided_reason,'no reason given'))
     WHERE check_register_id = NEW.id AND status <> 'voided';
  END IF;
  RETURN NEW;
END; $f$;
create trigger trg_check_register_void_cascade after update on public.check_register for each row execute function public.tg_check_register_void_cascade();
create function public.tg_contractor_payment_release_timecards() returns trigger language plpgsql as $f$
BEGIN IF NEW.status = 'voided' AND COALESCE(OLD.status, '') <> 'voided' THEN UPDATE timecard SET contractor_payment_id = NULL WHERE contractor_payment_id = NEW.id; END IF; RETURN NEW; END; $f$;
create trigger trg_release after update on public.contractor_payment for each row execute function public.tg_contractor_payment_release_timecards();

insert into public.check_register values ('71eb7a33-0627-481d-a287-52528a6a6cb4',1040,'LLC-0003','outstanding','9015','2026-06-05',null,null,null,null,'payment','a7a7ab63-a959-4725-93c8-6a40fa9fdcd1','PAY PERIOD 5/13-5/29/2026');
insert into public.contractor_payment values
 ('16c19764-1711-4eb0-a0f3-ab93f544cf72','recorded','check_register_backfill','d5b86f82-146c-447d-bea2-a6fb54145852',1040,0,true,null,null,'71eb7a33-0627-481d-a287-52528a6a6cb4','PAY PERIOD 5/13-5/29/2026','2026-06-05'),
 ('332ec9b5-5b9f-4bd6-9ba6-78df067988b3','recorded','disbursement_backfill','d5b86f82-146c-447d-bea2-a6fb54145852',1040,0,true,null,null,null,'Backfilled from disbursement batch. Payment method and reference unknown - the batch recorded what was earned, not how it was paid.','2026-06-02'),
 ('00000000-0000-0000-0000-0000000000aa','recorded','payments_ui','d5b86f82-146c-447d-bea2-a6fb54145852',2355.50,0,true,null,null,null,'other pay','2026-05-22');
insert into public.staff values ('d5b86f82-146c-447d-bea2-a6fb54145852',null);
insert into public.bank_transaction values ('00000000-0000-0000-0000-0000000000b1','LLC-0003','debit',1000,'2026-06-10'),('00000000-0000-0000-0000-0000000000b2','LLC-0004','debit',1040,'2026-06-10');
