-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Income establishment: pathways + steps as DATA, editable in the UI.

CREATE TABLE IF NOT EXISTS income_pathway (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         text UNIQUE NOT NULL,
  name        text NOT NULL,
  description text,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 100,
  created_at  timestamptz DEFAULT now(),
  updated_at  timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS income_pathway_step (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pathway_id    uuid NOT NULL REFERENCES income_pathway(id) ON DELETE CASCADE,
  step_number   integer NOT NULL,
  name          text NOT NULL,
  owner_role    text NOT NULL DEFAULT 'rsc',
  instructions  text,
  expected_days integer,
  is_wait_step  boolean NOT NULL DEFAULT false,
  is_required   boolean NOT NULL DEFAULT true,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz DEFAULT now(),
  updated_at    timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS income_pathway_step_uq
  ON income_pathway_step (pathway_id, step_number);

CREATE TABLE IF NOT EXISTS resident_income_pathway (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resident_id  uuid NOT NULL REFERENCES resident(id) ON DELETE CASCADE,
  pathway_id   uuid NOT NULL REFERENCES income_pathway(id),
  status       text NOT NULL DEFAULT 'in_progress'
               CHECK (status IN ('in_progress','complete','abandoned','on_hold')),
  started_at   timestamptz DEFAULT now(),
  started_by   text,
  completed_at timestamptz,
  outcome      text,
  notes        text,
  created_at   timestamptz DEFAULT now(),
  updated_at   timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS resident_income_pathway_resident_idx
  ON resident_income_pathway (resident_id);
CREATE UNIQUE INDEX IF NOT EXISTS resident_income_pathway_active_uq
  ON resident_income_pathway (resident_id, pathway_id) WHERE status = 'in_progress';

CREATE TABLE IF NOT EXISTS resident_income_step (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resident_income_pathway_id uuid NOT NULL REFERENCES resident_income_pathway(id) ON DELETE CASCADE,
  pathway_step_id            uuid REFERENCES income_pathway_step(id) ON DELETE SET NULL,
  step_number                integer NOT NULL,
  name                       text NOT NULL,
  owner_role                 text,
  instructions               text,
  expected_days              integer,
  is_wait_step               boolean NOT NULL DEFAULT false,
  status                     text NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending','in_progress','complete','skipped','blocked')),
  due_date                   date,
  completed_at               timestamptz,
  completed_by               text,
  notes                      text,
  created_at                 timestamptz DEFAULT now(),
  updated_at                 timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS resident_income_step_pathway_idx
  ON resident_income_step (resident_income_pathway_id);
CREATE INDEX IF NOT EXISTS resident_income_step_due_idx
  ON resident_income_step (due_date) WHERE status IN ('pending','in_progress');

ALTER TABLE income_pathway          ENABLE ROW LEVEL SECURITY;
ALTER TABLE income_pathway_step     ENABLE ROW LEVEL SECURITY;
ALTER TABLE resident_income_pathway ENABLE ROW LEVEL SECURITY;
ALTER TABLE resident_income_step    ENABLE ROW LEVEL SECURITY;

CREATE POLICY authenticated_all ON income_pathway          FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY authenticated_all ON income_pathway_step     FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY authenticated_all ON resident_income_pathway FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY authenticated_all ON resident_income_step    FOR ALL TO authenticated USING (true) WITH CHECK (true);

INSERT INTO income_pathway (key, name, description, sort_order) VALUES
  ('ceps_payee', 'CEPS Payee Setup', 'Set resident up with CEPS as representative payee.', 10),
  ('ssi_application', 'SSI Application', 'Apply for SSI for a resident with no current income.', 20),
  ('rep_payee_other', 'Other Rep Payee / Fiduciary', 'Set up a non-CEPS payee, fiduciary, or conservator.', 30),
  ('no_income', 'No Income / Permanent Subsidy', 'Resident has no income and none is being pursued.', 40)
ON CONFLICT (key) DO NOTHING;

INSERT INTO income_pathway_step (pathway_id, step_number, name, owner_role, expected_days, is_wait_step, instructions)
SELECT p.id, s.n, s.nm, s.role, s.days, s.wait, s.instr
FROM income_pathway p
JOIN (VALUES
  (1, 'Confirm resident has income to assign', 'rsc', NULL, false, 'Verify SSI/SSDI/pension/VA income exists. If none, start the SSI Application pathway first.'),
  (2, 'Resident signs the 5 signature pages',  'resident', NULL, false, 'Resident must personally sign all five pages.'),
  (3, 'Complete remainder of CEPS packet',     'rsc', NULL, false, 'Fill out the balance of the packet.'),
  (4, 'Send packet to CEPS',                   'rsc', NULL, false, 'Submit the completed packet. Record the date sent.'),
  (5, 'CEPS processing',                       'ceps', 90, true, 'Approximately 90 days. Follow-up date is set automatically when step 4 completes.'),
  (6, 'Confirm setup complete + first remittance received', 'accountant', NULL, false, 'Verify CEPS account is live and the first payment has arrived. Update the billing contact to the CEPS mailbox.')
) AS s(n, nm, role, days, wait, instr) ON true
WHERE p.key = 'ceps_payee'
  AND NOT EXISTS (SELECT 1 FROM income_pathway_step x WHERE x.pathway_id = p.id);

INSERT INTO income_pathway_step (pathway_id, step_number, name, owner_role, expected_days, is_wait_step, instructions)
SELECT p.id, s.n, s.nm, s.role, s.days, s.wait, s.instr
FROM income_pathway p
JOIN (VALUES
  (1, 'Screen for eligibility',                'rsc', NULL, false, 'Age/disability, income, and resource limits. DRAFT - confirm with Troy.'),
  (2, 'Gather documents',                      'rsc', NULL, false, 'ID, SSN card, proof of residence, medical records. DRAFT - confirm with Troy.'),
  (3, 'Book SSA appointment or start online application', 'rsc', NULL, false, 'DRAFT - confirm with Troy.'),
  (4, 'Application submitted - record claim number', 'rsc', NULL, false, 'DRAFT - confirm with Troy.'),
  (5, 'SSA processing',                        'ssa', 120, true, 'Follow-up date set automatically. DRAFT - confirm timeline with Troy.'),
  (6, 'Decision received (approved or denied)','rsc', NULL, false, 'DRAFT - confirm with Troy.'),
  (7, 'If denied - appeal',                    'rsc', NULL, false, 'Skip if approved. DRAFT - confirm with Troy.'),
  (8, 'Award letter on file, amount recorded', 'accountant', NULL, false, 'DRAFT - confirm with Troy.'),
  (9, 'Hand off to CEPS Payee pathway if applicable', 'rsc', NULL, false, 'DRAFT - confirm with Troy.')
) AS s(n, nm, role, days, wait, instr) ON true
WHERE p.key = 'ssi_application'
  AND NOT EXISTS (SELECT 1 FROM income_pathway_step x WHERE x.pathway_id = p.id);
