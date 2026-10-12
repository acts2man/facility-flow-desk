-- Lead-card groundwork (lead pipeline revamp, build 1).
--
-- Adds fields to the lead card and NOTHING else. Nothing in this build
-- calculates from these columns, sends anything, or pays anyone. No trigger,
-- function, view, notification, policy or grant is added or changed.
--
-- AGENT PAYMENT FIELDS ARE INTENTIONAL GROUNDWORK. using_agent,
-- agent_payment_type and agent_payment_amount only RECORD how an outside
-- placement agent is to be paid. Troy plans to connect them to agent payouts
-- in a later build, once the agent contracts Esther is collecting are in.
-- Until that build lands, nothing reads them for money.
--
-- Before (read from live 2026-10-12, project ntkmjjfjlipdqxkykrtw):
--   * public.lead: 35 columns, 38 rows, RLS on, one policy (authenticated_all),
--     one trigger (trg_lead_updated -> set_updated_at), FKs payer_alias_id ->
--     payer_alias(id) and converted_resident_id -> resident(id).
--   * lead_source_check allowed: referral, website, agency, walk_in, APFM,
--     Caring.com, Caseworker, Family, Self, other. Live values in use:
--     referral (11), agency (2), website (1), null (24).
--
-- Changes:
--   1. New columns, all nullable or NOT NULL with a false default; no backfill.
--      target_facility_id, is_transition, transition_from, transition_to,
--      secondary_payer_alias_id, payer_notes, source_other, using_agent,
--      agent_payment_type, agent_payment_amount.
--      The PRIMARY payer stays on the existing payer_alias_id column.
--   2. lead_source_check is replaced by a strict SUPERSET of itself: every value
--      it allowed before is still allowed, plus the four new Source names the
--      lead form offers (MasterCare, Pearl's Placements, All About Seniors,
--      My Heart for Seniors (Judith)). "Other" keeps using the existing 'other'
--      value, with the typed name in source_other. No row is rewritten. Without
--      this the new Source options would be refused by the old CHECK.
--   3. New CHECKs: lead_transition_check, lead_agent_payment_type_check,
--      lead_agent_payment_amount_check, lead_agent_payment_requires_agent_check.
--
-- The allowed transition pairs and the Source list are mirrored in
-- src/lib/leadCardFields.js; src/lib/__tests__/leadCardFields.test.js fails
-- if the two drift.
--
-- Not touched: every existing column, the lead RLS policy, payer_alias rows,
-- billing_profile, recurringBillingRun, the activation wizard, assigned_agent.

alter table public.lead
  add column if not exists target_facility_id uuid
    references public.facility(id) on delete set null,
  add column if not exists is_transition boolean not null default false,
  add column if not exists transition_from text,
  add column if not exists transition_to text,
  add column if not exists secondary_payer_alias_id uuid
    references public.payer_alias(id) on delete set null,
  add column if not exists payer_notes text,
  add column if not exists source_other text,
  add column if not exists using_agent boolean not null default false,
  add column if not exists agent_payment_type text,
  add column if not exists agent_payment_amount numeric(12,2);

-- Source: superset of the old list (see change 2 above).
alter table public.lead drop constraint if exists lead_source_check;
alter table public.lead add constraint lead_source_check check (
  source is null or source = any (array[
    -- legacy values, unchanged
    'referral', 'website', 'agency', 'walk_in', 'APFM', 'Caring.com',
    'Caseworker', 'Family', 'Self', 'other',
    -- lead-card groundwork
    'MasterCare', 'Pearl''s Placements', 'All About Seniors',
    'My Heart for Seniors (Judith)'
  ]::text[])
);

-- Transition: off -> both ends null; on -> one of the four allowed pairs.
-- The explicit IS NOT NULL tests matter: a row comparison with a NULL member
-- evaluates to NULL, which a CHECK would let through.
alter table public.lead drop constraint if exists lead_transition_check;
alter table public.lead add constraint lead_transition_check check (
  (is_transition = false and transition_from is null and transition_to is null)
  or (
    is_transition = true
    and transition_from is not null
    and transition_to is not null
    and (transition_from, transition_to) in (
      ('Kaiser', 'ILS'),
      ('Kaiser', 'MasterCare'),
      ('Sutter', 'MasterCare'),
      ('Kaiser', 'Private Pay')
    )
  )
);

alter table public.lead drop constraint if exists lead_agent_payment_type_check;
alter table public.lead add constraint lead_agent_payment_type_check check (
  agent_payment_type is null or agent_payment_type in ('per_contract', 'other')
);

alter table public.lead drop constraint if exists lead_agent_payment_amount_check;
alter table public.lead add constraint lead_agent_payment_amount_check check (
  agent_payment_amount is null or agent_payment_amount >= 0
);

-- Agent payment type/amount only when an agent is used; amount only for 'other'.
-- "agent_payment_type is not null" is required: with a NULL type the bare
-- comparison is NULL, which a CHECK would let through (amount with no type).
alter table public.lead drop constraint if exists lead_agent_payment_requires_agent_check;
alter table public.lead add constraint lead_agent_payment_requires_agent_check check (
  (using_agent or (agent_payment_type is null and agent_payment_amount is null))
  and (
    agent_payment_amount is null
    or (agent_payment_type is not null and agent_payment_type = 'other')
  )
);

comment on column public.lead.target_facility_id is
  'Care home the placement team is aiming this lead at (lead-card groundwork). Informational only: does not create an assignment, reserve a bed or drive billing; placement is still Assignment -> Bed -> Room -> Facility.';
comment on column public.lead.is_transition is
  'True when the lead is moving between payers (lead-card groundwork). When false, transition_from and transition_to must be null (lead_transition_check). Informational only.';
comment on column public.lead.transition_from is
  'Payer the lead is transitioning FROM. Allowed pairs (from, to): (Kaiser, ILS), (Kaiser, MasterCare), (Sutter, MasterCare), (Kaiser, Private Pay). Mirrored in src/lib/leadCardFields.js. Informational only.';
comment on column public.lead.transition_to is
  'Payer the lead is transitioning TO. See transition_from for the allowed pairs. Informational only.';
comment on column public.lead.secondary_payer_alias_id is
  'Secondary payer (payer_alias) noted on the lead card. The primary payer stays on payer_alias_id. Informational only: never read by billing or the activation wizard.';
comment on column public.lead.payer_notes is
  'Free-text payer notes from the lead card. Informational only.';
comment on column public.lead.source_other is
  'Typed referral source name when lead.source = ''other''. Informational only.';
comment on column public.lead.using_agent is
  'True when an outside placement agent is involved. INTENTIONAL GROUNDWORK for agent payouts: recorded now, to be connected to agent payouts in a later build once agent contracts are collected. Nothing calculates or pays from this yet.';
comment on column public.lead.agent_payment_type is
  'How the outside agent is paid: per_contract or other. Only set when using_agent (lead_agent_payment_requires_agent_check). INTENTIONAL GROUNDWORK for agent payouts in a later build. Nothing calculates or pays from this yet.';
comment on column public.lead.agent_payment_amount is
  'Agreed agent payment amount, only when agent_payment_type = ''other'' (>= 0). INTENTIONAL GROUNDWORK for agent payouts in a later build. Nothing calculates or pays from this yet.';

-- ─────────────────────────────────────────────────────────────────────────────
-- ROLLBACK (manual; run only with the owner's OK, via a NEW migration file):
--
--   alter table public.lead drop constraint if exists lead_agent_payment_requires_agent_check;
--   alter table public.lead drop constraint if exists lead_agent_payment_amount_check;
--   alter table public.lead drop constraint if exists lead_agent_payment_type_check;
--   alter table public.lead drop constraint if exists lead_transition_check;
--   alter table public.lead
--     drop column if exists agent_payment_amount,
--     drop column if exists agent_payment_type,
--     drop column if exists using_agent,
--     drop column if exists source_other,
--     drop column if exists payer_notes,
--     drop column if exists secondary_payer_alias_id,
--     drop column if exists transition_to,
--     drop column if exists transition_from,
--     drop column if exists is_transition,
--     drop column if exists target_facility_id;
--   -- Restore the old Source list ONLY after checking no row uses a new value
--   -- (select source, count(*) from public.lead group by 1):
--   alter table public.lead drop constraint if exists lead_source_check;
--   alter table public.lead add constraint lead_source_check check (
--     source is null or source = any (array['referral','website','agency',
--     'walk_in','APFM','Caring.com','Caseworker','Family','Self','other']::text[]));
-- ─────────────────────────────────────────────────────────────────────────────
