CREATE OR REPLACE FUNCTION public.create_folder(p_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare fid uuid;
begin
  if p_name is null or btrim(p_name) = '' then return null; end if;
  insert into communication_folder (name, created_by) values (btrim(p_name), auth.uid())
  on conflict (created_by, name) do update set name = excluded.name
  returning id into fid;
  return fid;
end; $function$
