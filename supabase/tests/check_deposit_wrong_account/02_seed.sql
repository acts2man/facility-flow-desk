-- People: an accountant, the depositor (office manager), the operations-token holder (an executive), an auditor exec.
insert into public.user_profile (id, email, is_active, created_at) values
 ('00000000-0000-0000-0000-0000000000a1', 'acct@x', true, '2026-01-01'),
 ('00000000-0000-0000-0000-0000000000a2', 'om@x', true, '2026-01-02'),
 ('00000000-0000-0000-0000-0000000000a3', 'ops@x', true, '2026-01-03'),
 ('00000000-0000-0000-0000-0000000000a4', 'exec@x', true, '2026-01-01');
insert into public.functional_assignment values
 ('acct@x', 'accounting_manager', '[]'), ('om@x', 'office_manager', '[]'),
 ('ops@x', 'executive_director', '["operations"]'), ('exec@x', 'executive_director', '[]');
insert into public.llc values ('LLC-A', 'Alpha Care LLC'), ('LLC-B', 'Beta Lane LLC'), ('LLC-C', 'Gamma LLC');
insert into public.bank_account (id, llc_id, last_four, bank_name) values
 ('00000000-0000-0000-0000-0000000000b1', 'LLC-A', '7959', 'Wells Fargo'),
 ('00000000-0000-0000-0000-0000000000b2', 'LLC-B', '9090', 'Wells Fargo'),
 ('00000000-0000-0000-0000-0000000000b3', 'LLC-C', '1111', 'Chase'),
 ('00000000-0000-0000-0000-0000000000b4', 'LLC-C', '2222', 'Chase');
insert into public.intercompany_reason (label) values ('Internal deposit error (our mistake)');
insert into public.resident values ('00000000-0000-0000-0000-0000000000c1', 'Pat', 'Doe');
insert into storage.objects (bucket_id, name, owner)
select 'check-deposit-receipts', 'x', null where false;
