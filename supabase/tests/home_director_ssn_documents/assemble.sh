#!/usr/bin/env bash
# Builds the live proof for 20261211133000_can_access_ssn_add_home_director.sql as
# SHORT batches, one login group each. Every batch is
#   begin;
#     <measure every seat against LIVE's current _can_access_ssn()>
#     <the migration's own CREATE OR REPLACE>
#     <measure every seat again>
#     <DO block that RAISEs the before/after report>
#   rollback;
# The report is raised as an exception, so the transaction aborts and nothing
# persists even if the rollback line is never reached. No row is inserted,
# updated or deleted; no PIN row is read, set or reset (every PIN probe uses a
# deliberately wrong PIN and only the gate's answer is kept); the only DDL is one
# temp table and the migration's own CREATE OR REPLACE, both inside the
# rolled-back transaction.
#
# Seats are named by ROLE and user id only - no personal names, no e-mail
# addresses are written into this proof.
#
# Usage: bash assemble.sh <outdir>
#   -> <outdir>/group_{ssn_seats,docs_seats,non_seats}.sql
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$(ls "$here"/../../migrations/*_can_access_ssn_add_home_director.sql)"
out="${1:?outdir}"; mkdir -p "$out"
# the function body only: drop comment lines and the notify line
body="$(grep -v '^[[:space:]]*--' "$mig" | grep -vE '^[[:space:]]*notify\b')"

emit() { # $1 = group name, $2 = VALUES list of (label, uid)
  cat > "$out/group_$1.sql" <<SQL
begin;

create temp table proof_seat (label text, uid uuid);  -- rolled back with the transaction
insert into proof_seat (label, uid) values $2;

create temp table proof_obs (phase text, label text, line text);  -- rolled back with the transaction

-- ---------------------------------------------------------------- BEFORE ----
do \$probe\$
declare
  r record; ssc uuid; chm uuid; w9 uuid; ach uuid; rach uuid; res_id uuid;
  g text; types text; xchk text;
begin
  select id, resident_id into ssc, res_id from resident_document where document_type = 'social_security_card' limit 1;
  select id into chm from resident_document where document_type = 'cheema_packet' limit 1;
  select id into w9  from staff_sensitive_document where doc_type = 'w9'  limit 1;
  select id into ach from staff_sensitive_document where doc_type = 'ach' limit 1;
  select id into rach from resident_document where document_type = 'ach_cc_form' limit 1;
  for r in select * from proof_seat order by label loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.uid, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    begin g := case when public._can_access_ssn() then 'YES' else 'no ' end;
      exception when others then g := 'EXC ' || sqlstate; end;
    begin types := (select string_agg(t || '=' || case when public.can_open_pin_locked_doc(t) then 'YES' else 'no' end, '  ')
                      from unnest(array['social_security_card','cheema_packet','w9','ach','ach_cc_form']) t);
      exception when others then types := 'EXC ' || sqlstate; end;
    -- definer-context cross-check of the SSN gate: verify_ssn_pin is SECURITY
    -- DEFINER and gated on _can_access_ssn() alone. The PIN is deliberately
    -- wrong, so nobody unlocks anything; only the refusal reason is kept.
    begin xchk := coalesce(public.verify_ssn_pin('999999', res_id, ssc, null)->>'error', 'OPEN');
      exception when others then xchk := 'EXC ' || sqlstate; end;
    execute 'reset role';
    insert into proof_obs values ('BEFORE', r.label,
      '_can_access_ssn=' || g || ' | ' || types || ' | verify_ssn_pin(wrong PIN)=' || xchk);
  end loop;
end \$probe\$;

-- ------------------------------------- the migration under test (rolled back) --
$body

-- ----------------------------------------------------------------- AFTER ----
do \$probe\$
declare
  r record; ssc uuid; chm uuid; w9 uuid; ach uuid; rach uuid; res_id uuid;
  g text; types text; xchk text; rep text := '';
begin
  select id, resident_id into ssc, res_id from resident_document where document_type = 'social_security_card' limit 1;
  select id into chm from resident_document where document_type = 'cheema_packet' limit 1;
  select id into w9  from staff_sensitive_document where doc_type = 'w9'  limit 1;
  select id into ach from staff_sensitive_document where doc_type = 'ach' limit 1;
  select id into rach from resident_document where document_type = 'ach_cc_form' limit 1;
  for r in select * from proof_seat order by label loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.uid, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    begin g := case when public._can_access_ssn() then 'YES' else 'no ' end;
      exception when others then g := 'EXC ' || sqlstate; end;
    begin types := (select string_agg(t || '=' || case when public.can_open_pin_locked_doc(t) then 'YES' else 'no' end, '  ')
                      from unnest(array['social_security_card','cheema_packet','w9','ach','ach_cc_form']) t);
      exception when others then types := 'EXC ' || sqlstate; end;
    begin xchk := coalesce(public.verify_ssn_pin('999999', res_id, ssc, null)->>'error', 'OPEN');
      exception when others then xchk := 'EXC ' || sqlstate; end;
    execute 'reset role';
    insert into proof_obs values ('AFTER', r.label,
      '_can_access_ssn=' || g || ' | ' || types || ' | verify_ssn_pin(wrong PIN)=' || xchk);
  end loop;

  rep := rep || E'\n  probe documents found: SSCard=' || (ssc is not null)::text
      || ' Cheema=' || (chm is not null)::text || ' StaffW9=' || (w9 is not null)::text
      || ' StaffACH=' || (ach is not null)::text || ' ResidentACHCC=' || (rach is not null)::text;
  for r in select label, phase, line from proof_obs order by label, phase desc loop
    rep := rep || E'\n' || rpad(r.label, 26) || ' ' || r.phase || '  ' || r.line;
  end loop;
  raise exception E'PROOF REPORT group=$1 (rolled back)%', rep;
end \$probe\$;

rollback;
SQL
}

emit ssn_seats "
  ('home_director',        '56e8c703-491b-4d22-98b5-cb982d92dd1a'),
  ('compliance_manager 1', '89ee67c1-c54a-499b-856b-17b54e37dea9'),
  ('compliance_manager 2', '00e331ef-95d2-4d7a-bed9-96900b569ccf')"

emit docs_seats "
  ('resident_svcs_coord',  '2d118e7e-a3c5-43d1-930e-699a13c570e0'),
  ('office_manager',       '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de'),
  ('executive_director 1', 'd3010beb-6d93-410c-a540-d596848d8e50'),
  ('executive_director 2', '1648296e-5654-48ce-b713-6ebe983aa84a'),
  ('executive_director 3', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  ('app_manager',          '41e48971-5109-4b7f-b81c-02177f6cf06a'),
  ('accounting_manager',   '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0')"

emit non_seats "
  ('placement_agent 1',    'cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b'),
  ('placement_agent 2',    '56359539-a9af-4918-92ba-e794e1e776f8'),
  ('home_admin',           '06e47972-6378-461c-8706-4d1204a95267'),
  ('home_overseer 1',      'bfbe687a-fc4e-4089-a85c-ed788e33f0f2'),
  ('home_overseer 2',      'afda7cd9-f4ac-4a54-9bdd-754637a61da6'),
  ('caregiver',            '0591e9bb-18d4-41e9-857d-5457b8c0260f')"
