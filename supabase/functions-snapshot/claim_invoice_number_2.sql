CREATE OR REPLACE FUNCTION public.claim_invoice_number(p_llc_id text, p_year integer DEFAULT NULL::integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_year int := coalesce(p_year, (extract(year from (now() at time zone 'America/Los_Angeles')))::int);
  v_seq  int;
begin
  if not exists (select 1 from llc where llc_id = p_llc_id) then
    raise exception 'Unknown llc_id: %', p_llc_id;
  end if;

  insert into invoice_sequence (llc_id, year, last_seq)
  values (p_llc_id, v_year, 1)
  on conflict (llc_id, year)
  do update set last_seq = invoice_sequence.last_seq + 1
  returning last_seq into v_seq;

  return replace(p_llc_id, '-', '') || '-INV-' || v_year::text || '-' || lpad(v_seq::text, 4, '0');
end;
$function$
