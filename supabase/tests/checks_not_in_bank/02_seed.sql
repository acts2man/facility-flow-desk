-- One case per rule. Report window used by 03_checks.sql: 2026-10-01 .. 2026-12-30.
insert into facility values ('f0000000-0000-0000-0000-000000000001','LLC-A','#1 Home A'),('f0000000-0000-0000-0000-000000000002','LLC-B','#2 Home B');
insert into resident values
 ('a0000000-0000-0000-0000-000000000001','A','One'),('a0000000-0000-0000-0000-000000000002','B','Two'),
 ('a0000000-0000-0000-0000-000000000003','C','Three'),('a0000000-0000-0000-0000-000000000004','D','Four');
-- bank lines
insert into bank_transaction (id, llc_id, transaction_date, amount, direction, description) values
 ('b0000000-0000-0000-0000-000000000001','LLC-A','2026-10-05',100,'credit','MOBILE DEPOSIT'),      -- tied to case 1
 ('b0000000-0000-0000-0000-000000000003','LLC-A','2026-10-12',300,'credit','MOBILE DEPOSIT'),      -- case 3 single match
 ('b0000000-0000-0000-0000-000000000004','LLC-A','2026-10-20',400,'credit','MOBILE DEPOSIT'),      -- case 4 one deposit, two checks
 ('b0000000-0000-0000-0000-000000000005','LLC-A','2026-10-25',550,'credit','MOBILE DEPOSIT'),      -- case 5 combined 2-resident check
 ('b0000000-0000-0000-0000-000000000006','LLC-A','2026-11-02',700,'credit','MOBILE DEPOSIT'),      -- case 6 tied (real #7001)
 ('b0000000-0000-0000-0000-000000000007','LLC-B','2026-11-06',800,'credit','MOBILE DEPOSIT'),      -- case 7 wrong company
 ('b0000000-0000-0000-0000-000000000008','LLC-A','2026-11-10',900,'credit','ATM CHECK DEPOSIT'),   -- case 8 sum 400+500
 ('b0000000-0000-0000-0000-000000000016','LLC-A','2026-09-28',1600,'credit','MOBILE DEPOSIT'),     -- case 16 claimed by the older check
 ('b0000000-0000-0000-0000-000000000099','LLC-A','2026-12-20',1,'debit','FEED END');               -- feed through 12/20 for LLC-A
-- case 1: tied to a bank line -> not returned
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number, bank_transaction_id) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',100,'2026-10-04','1001','b0000000-0000-0000-0000-000000000001');
-- case 2: cash not deposited -> not returned
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number, cash_not_deposited) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',200,'2026-10-06','1002',true);
-- case 3: single same-amount deposit -> amount_match
insert into accounting_payment (llc_id, resident_id, facility_id, amount, payment_date, reference_number, attachment_urls) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001','f0000000-0000-0000-0000-000000000001',300,'2026-10-10','1003','{x}');
-- case 4: two $400 checks, one $400 deposit -> both shares_deposit
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',400,'2026-10-18','1004'),
 ('LLC-A','a0000000-0000-0000-0000-000000000002',400,'2026-10-19','2004');
-- case 5: one check #1005 for two residents in two check groups ($300 + $250) -> one row, $550, amount_match
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number, check_group_id) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',300,'2026-10-22','1005','c0000000-0000-0000-0000-000000000001'),
 ('LLC-A','a0000000-0000-0000-0000-000000000002',250,'2026-10-24','1005',null);
-- case 6: #7001 tied ($700); a different check mistyped as #7001 ($60, untied) must NOT be merged -> not_found alone
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number, bank_transaction_id, check_group_id) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',700,'2026-11-01','7001','b0000000-0000-0000-0000-000000000006',null),
 ('LLC-A','a0000000-0000-0000-0000-000000000003',60,'2026-11-01','7001',null,'c0000000-0000-0000-0000-000000000006');
-- case 7: LLC-A check, the only $800 deposit is a mobile deposit in LLC-B -> other_company
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000004',800,'2026-11-04','1007');
-- case 8: $400.01 + $499.99 = $900 ATM deposit -> deposited_with_others (both)
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',400.01,'2026-11-08','1008'),
 ('LLC-A','a0000000-0000-0000-0000-000000000002',499.99,'2026-11-08','2008');
-- case 9: electronic number -> electronic
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',1234,'2026-11-12','01-000000045828');
-- case 10: #1010 posted 60 days apart, different amounts -> both possible_double
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',1010,'2026-10-02','1010'),
 ('LLC-A','a0000000-0000-0000-0000-000000000001',1011,'2026-12-01','1010');
-- case 11: dated within 7 days of LLC-A's last bank day (12/20) -> too_recent
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',1100,'2026-12-18','1011');
-- case 12: nothing anywhere -> not_found
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',1200,'2026-11-15','1012');
-- case 13: soft-deleted and non-check rows are ignored
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number, is_soft_deleted) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',1300,'2026-11-15','1013',true);
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number, method) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',1301,'2026-11-15','1014','ach');
-- case 14: LLC-B check with nothing -> not_found, used by the company filter
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-B','a0000000-0000-0000-0000-000000000004',1400,'2026-11-20','1015');
-- case 16: a $1,600 check dated 9/20 (before the window) claims the 9/25 deposit first; the 10/03 $1,600 check
-- then shares that one deposit -> shares_deposit, and the older check is not returned (lookback works)
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',1600,'2026-09-20','1016'),
 ('LLC-A','a0000000-0000-0000-0000-000000000002',1600,'2026-10-03','2016');
-- review fixes ---------------------------------------------------------------------------------------------
insert into bank_transaction (id, llc_id, transaction_date, amount, direction, description) values
 ('b0000000-0000-0000-0000-000000000017','LLC-A','2026-11-20',1050,'credit','MOBILE DEPOSIT'),     -- case 17 rent+PNI
 ('b0000000-0000-0000-0000-000000000018','LLC-A','2026-11-22',1800,'credit','MOBILE DEPOSIT'),     -- case 18 bpm-tied
 ('b0000000-0000-0000-0000-000000000019','LLC-A','2026-11-24',1900,'credit','MOBILE DEPOSIT'),     -- case 19 coded deposit
 ('b0000000-0000-0000-0000-000000000020','LLC-B','2026-11-26',2000,'credit','KAISER TREATMENT REIMB'), -- case 20 not a check line
 ('b0000000-0000-0000-0000-000000000021','LLC-A','2026-12-01',1000,'credit','MOBILE DEPOSIT'),     -- case 21 four $500, one $1,000
 ('b0000000-0000-0000-0000-000000000022','LLC-A','2026-11-28',5001,'credit','MOBILE DEPOSIT');     -- case 22 tied
-- case 17: rent $1,000 + $50 resident funds on one check group -> one $1,050 check, amount_match, pni 50
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number, check_group_id) values
 ('LLC-A','a0000000-0000-0000-0000-000000000003',1000,'2026-11-18','1017','c0000000-0000-0000-0000-000000000017');
insert into pni_transaction (llc_id, resident_id, txn_type, amount, transaction_date, reference_number, check_group_id) values
 ('LLC-A','a0000000-0000-0000-0000-000000000003','deposit',50,'2026-11-18','1017','c0000000-0000-0000-0000-000000000017');
-- case 18: payment tied only through bank_payment_match -> not returned, and its deposit is not offered to others
insert into accounting_payment (id, llc_id, resident_id, amount, payment_date, reference_number) values
 ('d0000000-0000-0000-0000-000000000018','LLC-A','a0000000-0000-0000-0000-000000000001',1800,'2026-11-21','1018'),
 ('d0000000-0000-0000-0000-000000000118','LLC-A','a0000000-0000-0000-0000-000000000002',1800,'2026-11-21','2018');
insert into bank_payment_match (bank_transaction_id, payment_id) values ('b0000000-0000-0000-0000-000000000018','d0000000-0000-0000-0000-000000000018');
-- case 19: the only $1,900 deposit is already coded (transaction_allocation) -> not_found
insert into transaction_allocation (bank_transaction_id, amount) values ('b0000000-0000-0000-0000-000000000019',1900);
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',1900,'2026-11-23','1019');
-- case 20: "TREATMENT" contains "atm" but is not a check deposit -> not_found, not other_company
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',2000,'2026-11-25','1020');
-- case 21: four $500.50 checks, one $1,001 deposit -> exactly two deposited_with_others
update bank_transaction set amount = 1001 where id = 'b0000000-0000-0000-0000-000000000021';
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',500.5,'2026-11-29','1021'),
 ('LLC-A','a0000000-0000-0000-0000-000000000002',500.5,'2026-11-29','2021'),
 ('LLC-A','a0000000-0000-0000-0000-000000000003',500.5,'2026-11-30','3021'),
 ('LLC-A','a0000000-0000-0000-0000-000000000004',500.5,'2026-11-30','4021');
-- case 22: #5001 tied 11/27, and an untied #5001 three days later with no group -> the untied one is listed
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number, bank_transaction_id) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',5001,'2026-11-27','5001','b0000000-0000-0000-0000-000000000022');
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',5001,'2026-11-30','5001');
-- case 23: deposit 20 days BEFORE the CRM check date (posted late) -> amount_match
insert into bank_transaction (id, llc_id, transaction_date, amount, direction, description) values
 ('b0000000-0000-0000-0000-000000000023','LLC-A','2026-10-16',3023,'credit','MOBILE DEPOSIT'),
 ('b0000000-0000-0000-0000-000000000024','LLC-A','2026-11-10',1586.65,'credit','MOBILE DEPOSIT');
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000001',3023,'2026-11-05','1023');
-- case 24: check 1586.64, deposit 1586.65 same company -> near_amount
insert into accounting_payment (llc_id, resident_id, amount, payment_date, reference_number) values
 ('LLC-A','a0000000-0000-0000-0000-000000000002',1586.64,'2026-11-09','1024');
