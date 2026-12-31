-- Lead card fixes from the Dec 28 placement training.
--
--   1. Transition From / To may be any payer (Charity included), not only the four Kaiser / Sutter pairs.
--      lead_transition_check keeps its shape: transition off -> both ends null; on -> both ends filled in, and
--      different. Values are payer names (text); existing rows ("Kaiser" -> "Private Pay") still pass.
--   2. lead.mc_lt_existing_resident: the person is already a MasterCare Long-Term resident, so the lead skips the
--      referral / Wrap track (the screens read it through needsMcLtTrack() in src/lib/mcLongTermTrack.js).
--      Additive, not null, default false: no existing lead changes.
--
-- No function, policy or grant changes. One ALTER TABLE on lead (busy table, so a short lock timeout).

set local lock_timeout = '3s';

alter table public.lead
  add column if not exists mc_lt_existing_resident boolean not null default false,
  drop constraint if exists lead_transition_check,
  add constraint lead_transition_check check (
    (is_transition = false and transition_from is null and transition_to is null)
    or (
      is_transition = true
      and nullif(btrim(transition_from), '') is not null
      and nullif(btrim(transition_to), '') is not null
      and btrim(transition_from) <> btrim(transition_to)
    )
  );

comment on column public.lead.mc_lt_existing_resident is
  'Already a MasterCare Long-Term resident: the lead skips the MasterCare referral and Wrap track (rate letter, 602 and scorecard only).';
