-- the bodies under test are production's (md5 read from live 2026-12-29, carriage returns removed)
do $$ declare r record; begin
 for r in select e.*, md5(p.prosrc) m from (values
  ('advance_next_invoice_date','4daa62862d371454203318b32cf66430'),('compute_billing_period','2e6b83eb9baf520e23b04d29c682295a'),
  ('derive_usage_based_segments','ee82f7416dcca645602f94741e920952'),('apply_hold_adjustment','daf9868062c3b950f66121d4080ae755'),
  ('apply_transfer_hold_adjustment','fdc7161ec2f87cdb432e2f936d596ac5'),('generate_discharge_final_invoice','9e3078fcf3ebbabf9a708ed969b670bb'),
  ('generate_invoices_for_profile','730f64a83486829a602d5b49dabdb505'),('discharge_resident','113b28d1cc0dea28eb793d48f6f15f91'),
  ('generate_transfer_final_invoice','0d7750f0ebcd777ba2a00377c082b042')) e(f,live) left join pg_proc p on p.proname=e.f and p.pronamespace='public'::regnamespace loop
  if r.m is distinct from r.live then raise exception '% is not the live body (%)', r.f, r.m; end if; end loop; end $$;
\echo function bodies match production
