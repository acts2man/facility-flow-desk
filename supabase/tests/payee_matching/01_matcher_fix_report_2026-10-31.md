# Payee matcher fix: before/after on live data (2026-10-31)

Output of `01_matcher_fix_rollback_report.sql`, run on the live project inside
`BEGIN … ROLLBACK`. Afterwards, live `find_payee_matches` and
`clean_direct_pay_memo` still had their original md5s
(`d7dc1142…`, `d896da2c…`), so nothing was committed.

Scope: every `bank_transaction` with `status = 'pending_coding'`, a debit, and
`payee_vendor_id IS NULL`, on all 15 LLCs. That is 3,450 rows (the same filter
as `run_payee_auto_match`'s scan, without its 5,000-row limit).

Buckets:
- **confident**: the scan would apply it.
- **blocked**: confident, but the vendor is intercompany, so the scan's
  `intercompany_vendor_blocked` guard refuses it.
- **review**: the user must pick a vendor.
- **unmatched**: no match.
- **excluded**: card / ATM / fee / returned item.

## Counts per LLC (before → after)

| LLC | rows | confident | review | unmatched | blocked | excluded | changed |
|---|---:|---|---|---|---|---|---:|
| LLC-0001 | 313 | 0 → 0 | 2 → 2 | 212 → 226 | 14 → 0 | 85 → 85 | 14 |
| LLC-0002 | 16 | 0 → 0 | 0 → 0 | 16 → 16 | 0 → 0 | 0 → 0 | 0 |
| LLC-0003 | 347 | 0 → 0 | 0 → 0 | 143 → 143 | 0 → 0 | 204 → 204 | 0 |
| LLC-0004 | 275 | 0 → 0 | 0 → 0 | 156 → 156 | 0 → 0 | 119 → 119 | 0 |
| LLC-0005 | 140 | 0 → 0 | 2 → 2 | 111 → 115 | 4 → 0 | 23 → 23 | 4 |
| LLC-0006 | 223 | 0 → 0 | 0 → 0 | 186 → 186 | 0 → 0 | 37 → 37 | 0 |
| LLC-0007 | 170 | 0 → 0 | 0 → 0 | 157 → 160 | 3 → 0 | 10 → 10 | 3 |
| LLC-0008 | 188 | 0 → 0 | 0 → 0 | 147 → 185 | 41 → 3 | 0 → 0 | 38 |
| LLC-0009 | 145 | 0 → 0 | 0 → 0 | 127 → 127 | 0 → 0 | 18 → 18 | 0 |
| LLC-0010 | 241 | 0 → 0 | 0 → 0 | 190 → 190 | 0 → 0 | 51 → 51 | 0 |
| LLC-0011 | 204 | 0 → 0 | 0 → 0 | 69 → 69 | 0 → 0 | 135 → 135 | 0 |
| LLC-0012 | 320 | 0 → 0 | 2 → 2 | 266 → 266 | 0 → 0 | 52 → 52 | 0 |
| LLC-0013 | 785 | 132 → 136 | 137 → 130 | 361 → 364 | 155 → 155 | 0 → 0 | 12 |
| LLC-0014 | 61 | 0 → 1 | 1 → 0 | 57 → 57 | 0 → 0 | 3 → 3 | 1 |
| LLC-0015 | 22 | 0 → 0 | 0 → 0 | 19 → 19 | 0 → 0 | 3 → 3 | 0 |
| **Total** | **3,450** | **132 → 137** | **144 → 136** | **2,217 → 2,279** | **217 → 158** | **740 → 740** | **72** |

**None of the 132 rows that are confident today changes.** Every changed row
was blocked, needs review, or (in one case) a false review before the fix.

## Every row whose result changes (72)

### A. Blocked → unmatched: the account holder's own LLC name matched its own intercompany vendor (17 rows; restored own-LLC strip + intercompany exclusion)

| LLC | dates | amount | description | old | new |
|---|---|---:|---|---|---|
| LLC-0001 | 01-15, 02-18, 03-17, 04-15, 05-15, 06-16, 07-15, 08-17, 09-15, 10-15 (10 rows) | 1,955.07 | `BUSINESS TO BUSINESS ACH IPFS866-412-2569 IPFSPMTCAB 251346 ABOUNDING PEACE LLC` | blocked: Abounding Peace LLC (name_fuzzy) | unmatched |
| LLC-0001 | 02-03, 04-01, 06-02 (84.76); 08-03 (86.96) | | `REPUBLICSERVICES RSIBILLPAY <date> 309220048116 ABOUNDING PEACE LLC` | blocked: Abounding Peace LLC (name_fuzzy) | unmatched |
| LLC-0007 | 09-11 (3,356.00 and 10.00) | | `BUSINESS TO BUSINESS ACH INTUIT PYMT SOLN INTUITPMTS 260911 524771064243169 LEGACY SENIOR CARE` | blocked: Legacy Senior Care (name_fuzzy) | unmatched |
| LLC-0007 | 01-09 | 572.04 | `BUSINESS TO BUSINESS ACH IPFS866-412-2569 IPFSPMTCAB 243402 LEGACY SENIOR CARE LLC` | blocked: Legacy Senior Care (name_fuzzy) | unmatched |

### B. Blocked → unmatched: Chase "IND NAME:" (our own name) matched an intercompany vendor (38 rows, LLC-0008; Chase ORIG CO NAME cleaning)

| dates | amounts | description (new cleaned memo) | old | new |
|---|---|---|---|---|
| 2026: 01-12 ×3, 02-09 ×2, 02-11, 03-11 ×2, 03-12, 04-09 ×2, 04-13, 05-11 ×2, 05-13, 06-08 ×2, 06-11, 07-10 ×2, 07-13, 08-10 ×2, 08-13, 09-09 ×2, 09-14, 10-09 ×2, 10-13 (30 rows) | 154.42 – 267.79 | `ORIG CO NAME:CITY OF SACRAMEN … IND NAME:LOVE AND SERENITY [LLC] …` → memo `CITY OF SACRAMEN` | blocked: Love and Serenity (name_fuzzy) | unmatched |
| 2026: 02-02, 03-03, 03-31, 05-01, 06-02, 07-01, 07-31, 09-01 (8 rows) | 586.04 | `ORIG CO NAME:IPFS866-412-2569 … IND NAME:LOVE AND SERENITY LLC …` → memo `IPFS866-412-2569` | blocked: Love and Serenity (name_fuzzy) | unmatched |

### C. False ACH tail from a non-recipient number (17 rows; recipient-tail-only fix)

| LLC | date | amount | description | old | new |
|---|---|---:|---|---|---|
| LLC-0005 | 08-20 | 1,830.50 | `WF Direct Pay-Payment- Zak Leach - MC paid into wrong act 1686 -Tran ID DPAAATHQDR` | blocked: Golden Residence Senior Care LLC (1686 in memo) | unmatched |
| LLC-0005 | 08-20 | 2,114.50 | `WF Direct Pay-Payment- Zak Leach - MC paid into wrong act 1686 -Tran ID DPAAATHXUM` | blocked: Golden Residence Senior Care LLC | unmatched |
| LLC-0005 | 08-20 | 572.13 | `WF Direct Pay-Payment- Zak Leach - MC Paid into wrong bank act 1686 -Tran ID DPAAATHKYW` | blocked: Golden Residence Senior Care LLC | unmatched |
| LLC-0005 | 08-21 | 5,000.00 | `WF Direct Pay-Payment- Zak Leach - MC Paid into wrong bank act 1686 -Tran ID DPAAATKWWR` | blocked: Golden Residence Senior Care LLC | unmatched |
| LLC-0013 | 01-12 | 100,000.00 | `Online Transfer to CHK ...3817 transaction#: 27654083557 01/12` | blocked: Love and Serenity (3557 from the transaction#) | unmatched (no vendor has 3817) |
| LLC-0013 | 05-05 | 60,000.00 | `Online Transfer to CHK ...3825 transaction#: 29099101333 05/05` | blocked: Abounding Love LLC (1333 from the transaction#) | unmatched (no vendor has 3825) |
| LLC-0013 | 06-05 | 5,000.00 | `Online ACH Payment 11222423508 To PeacefulLivingSeniorCare (_######2978)` | review: Mike Her \| Peaceful Living Senior Care | blocked: Peaceful Living Senior Care |
| LLC-0013 | 07-08 | 3,887.57 | `Online Transfer to CHK ...3557 transaction#: 29932538350 07/08` | review: Love and Serenity \| Siteri Senitirau | blocked: Love and Serenity |
| LLC-0013 | 04-02 | 2,500.00 | `Basic Online Payroll Payment 11211652881 to #######5124` | review: Alyssa Kerswell \| Sumerlin Guest Home | **confident: Alyssa Kerswell** |
| LLC-0013 | 06-17 | 2,000.00 | `Basic Online Payroll Payment 11219952978 to #####3277` | review: Julie Nonu \| Peaceful Living Senior Care | **confident: Julie Nonu** |
| LLC-0013 | 07-08 | 4,343.36 | `Basic Online Payroll Payment 11227058350 to ########2367` | review: Share The Care \| Siteri Senitirau | **confident: Share The Care** |
| LLC-0013 | 08-31 | 4,343.36 | `Basic Online Payroll Payment 11234475072 to ########2367` | review: 7117 Main LLC \| Share The Care | **confident: Share The Care** |
| LLC-0013 | 03-18 | 4,142.40 | `Online ACH Payment 11211581620 To GoldenLegacySeniorCare (_######7898)` | review: Esther Tabua \| Golden Legacy Senior Care \| Sitiveni Sorokacika | review: Esther Tabua \| Golden Legacy Senior Care |
| LLC-0013 | 06-10 | 4,142.40 | `Online ACH Payment 11222924996 To GoldenLegacySeniorCare (_######7898)` | review: Esther Tabua \| Golden Legacy Senior Care \| Loving Legacy Senior Living | review: Esther Tabua \| Golden Legacy Senior Care |
| LLC-0013 | 08-13 | 4,800.00 | `Online ACH Payment 11232331620 To GoldenLegacySeniorCare (_######7898)` | review: Esther Tabua \| Golden Legacy Senior Care \| Sitiveni Sorokacika | review: Esther Tabua \| Golden Legacy Senior Care |
| LLC-0013 | 10-02 | 900.00 | `Zelle payment to Jose Resendiz 31065873000` | review: Javier Castro Jr \| Sakeasi Busele | unmatched |
| LLC-0014 | 08-04 | 3,000.00 | `Basic Online Payroll Payment 11226271418 to ########6222` | review: Jose Aranda \| Lush Care - Riverhaven | **confident: Jose Aranda** |

The rows marked **confident** (5) would be applied by the next non-dry-run
scan. In each, the new payee was already one of the old candidates, and the
candidate that drops out came from the payment-ID digits.
