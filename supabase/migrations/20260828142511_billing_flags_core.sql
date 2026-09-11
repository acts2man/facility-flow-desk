-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Billing flags: mirrors health_flag pattern, but grouped + supports derived (system-owned) flags.

CREATE TABLE IF NOT EXISTS billing_flag_group (
  key          text PRIMARY KEY,
  label        text NOT NULL,
  select_mode  text NOT NULL DEFAULT 'multi' CHECK (select_mode IN ('single','multi')),
  is_system    boolean NOT NULL DEFAULT false,
  sort_order   integer NOT NULL DEFAULT 100,
  created_at   timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS billing_flag (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  group_key        text NOT NULL DEFAULT 'custom' REFERENCES billing_flag_group(key),
  color            text NOT NULL DEFAULT 'slate',
  description      text,
  is_derived       boolean NOT NULL DEFAULT false,
  derived_rule_key text UNIQUE,
  is_active        boolean NOT NULL DEFAULT true,
  sort_order       integer NOT NULL DEFAULT 100,
  created_at       timestamptz DEFAULT now(),
  updated_at       timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS billing_flag_name_uq ON billing_flag (lower(name));

CREATE TABLE IF NOT EXISTS resident_billing_flag (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resident_id        uuid NOT NULL REFERENCES resident(id) ON DELETE CASCADE,
  billing_flag_id    uuid NOT NULL REFERENCES billing_flag(id) ON DELETE CASCADE,
  billing_flag_name  text,
  group_key          text,
  source             text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','derived')),
  billing_profile_id uuid REFERENCES billing_profile(id) ON DELETE SET NULL,
  note               text,
  created_by         text,
  created_at         timestamptz DEFAULT now(),
  updated_at         timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS resident_billing_flag_uq
  ON resident_billing_flag (resident_id, billing_flag_id);
CREATE INDEX IF NOT EXISTS resident_billing_flag_resident_idx
  ON resident_billing_flag (resident_id);
CREATE INDEX IF NOT EXISTS resident_billing_flag_source_idx
  ON resident_billing_flag (source);

ALTER TABLE billing_flag_group      ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_flag            ENABLE ROW LEVEL SECURITY;
ALTER TABLE resident_billing_flag   ENABLE ROW LEVEL SECURITY;

CREATE POLICY authenticated_all ON billing_flag_group    FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY authenticated_all ON billing_flag          FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY authenticated_all ON resident_billing_flag FOR ALL TO authenticated USING (true) WITH CHECK (true);

INSERT INTO billing_flag_group (key, label, select_mode, is_system, sort_order) VALUES
  ('payment_method', 'Payment Method', 'single', false, 10),
  ('payment_timing', 'Payment Timing', 'single', false, 20),
  ('who_pays',       'Who Pays',       'multi',  false, 30),
  ('income_status',  'Income Status',  'single', true,  40),
  ('watch',          'Watch',          'multi',  false, 50),
  ('custom',         'Custom',         'multi',  false, 90)
ON CONFLICT (key) DO NOTHING;

INSERT INTO billing_flag (name, group_key, color, is_derived, derived_rule_key, sort_order) VALUES
  -- Payment Method (manual)
  ('Autopay ACH',            'payment_method', 'emerald', true,  'autopay_ach', 10),
  ('Autopay CC',             'payment_method', 'emerald', true,  'autopay_cc',  11),
  ('Pay Link CC',            'payment_method', 'teal',    false, NULL, 12),
  ('Pay Link ACH',           'payment_method', 'teal',    false, NULL, 13),
  ('Check Mailed',           'payment_method', 'blue',    false, NULL, 14),
  ('Check Dropped Off',      'payment_method', 'blue',    false, NULL, 15),
  ('Money Order',            'payment_method', 'blue',    false, NULL, 16),
  ('Cashier''s Check',       'payment_method', 'blue',    false, NULL, 17),
  ('Cash',                   'payment_method', 'blue',    false, NULL, 18),
  ('Phone Payment',          'payment_method', 'blue',    false, NULL, 19),
  ('CEPS Remits',            'payment_method', 'purple',  false, NULL, 20),
  ('Payer Remits',           'payment_method', 'slate',   false, NULL, 21),
  ('Method Unknown',         'payment_method', 'amber',   false, NULL, 22),
  -- Payment Timing (manual)
  ('Due 1st',                'payment_timing', 'slate', false, NULL, 10),
  ('1st Week',               'payment_timing', 'slate', false, NULL, 11),
  ('By 10th',                'payment_timing', 'slate', false, NULL, 12),
  ('By 15th',                'payment_timing', 'slate', false, NULL, 13),
  ('2nd Week',               'payment_timing', 'slate', false, NULL, 14),
  ('End of Month',           'payment_timing', 'slate', false, NULL, 15),
  ('On Due Date',            'payment_timing', 'slate', false, NULL, 16),
  ('Timing Varies',          'payment_timing', 'slate', false, NULL, 17),
  -- Who Pays
  ('CEPS',                   'who_pays', 'purple', true,  'ceps', 10),
  ('Rep Payee',              'who_pays', 'purple', false, NULL, 11),
  ('Conserved',              'who_pays', 'purple', false, NULL, 12),
  ('County (El Dorado)',     'who_pays', 'blue',   false, NULL, 13),
  ('County (DAAS)',          'who_pays', 'blue',   false, NULL, 14),
  ('Third-Party Org',        'who_pays', 'blue',   false, NULL, 15),
  ('Family Member',          'who_pays', 'blue',   false, NULL, 16),
  ('Self',                   'who_pays', 'slate',  false, NULL, 17),
  -- Income Status (all derived, read-only)
  ('No Income Yet',          'income_status', 'red',     true, 'income_none',        10),
  ('Income In Process',      'income_status', 'orange',  true, 'income_in_process',  11),
  ('CEPS Pending',           'income_status', 'purple',  true, 'income_ceps_pending',12),
  ('Income Established',     'income_status', 'green',   true, 'income_established', 13),
  -- Watch
  ('Needs Chasing',          'watch', 'amber', false, NULL, 10),
  ('Refuses to Pay',         'watch', 'red',   false, NULL, 11),
  ('Past Due',               'watch', 'red',   false, NULL, 12),
  ('No Late Fee',            'watch', 'slate', false, NULL, 13),
  ('Audit Accounting Acct',  'watch', 'amber', false, NULL, 14),
  ('Rate Exception',         'watch', 'amber', true,  'rate_exception', 15),
  ('Charity / Subsidy',      'watch', 'slate', true,  'charity', 16),
  ('Resident Out of Facility','watch','blue',  true,  'out_of_facility', 17)
ON CONFLICT (lower(name)) DO NOTHING;
