-- Rollback for the S2 walkthrough seed. Not a migration (kept outside supabase/migrations on purpose).
-- Removes only the seeded codes (the 63 rows and the optional P39). Refuses by foreign key if any has been answered.
delete from public.walkthrough_item where code ~ '^(P(0[1-9]|1[0-4]|1[7-9]|2[0-9]|3[0-9]|40)|F0[1-6]|C(0[1-9]|1[0-4])|R0[1-7])$' and code not in ('P15','P16','F03');
