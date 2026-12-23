-- Team Hub: SOP "How Maintenance handles walkthrough repairs and maintenance requests", under the existing Team Lead category
-- (slug your-role-team-lead). Content only, one kb_article row. Written for whoever holds Maintenance; it names no person.
-- Read access follows the existing kb_category / kb_article policies. Idempotent: re-running changes nothing.

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select
  c.id,
  'How Maintenance handles walkthrough repairs and maintenance requests',
  'how-maintenance-handles-repairs-and-vendor-work-orders',
  $md$# How Maintenance handles walkthrough repairs and maintenance requests

## Where repairs show up
- **Your repairs still come to you as tasks.** Open a repair task and tap **Who's fixing this?** to open it in the **Repairs** list, where you see the overseer's photos.
- You can also open **any care home**, go to the **Today** tab and scroll to **Repairs**. It lists every open repair at every home.
- **Maintenance requests** that someone typed in by hand (not from a walkthrough) are in the same Repairs list, marked **Maintenance request**, with their attached pictures. On the request's own task page you can also pick **Who's fixing this?** directly. A request made without a home shows as **No home picked**.
- Only real repairs come to Maintenance. Resident files (LIC 602, 603A, 625), caregiver lists and other walkthrough follow-ups stay with the overseer.

## 1. Decide who's fixing each repair
On each repair, use **Who's fixing this?** and pick one:
- **I'll handle it**, if you are doing it yourself.
- **A vendor**: CJ the bug guy, Tru Solution Pest Control, Jose Resendiz, or Cesar Salas (appliances).
- **Other**, then type the vendor's name and tap **Save**.

The CRM sometimes suggests a vendor, such as Cesar for appliances or CJ for pests. Tap it if it's right.

## 2. Send the vendor their work order
1. At the top of **Repairs**, under **Vendor work orders**, tap **Make work order** next to the vendor.
2. Tick the jobs to include, then tap **Download PDF** or **Share PDF**.
3. The PDF has every home's address, each job's notes and the photos.
4. Send it to the vendor yourself by text or email. **The CRM does not send it for you.**

Those jobs then show as **Sent to vendor**, and the overseer can see who has the job.

## 3. Follow up
You get a task **7 days later** to check that the vendor finished.

## 4. When the vendor is done, send the bill
1. Under **Sent, not billed yet**, tap **Vendor finished: send bill**.
2. Enter the cost for each home and an optional note, such as the invoice number.
3. Tap **Send to accounting**.

Accounting gets a task to pay the vendor, and it says how that vendor gets paid.

## 5. Close the repair
Close the repair as usual, with a note and a photo of the finished fix. A maintenance request is closed on its own task page.

## Fixing it yourself
If you are not sending it to anyone else, do **step 1 (I'll handle it)**, then **step 5 (close the repair)**.
$md$,
  array['compliance_manager'],
  false, false, 'published'
from public.kb_category c
where c.slug = 'your-role-team-lead'
on conflict (slug) do nothing;
