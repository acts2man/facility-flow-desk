-- Team Hub: "Accountant" category + SOP "How to complete the ASC CalAIM invoice".
-- Content only (two kb rows). Source: A Senior Connection "Invoicing Instructions and Conditions" (updated 07-31-26)
-- and the blank "CalAIM Invoice Template". Read access follows the existing kb_category / kb_article policies;
-- the category is limited to the accounting seats and the executive tier (executives and home directors see all
-- categories through kb_category_visible). Idempotent: re-running changes nothing.

insert into public.kb_category (name, slug, description, sort_order, visible_roles) values
  ('Accountant', 'accountant', 'Step-by-step procedures for the accounting team.', 4,
   array['accounting_manager','executive_director','app_manager','office_manager'])
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select
  c.id,
  'How to complete the ASC CalAIM invoice',
  'how-to-complete-the-asc-calaim-invoice',
  $md$# How to complete the ASC CalAIM invoice

**Applies to:** the **ASC CalAIM** payer alias (A Senior Connection). Build the invoice in the CRM under **Documents > Document Generators > Accounting > ASC CalAIM Invoice**.

**One member and one billing period per invoice.** Never list two billing periods on one invoice.

## Before you start
You need the two documents ASC sends for the member:
- **CalAIM Authorization Summary** (Managed Medi-Cal Provider, service name, authorized dates and units)
- **CalAIM Billing Summary** (the billing period dates and the count/units to bill)

## Section 1a: Billing Provider
Fill in the home that houses the member: Tax ID (TIN), email, organization name (the LLC), DBA if any, address, city, state, ZIP and phone. Picking the resident in the CRM fills what it can; check each box.

## Section 2: Member
Last name, first name, date of birth, and the **RCFE address** where the member lives (the home's address). State is CA.

## Section 3: Service and billing
- **Managed Medi-Cal Provider:** copy it from the CalAIM Authorization Summary.
- **Service start and end dates:** must **exactly match** the CalAIM Billing Summary. Dates that are slightly off are rejected.
- **Service name:** from the CalAIM Authorization Summary.
- **Diagnosis code and Modifier(s):** leave as **n/a**.
- **Count (units) and Cost:** from the Billing Summary. **Charge amount = count x cost** (example: 180 units x $32 = $5,760.00). The CRM calculates it.
- **Credits** go on their own line below the billing period, as a negative amount.
- **Proration** (member moves, leaves or is hospitalized): email accounting@aseniorconnection.com for instructions before billing.
- Any error in this section gets the **whole invoice** returned.

## Section 4: Administrative
- **Invoice date** and a **unique invoice number**. Suggested pattern: member initials + period start, e.g. **JD-02232026**. Repeated or non-unique numbers can get invoices rejected.
- Invoice due date is not needed.
- **ASC staff who authorized approval:** the ASC staff member who assigned the member to our home.

## Send it
1. Print / Save as **PDF** from the CRM. Name the file with the invoice number. **One invoice per PDF.**
2. New email to **accounting@aseniorconnection.com**, PDF attached, **one invoice per email**. Subject: member initials and period, e.g. `JD 2/23/26-3/24/26`.
3. Expect an acknowledgement in **3-5 business days**. If none arrives, follow up.

## When to send
- Within **7 days after the end date** of the billing period.
- **Never** invoice a period that has not ended or has not been authorized yet; it is rejected.
- If the end date changes (move, discharge, hospital), ask ASC Accounting how to prorate first.

## Why ASC returns invoices
More than one invoice in a PDF or email, more than one attachment, missing or wrong information, billing too far ahead, or billing an unauthorized period. **A returned invoice is not considered received, and ASC will not chase us for the corrected one.** Resend it yourself.

## Payment
- Paid by **check, mailed to the address in Section 1a**, about **30-45 days after the service end date** (example: period ending 4/30/26, check around 5/30 to 6/14/26). It can be earlier if the insurance plan pays ASC sooner and later if the plan delays.
- Payment is made **after** services are delivered, and is not guaranteed: the member must stay enrolled and eligible, authorization must stay active, and the member must be living in the home (not in a hospital, SNF or ER). ASC may hold payment until the plan pays.
- If the authorized dates and units do not line up (for example extended dates without more units), tell ASC **before** billing.

## What must stay current for payment to release
Signed CalAIM agreement, W-9, **yearly proof of business insurance**, monthly progress notes, annual training, and everything in the master CalAIM facility agreement.

## Check before you send
- [ ] Dates match the Billing Summary exactly
- [ ] One member, one period
- [ ] Charge = count x cost
- [ ] Invoice number is unique
- [ ] PDF named with the invoice number, one per email
- [ ] Sent within 7 days of the end date
$md$,
  array['accounting_manager','executive_director','app_manager','office_manager'],
  false, true, 'published'
from public.kb_category c
where c.slug = 'accountant'
on conflict (slug) do nothing;
