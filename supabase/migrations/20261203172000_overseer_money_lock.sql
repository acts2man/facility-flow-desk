-- Overseer portal: an Administrator Overseer reads no money rows, and only CARE notes.
--
-- WHY: a rolled-back dry run on live (2026-12-03, test overseer, home 16) showed an overseer could read
--   * every row of public.invoice_line_item and public.accounting_payment, in every home: both tables have a permissive
--     SELECT policy whose predicate is literally true, and no overseer lock;
--   * resident_note rows of type billing_general, billing_collections, administrative and internal for her own residents:
--     resident_note_overseer_home_lock limits her to her homes, but nothing limits the note type.
--
-- WHAT IT DOES: three RESTRICTIVE policies, in the style of accounting_invoice_overseer_lock (migration 20261203120000).
-- A restrictive policy is ANDed with the policies already there. Each is written TRUE for every login that is not an
-- Administrator Overseer (public.overseer_lock_applies(), as made fail-closed by 20261203155500), so every other role keeps
-- exactly what it has:
--   * invoice_line_item_overseer_lock  FOR ALL: an overseer reads, adds, changes and deletes 0 rows.
--   * accounting_payment_overseer_lock FOR ALL: an overseer reads, adds, changes and deletes 0 rows.
--   * resident_note_overseer_care_only FOR ALL: an overseer reads and writes only note_type = 'care'. Together with the existing
--     resident_note_overseer_home_lock she reads and writes care notes for residents in her homes only. A note with no type is
--     invisible to her. An UPDATE that would change a care note to another type is refused (42501, WITH CHECK).
--
-- NOT TOUCHED (owner decisions 2026-12-03):
--   * public.billing_profile_operational (view). It already hides other homes' rows from an overseer. Whether to block it
--     entirely is left to the owner.
--   * public.resident_billing_flag. Overseers see billing flags view-only (agreed by Troy).
--   * every other table, function, view, grant and storage policy.
--
-- SCREEN EFFECT: none on the overseer's screens. Her resident page (OverseerResidentView) writes care notes only
-- (OVERSEER_NOTE_TYPE) and its notes tab already shows only the types her role may read. No overseer screen reads
-- invoice_line_item or accounting_payment. SECURITY DEFINER functions run as their owner and are unaffected.
--
-- ORDER: after the walkthrough-items PR (20261203161000 + 20261203162000) and every other open overseer file; this stamp is
-- the newest. It needs public.overseer_lock_applies() (20261203120000 / 20261203155500), already on main.
-- ROLLBACK: supabase/rollbacks/20261203172000_rollback_overseer_money_lock.sql
-- PROOF: supabase/tests/overseer_portal/assemble_money_lock_proof.sh (one rolled-back batch on live).

drop policy if exists invoice_line_item_overseer_lock on public.invoice_line_item;
create policy invoice_line_item_overseer_lock on public.invoice_line_item as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()))
  with check (not (select public.overseer_lock_applies()));

drop policy if exists accounting_payment_overseer_lock on public.accounting_payment;
create policy accounting_payment_overseer_lock on public.accounting_payment as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()))
  with check (not (select public.overseer_lock_applies()));

drop policy if exists resident_note_overseer_care_only on public.resident_note;
create policy resident_note_overseer_care_only on public.resident_note as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or note_type = 'care')
  with check (not (select public.overseer_lock_applies()) or note_type = 'care');

notify pgrst, 'reload schema';
