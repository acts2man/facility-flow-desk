-- Team Hub: correct the two maintenance SOP articles so logging starts from the care home's Maintenance tab
-- (most staff cannot open Payroll). Content only. Idempotent.

update public.kb_article
   set body_markdown = $md$
# How to log maintenance bills and pay maintenance vendors
Updated Dec 30, 2026. For: anyone who logs maintenance bills, and the people who pay vendors.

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

To change one (payout access needed): **Payroll > Maintenance Payouts**, then the **How each vendor gets paid** box. New vendors are added from the Repairs list (**Who's fixing this?**).

## Step 1. Log the job and its bill (anyone who logs maintenance)
1. Open the care home and go to the **Maintenance** tab.
2. Scroll down to **Maintenance log** and press **Log maintenance**.
3. Fill in the form (see the list below) and press **Log maintenance**.

The bill now shows **Not paid yet** and goes on **Maintenance Payouts**, the payout list for the people who pay vendors. You don't need access to that page to log a bill.

If you can open **Payroll > Maintenance Payouts**, you can also press **Add a maintenance bill** there and pick the **Home**.

What to fill in:

- **Type of work**: Pest control, HVAC repair, HVAC service, Appliance repair, Appliance replacement, Plumbing, Electrical, and so on.
- **Item / equipment** and **Problem reported** (for example "Fridge not cooling").
- **Maintenance vendor**: pick the vendor. **How this vendor gets paid** fills in by itself.
- **Invoice number** and **Invoice amount**.
- Leave **Invoice paid** unticked. The form says "Saved as Not paid yet."
- Attach the **Vendor invoice** if you have it.

## Step 2. Bills sent from Maintenance
When Maintenance sends a vendor job and taps **Vendor finished: send bill**, the bill goes to Maintenance Payouts by itself. It is marked **From a vendor work order**, and the accountant also gets a **Pay vendor** task. You don't need to log it again.

## Step 3. Pay the vendor (people with access to Maintenance Payouts)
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
- **Logging a bill on the care home's Maintenance tab:** Accountant, Office Manager, Executives, Home Director and Team Leads.
- **Maintenance Payouts page (paying and Mark paid):** only the people Leadership has given payout access to. If you need it, ask Leadership.
- **Pay vendor tasks:** go to accounting.
$md$
 where slug = 'how-to-log-maintenance-bills-and-pay-vendors';

update public.kb_article
   set body_markdown = replace(body_markdown,
         '1. Open the care home, go to **Operations**, then **Maintenance**.' || chr(10) || '2. Press **Log maintenance**.',
         '1. Open the care home and go to the **Maintenance** tab.' || chr(10) || '2. Scroll down to **Maintenance log** and press **Log maintenance**.')
 where slug = 'how-to-log-a-maintenance-bill';
