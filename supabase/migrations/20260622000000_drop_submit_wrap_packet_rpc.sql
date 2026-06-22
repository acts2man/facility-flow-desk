-- Drop the orphaned submit_wrap_packet RPC.
--
-- Wrap-packet sending moved from a Postgres RPC to the submit-wrap-packet Edge
-- Function (an RPC cannot fetch files + send mail over the network). After the
-- reroute in src/api/base44Client.js, NOTHING references this RPC. This removes
-- the dead/stub function so nothing can point at it again.
--
-- Idempotent and safe: drops every overload named public.submit_wrap_packet by
-- its real signature; a no-op if the function does not exist. No CASCADE — if an
-- unexpected dependency exists the drop fails loudly rather than cascading.

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'submit_wrap_packet'
  loop
    execute 'drop function ' || r.sig::text;
  end loop;
end $$;
