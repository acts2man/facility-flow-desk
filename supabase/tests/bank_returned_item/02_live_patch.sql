-- Bring record_returned_payment to its live text: 20261216104500 replaced one line of it
-- (the same replace, done here because that migration needs objects this fixture lacks).
do $do$
declare v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'record_returned_payment';
  if position('select amount into v_total from public.accounting_payment where id = v_root;' in v_def) = 0 then
    raise exception 'record_returned_payment text not found';
  end if;
  execute replace(v_def, 'select amount into v_total from public.accounting_payment where id = v_root;',
                  'v_total := public.payment_cascade_total(v_root);');
end
$do$;
