Local PG16 proof (throwaway cluster, stub tables): run 00 setup, apply the migration with `check_function_bodies=off`, then 01.
Result 2026-12-18: the dual-role Team Lead passes the RSC gates (weekly insurance check, MC-LT track, room type, income pathways,
facility lease read, RSC seat, four RSC inboxes); an ordinary Team Lead gets false/empty on every one; an inactive login gets nothing;
anon has no execute on dual_role_holder and authenticated has no select on the table; the migration re-applies cleanly.
