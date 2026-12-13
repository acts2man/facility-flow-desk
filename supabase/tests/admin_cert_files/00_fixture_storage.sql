-- MODEL of Supabase Storage and of the administrator overseer lock, for a THROWAWAY PostgreSQL cluster only. Not a copy of live:
-- just enough shape (storage.buckets, storage.objects with row security, Supabase's grants to anon / authenticated, the
-- protect_delete guard copied from live 2026-12-13, a restrictive overseer lock) for the admin_cert_files proof to run before it
-- is run, rolled back, on live. Loaded after supabase/tests/admin_certificates/00_fixture.sql and the committed
-- 20261212153500_admin_certificates_tables migration.
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets (id text primary key, name text not null unique, public boolean default false, file_size_limit bigint, allowed_mime_types text[], created_at timestamptz default now(), updated_at timestamptz default now());
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, owner_id text, created_at timestamptz default now(), updated_at timestamptz default now(), metadata jsonb, path_tokens text[] generated always as (string_to_array(name, '/')) stored);
create unique index objects_bucket_id_name on storage.objects (bucket_id, name);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated;
grant all on storage.objects, storage.buckets to service_role;
create function storage.protect_delete() returns trigger language plpgsql as $function$
BEGIN
    IF COALESCE(current_setting('storage.allow_delete_query', true), 'false') != 'true' THEN
        RAISE EXCEPTION 'Direct deletion from storage tables is not allowed. Use the Storage API instead.'
            USING HINT = 'This prevents accidental data loss from orphaned objects.', ERRCODE = '42501';
    END IF;
    RETURN NULL;
END;
$function$;
create trigger protect_objects_delete before delete on storage.objects for each statement execute function storage.protect_delete();

insert into storage.buckets (id, name, public) values ('care-home-files', 'care-home-files', true), ('licensing-documents', 'licensing-documents', false);
insert into storage.objects (bucket_id, name) values ('care-home-files', 'staff-1/Admin Cert/one.pdf'), ('care-home-files', 'staff-2/Admin Cert/two.pdf');

-- the overseer lock, reduced to its shape: restrictive, any login holding a home_overseer row
create function public.overseer_lock_applies() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                  where up.id = auth.uid() and fa.assigned_role = 'home_overseer') $$;
create policy overseer_files_lock_select on storage.objects as restrictive for select to authenticated using (not (select public.overseer_lock_applies()) or true);
create policy overseer_files_lock_insert on storage.objects as restrictive for insert to authenticated with check (not (select public.overseer_lock_applies()));
create policy overseer_files_lock_update on storage.objects as restrictive for update to authenticated using (not (select public.overseer_lock_applies()));
create policy overseer_files_lock_delete on storage.objects as restrictive for delete to authenticated using (not (select public.overseer_lock_applies()));
