-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Phase 2 pre-attach hardening: make record_audit_event fail-safe.
-- The entire existing capture logic is unchanged; it now runs inside an inner
-- block wrapped by EXCEPTION WHEN OTHERS, so an audit-write failure can never
-- roll back or abort the underlying business write (critical before attaching
-- to the bulk billing-engine tables). On failure it RAISE WARNINGs to the
-- Postgres log and returns normally.
CREATE OR REPLACE FUNCTION public.record_audit_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor_id    uuid := auth.uid();
  v_headers     jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_ip          text;
  v_ua          text := v_headers ->> 'user-agent';
  v_actor_email text;
  v_actor_name  text;
  v_source      text;
  v_action      text;
  v_old         jsonb;
  v_new         jsonb;
  v_changes     jsonb;
  v_entity_id   text;
  v_resident_id text;
begin
  -- Fail-safe wrapper: audit logging must never break the business write.
  begin
    v_ip := nullif(trim(split_part(coalesce(v_headers ->> 'x-forwarded-for',''), ',', 1)), '');

    if v_actor_id is not null then
      select up.email,
             coalesce(
               nullif(trim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')), ''),
               nullif(trim(up.display_name), ''),
               'Unknown User (' || left(up.id::text, 8) || ')'
             )
        into v_actor_email, v_actor_name
        from user_profile up
       where up.id = v_actor_id;
      v_source := 'user';
      v_actor_email := coalesce(v_actor_email, v_claims ->> 'email');
      v_actor_name  := coalesce(v_actor_name,  v_claims ->> 'email', 'Unknown User');
    else
      v_source := 'automation';
      v_actor_name := 'System / Automation';
    end if;

    if TG_OP = 'INSERT' then
      v_action := 'insert';
      v_new := to_jsonb(NEW);
      v_changes := v_new;
    elsif TG_OP = 'UPDATE' then
      v_action := 'update';
      v_old := to_jsonb(OLD);
      v_new := to_jsonb(NEW);
      select jsonb_object_agg(col, jsonb_build_object('old', v_old -> col, 'new', v_new -> col))
        into v_changes
        from jsonb_object_keys(v_new) as t(col)
       where (v_old -> col) is distinct from (v_new -> col)
         and col <> 'updated_at';
    else
      v_action := 'delete';
      v_old := to_jsonb(OLD);
      v_changes := v_old;
    end if;

    v_entity_id := coalesce(v_new ->> 'id', v_old ->> 'id');
    if TG_TABLE_NAME = 'resident' then
      v_resident_id := v_entity_id;
    else
      v_resident_id := coalesce(v_new ->> 'resident_id', v_old ->> 'resident_id');
    end if;

    insert into public.audit_log (
      occurred_at, actor_id, actor_email, actor_name, source,
      event_category, action, entity_type, entity_id, resident_id,
      field_changes, ip_address, user_agent
    ) values (
      now(), v_actor_id, v_actor_email, v_actor_name, v_source,
      'mutation', v_action, TG_TABLE_NAME, v_entity_id, v_resident_id,
      v_changes, v_ip, v_ua
    );
  exception when others then
    raise warning 'record_audit_event failed for %.% (op=%): % (SQLSTATE %)',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP, sqlerrm, sqlstate;
  end;

  if TG_OP = 'DELETE' then return OLD; end if;
  return NEW;
end;
$function$;
