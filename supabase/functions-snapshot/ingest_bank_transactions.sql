CREATE OR REPLACE FUNCTION public.ingest_bank_transactions(p_bank_account_id uuid, p_rows jsonb, p_statement_month text DEFAULT NULL::text, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  acct bank_account%rowtype;
  v_batch text := gen_random_uuid()::text;
  v_row jsonb;
  v_date date; v_amt numeric; v_dir text; v_desc text; v_check text; v_card text; v_vendor text;
  v_seq int;
  v_inserted int := 0; v_skipped int := 0; v_errors int := 0;
  v_skipped_rows jsonb := '[]'::jsonb; v_error_rows jsonb := '[]'::jsonb;
  v_is_dupe boolean;
begin
  select * into acct from bank_account where id = p_bank_account_id;
  if not found then return jsonb_build_object('ok',false,'error','bank_account not found'); end if;
  if jsonb_typeof(p_rows) <> 'array' then
    return jsonb_build_object('ok',false,'error','p_rows must be a JSON array'); end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_date   := nullif(v_row->>'transaction_date','')::date;
    v_amt    := nullif(v_row->>'amount','')::numeric;
    v_desc   := nullif(v_row->>'description','');
    v_check  := nullif(v_row->>'check_number','');
    v_card   := nullif(v_row->>'card_last_four','');
    v_vendor := nullif(v_row->>'vendor_name','');
    v_dir    := nullif(v_row->>'direction','');
    v_seq    := coalesce(nullif(v_row->>'import_seq','')::int, 0);   -- NEW
    if v_dir is null then
      v_dir := case when coalesce(v_amt,0) < 0 then 'debit' else 'credit' end;
    end if;
    v_amt := abs(v_amt);

    -- parse "CARD ####" from description if no card_last_four provided (from receipt fix Piece 1)
    if v_card is null and v_desc is not null then
      v_card := substring(v_desc from 'CARD\s+(\d{4})');
    end if;

    if v_date is null or v_amt is null or v_desc is null then
      v_errors := v_errors + 1;
      v_error_rows := v_error_rows || jsonb_build_object('row',v_row,'reason','missing date/amount/description');
      continue;
    end if;
    if v_dir not in ('credit','debit','transfer') then
      v_errors := v_errors + 1;
      v_error_rows := v_error_rows || jsonb_build_object('row',v_row,'reason','invalid direction');
      continue;
    end if;

    select exists(
      select 1 from bank_transaction bt
      where bt.bank_account_id = p_bank_account_id
        and bt.transaction_date = v_date
        and abs(bt.amount - v_amt) < 0.005
        and bt.direction = v_dir
        and coalesce(bt.check_number,'') = coalesce(v_check,'')
        and bt.description = v_desc
        and coalesce(bt.import_seq,0) = v_seq                        -- NEW: occurrence ordinal in dedup key
    ) into v_is_dupe;

    if v_is_dupe then
      v_skipped := v_skipped + 1;
      v_skipped_rows := v_skipped_rows || jsonb_build_object('date',v_date,'amount',v_amt,'desc',v_desc,'seq',v_seq);
      continue;
    end if;

    if not p_dry_run then
      insert into bank_transaction (
        bank_account_id, llc_id, transaction_date, amount, direction, description,
        vendor_name, check_number, card_last_four, statement_month, status, import_batch_id, import_seq
      ) values (
        p_bank_account_id, acct.llc_id, v_date, v_amt, v_dir, v_desc,
        v_vendor, v_check, v_card, p_statement_month, 'pending_coding', v_batch, v_seq   -- NEW: persist seq
      );
    end if;
    v_inserted := v_inserted + 1;
  end loop;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'import_batch_id',v_batch,
    'inserted',v_inserted,'skipped_dupes',v_skipped,'errors',v_errors,
    'skipped',v_skipped_rows,'error_rows',v_error_rows);
end; $function$
