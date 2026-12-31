-- Team Hub: SOP "How to log maintenance bills and pay maintenance vendors", under the existing top-level
-- Accountant category (slug accountant; visible to accounting_manager, office_manager, executive_director, app_manager).
-- Content only, one kb_article row. Names no person. Idempotent: re-running changes nothing.

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select
  c.id,
  'How to log maintenance bills and pay maintenance vendors',
  'how-to-log-maintenance-bills-and-pay-vendors',
  $md$
# How to log maintenance bills and pay maintenance vendors
Updated Dec 30, 2026. For: Accountant, Office Manager, Executive Director.

Use this for pest control, HVAC repairs and appliance repairs or replacements. If something is stuck, submit a help ticket, then send a Teams message to Leadership marked Important.

## Ground rules
- **The CRM does not send money.** You pay the vendor the usual way (Zelle, check, ACH, card). Then you record it in the CRM.
- A bill with an amount that is not marked paid shows as **Not paid yet**. It stays on **Maintenance Payouts** until someone marks it paid.
- Each vendor has a usual way to get paid. The CRM fills it in, but you can pick a different way each time.

## Usual way each vendor gets paid
| Vendor | Usual way |
|---|---|
| CJ the bug guy | Zelle |
| Tru Solution Pest Control | Zelle |
| Jose Resendiz | Zelle |
| Cesar Salas (appliances) | Check |
| NRN Appliance Repair | Not set yet |

To change one: **Payroll > Maintenance Payouts**, then the **How each vendor gets paid** box. New vendors are added from the Repairs list (**Who's fixing this?**).

## Step 1. Log the job and its bill
You can do this two ways.

**From Maintenance Payouts (quickest):**

1. Go to **Payroll > Maintenance Payouts**.
2. Press **Add a maintenance bill**.
3. Pick the **Home**.
4. Fill in the form (see the list below) and press **Log maintenance**.

**From the care home:**

1. Open the care home, go to **Operations**, then **Maintenance**.
2. Press **Log maintenance**.
3. Fill in the form and press **Log maintenance**.

What to fill in:

- **Type of work**: Pest control, HVAC repair, HVAC service, Appliance repair, Appliance replacement, Plumbing, Electrical, and so on.
- **Item / equipment** and **Problem reported** (for example "Fridge not cooling").
- **Maintenance vendor**: pick the vendor. **How this vendor gets paid** fills in by itself.
- **Invoice number** and **Invoice amount**.
- Leave **Invoice paid** unticked. The form says "Saved as Not paid yet."
- Attach the **Vendor invoice** if you have it.

## Step 2. Bills sent from Maintenance
When Maintenance sends a vendor job and taps **Vendor finished: send bill**, the bill goes to Maintenance Payouts by itself. It is marked **From a vendor work order**, and the accountant also gets a **Pay vendor** task. You don't need to log it again.

## Step 3. Pay the vendor
1. Go to **Payroll > Maintenance Payouts**. Bills are grouped by vendor, with the total for each vendor.
2. Pay the vendor outside the CRM (Zelle, check, and so on).
3. Back in the CRM, press **Mark paid** on that bill.
4. Pick **How it was paid** and the **Date paid**.
   - **Check**: the check number is required.
   - Everything else: a confirmation number is optional but helps.
5. Press **Mark paid**. The bill leaves the list. If it came with a **Pay vendor** task, that task closes by itself.

Tip: put the Zelle screenshot or a check image on the log entry under **Payment proof**.

## If you marked the wrong one
1. On Maintenance Payouts, press **Show what was paid in the last 60 days**.
2. Find the bill and press **Undo paid**.
3. Type **Why**. The reason is kept on the record, and the bill goes back on the not-paid list.

## Who can do what
- **Maintenance Payouts page:** Executive Director, Office Manager and App Manager.
- **Logging on the care home's Maintenance tab:** Accountant, Office Manager, Executives, Home Director and Team Leads.
- **Pay vendor tasks:** go to the accountant, who pays and marks the task done, or tells someone who can open Maintenance Payouts.
$md$,
  array['accounting_manager','office_manager','executive_director','app_manager'],
  false, false, 'published'
from public.kb_category c
where c.slug = 'accountant'
on conflict (slug) do nothing;

-- Short companion for Team Leads (compliance_manager), who can log maintenance on a care home but cannot see the
-- Accountant category. Logging only; paying stays with the Accountant article above. Home Directors and executives
-- already see every category.
insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select
  c.id,
  'How to log a maintenance bill (pest, HVAC, appliances)',
  'how-to-log-a-maintenance-bill',
  $md$# How to log a maintenance bill (pest, HVAC, appliances)
Updated Dec 30, 2026. For: Team Leads.

Use this when a vendor did pest control, an HVAC repair, or an appliance repair or replacement, and you have their bill. If something is stuck, submit a help ticket, then send a Teams message to Leadership marked Important.

## Log it
1. Open the care home, go to **Operations**, then **Maintenance**.
2. Press **Log maintenance**.
3. Fill in:
   - **Type of work**: for example Pest control, HVAC repair, Appliance repair, Appliance replacement.
   - **Item / equipment** and **Problem reported**.
   - **Maintenance vendor**: pick the vendor. **How this vendor gets paid** fills in by itself.
   - **Invoice number** and **Invoice amount**.
   - Attach the **Vendor invoice** if you have it.
4. Leave **Invoice paid** unticked. The form says "Saved as Not paid yet."
5. Press **Log maintenance**.

## What happens next
The bill shows **Not paid yet** and goes on the payout list for accounting. You don't pay the vendor or mark it paid. Accounting does that.

If you sent the vendor a work order from **Repairs** and tapped **Vendor finished: send bill**, don't log it again. That bill already goes to accounting by itself.
$md$,
  array['compliance_manager'],
  false, false, 'published'
from public.kb_category c
where c.slug = 'your-role-team-lead'
on conflict (slug) do nothing;
