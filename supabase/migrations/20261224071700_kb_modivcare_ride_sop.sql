-- Team Hub: "Modivcare Rides" category + 7 short SOP articles on scheduling Modivcare rides (member add, reservation, four legs / Leg B,
-- PCS form, what Modivcare asks, ride types and errors). Content only (kb rows; no table, policy or grant change).
-- One topic per article on purpose: the Help assistant reads the first ~3,500 characters of each matching article.
-- The Modivcare login is NOT in these articles (public repo): they say to ask the office for it.
-- Visible to administrator overseers, resident services coordinators, accounting managers and executives; read access follows the existing
-- kb_category_visible / kb_article policies. Idempotent: re-running changes nothing.

insert into public.kb_category (name, slug, description, sort_order, visible_roles) values
  ('Modivcare Rides', 'modivcare-rides', 'How to schedule Modivcare rides for residents: members, reservations, PCS forms and common errors.', 6,
   array['home_overseer','resident_services_coordinator','accounting_manager','executive_director','app_manager'])
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Modivcare rides: start here (who it covers, login, key rules)$t$, 'modivcare-rides-start-here',
  $md$# Modivcare rides: start here

Modivcare is the ride service for Medi-Cal members. We book resident rides on the Modivcare member website. These articles walk through it step by step.

## Quick rules
- **Book at least 5 business days before the ride.**
- Doctor visits are usually **round trip**.
- **Ask the office for the Modivcare login.** It is not written here on purpose. Never share it outside the team.
- When you log in, **existing rides show in orange at the top.** Look at them first, because they can have problems.
- The site holds **about 10 members at a time**. Once you need another, delete a previous member first.
- **Non-ambulatory residents (wheelchair, gurney) need a signed PCS form** or the ride is cancelled. See the PCS form article.

## Who can use it
Modivcare works with **Medi-Cal**, plus only the plans in the list below. If the resident's plan is not on it, the member will not add.
- CA Anthem Blue Cross Medi-Cal
- CA BCBS HCSC Group Retiree Med...
- CA CalOptima MCAL
- CA CalOptima Medicare
- CA HealthNet Medi-Cal
- CA Healthnet CHPIV MCAL
- CA San Francisco HP Dual Medicare
- CA San Francisco HP MCAL
(The list on the site scrolls; check it there too.)

## The steps, in order
1. Add the resident as a member (article: Add a member).
2. Make the ride reservation (article: Book a ride).
3. Fix the Leg B pickup time (article: The four legs).
4. If non-ambulatory, send the PCS form (article: PCS form).
5. Have the answers ready (article: What Modivcare asks).
$md$,
  array['home_overseer','resident_services_coordinator','accounting_manager','executive_director','app_manager'], true, false, 'published'
from public.kb_category c
where c.slug = 'modivcare-rides'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Modivcare: how to add a resident as a member$t$, 'modivcare-add-a-member',
  $md$# Modivcare: add a resident as a member

Do this once per resident, before the first ride.

1. Log in to the Modivcare member website (ask the office for the login).
2. Click **Profile**, then **Add Member**.
3. Enter the resident's information. **It is all in the resident's page in the CRM:** name and date of birth on their profile, and the Medi-Cal member ID and plan on their **Insurance** tab.
4. For **Relationship**, choose **Business**.
5. For **Insurance Type**, pick the resident's plan from the list (for example CA Anthem Blue Cross Medi-Cal).
6. Click **Add this member**.

## Limit of about 10 members
If you cannot add a member, you may be at the limit. Delete a member who no longer needs rides, then add the new one.

## If you get an error
"The rider could not be added. Check the information that you entered." Usually the member ID, date of birth or plan is wrong, or the resident has no valid insurance. Check the Insurance tab in the CRM, fix it, and try again. If it keeps happening, call Modivcare customer service. If the Medi-Cal looks inactive, tell the Resident Services Coordinator.
$md$,
  array['home_overseer','resident_services_coordinator','accounting_manager','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'modivcare-rides'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Modivcare: how to book a ride (new reservation)$t$, 'modivcare-book-a-ride',
  $md$# Modivcare: book a ride

Book **at least 5 business days ahead**.

1. Click **New Reservation**.
2. Choose **who the ride is for**.
3. Choose the **date** of the ride. It must be 5 business days out.
4. Choose **one way, round trip or multi stop**. Doctor visits are usually **round trip**.
5. **Ride notification number:** use the care home's phone number.
6. Enter the **appointment time, appointment type, reason** and a short description. Note anything special.

## About the resident
- Can the member or someone they know drive them? **No.**
- Can they walk, or use a wheelchair? If wheelchair: manual or electric?
- Weight and height.
- Do they need a **2-person assist**?
- Can they **sign the driver's log**?
- Other special needs.

**If the resident is non-ambulatory, a PCS form must be emailed or faxed, or the appointment will be cancelled.** See the PCS form article.

## About the home
- Are there steps? Is there a ramp? Anything else?
- Will anyone ride along with the resident?
- In the driver notes write **"CALL ON ARRIVAL"** or **"HAND TO HAND ASSISTANCE"**. If you do not, the driver pulls up, waits 5 minutes, then leaves.

## Pickup (at the home)
1. **Starting location:** the care home address.
2. **Phone number for the pickup:** the care home phone.
3. **Pickup date:** the date of the appointment.
4. **Preferred pickup time:** **uncheck "I don't know when I'll be ready"** and enter a time **1 hour before** the appointment.

## Drop off (the appointment)
1. The next location box is the **appointment location**.
2. Enter a phone number. Use the doctor's office phone.
3. Enter the doctor's name if you have it.
4. Click **Add Return Trip**.

Next: fix the Leg B pickup time (article: The four legs).
$md$,
  array['home_overseer','resident_services_coordinator','accounting_manager','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'modivcare-rides'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Modivcare: the four legs and fixing the return pickup (Leg B)$t$, 'modivcare-four-legs-leg-b',
  $md$# Modivcare: the four legs and the Leg B pickup time

After you click **Add Return Trip** you should see **four trips**:
- **Leg A:** pick up the resident at their home.
- **Leg A:** drop off the resident at the appointment.
- **Leg B:** pick up the resident at the appointment location.
- **Leg B:** drop off the resident back at their home.

## You must edit the Leg B pickup time
The return pickup is not set for you. Fix it:
1. Click **Leg B pickup**, then **Edit**.
2. Enter the **appointment location** again.
3. **Uncheck "I don't know when I'll be ready"** and enter a time **1 hour after** the appointment time.
4. Click **Next**.

## Check before you confirm
Make sure you see: a pickup time **before** the appointment, the **appointment time**, and a pickup time **after** the appointment.

Then click **Review request**, read it **carefully**, and **confirm**.

## After
If the resident is in a wheelchair a PCS form may be required (article: PCS form). Check the orange rides at the top when you next log in; they can mean a problem with a ride.
$md$,
  array['home_overseer','resident_services_coordinator','accounting_manager','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'modivcare-rides'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Modivcare: PCS form for non-ambulatory residents$t$, 'modivcare-pcs-form',
  $md$# Modivcare: PCS form (wheelchair or gurney)

A **Physician Certification Statement (PCS) form** is required for non-ambulatory residents (wheelchair van, gurney). **Without it the appointment is cancelled.**

## Which form
- **Anthem:** the Non-Emergent Medical Transportation Physician Certification Statement form.
- **Health Net:** the Health Net "Request for Transportation" PCS form.
Both are on the Modivcare website (modivcare.com). Use the one for the resident's plan.

## Steps
1. Get the right form for the resident's plan.
2. **Send it to the doctor** (Cheema or the resident's PCP) to **sign and return**. A doctor, physician assistant, nurse practitioner, registered nurse or discharge planner can sign. Doctors should return it within about 2 business days.
3. **Email the signed form to CAExceptions@modivcare.com, ATTN: Utilization Review, at least 3 days before the appointment.** The form can also be faxed to 877-457-3352 (Attn: Utilization Review).
4. A PCS can cover up to 12 months, depending on medical need.

## In the CRM
Open the resident, go to the **Transportation** tab. Set the appointment as non-ambulatory and pick the transport mode. The tab tracks the **PCS form (signed / returned)** and its expiry. A signed PCS is valid up to one year from the provider's signature.
$md$,
  array['home_overseer','resident_services_coordinator','accounting_manager','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'modivcare-rides'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Modivcare: what they ask for, and where to find it$t$, 'modivcare-what-they-ask-for',
  $md$# Modivcare asks for this info for each ride

Have it ready before you start the reservation.

## For the resident
- **Weight and height.**
- **Ambulatory or not?** If not: wheelchair (electric or manual), gurney van, etc. In the CRM, the resident page shows ambulatory status and the **Transportation** tab shows the transport mode.
- **Needs a 2-person assist?**
- **Can they sign the driver form** for pickup and drop off if they ride alone?

## At the home
- **Are there steps?** Is there a **ramp**?
- The care home **address and phone** are on the care home's page in the CRM.

## For the trip
- Is **anyone riding along** with the resident?
- Appointment date, time, type, reason, **doctor name and office phone**.

## Where to look in the CRM
- Name, birth date: the resident's profile.
- Medi-Cal / plan and member ID: the resident's **Insurance** tab.
- Appointments and PCS tracking: the resident's **Transportation** tab.
- Weight, height and wheelchair type: check the resident's care records or ask the home. If it is missing, add it to the ride notes.
- Home phone, address: the care home's page.

Put the ride in the Transportation tab too, so payouts and tasks follow.
$md$,
  array['home_overseer','resident_services_coordinator','accounting_manager','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'modivcare-rides'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Modivcare: ride types available, and common errors$t$, 'modivcare-ride-types-errors',
  $md$# Modivcare: ride types and common errors

## Ride types (pick the one that matches)
The site offers a long list. The ones we use most:
- Doctor Visit, Check-Up, Follow Up, Specialist Visit, Physician Services
- Dental, Dental Exams, Dermatology, Cardiologist, Podiatry, Ophthalmology, Optical - Exams
- Laboratory Services, Radiology, Mammogram, Testing
- Physical / Occupational / Speech Therapy, Rehab, Pain Management
- Dialysis, Chemo/Radiation Therapy, Wound Care
- Mental Health, Psychiatry, Counselor, Group Therapy
- Pharmacy, Durable Medical Equipment, Hearing Aids
- Hospital, Hospital Outpatient Services, Outpatient Surgery, Discharge, ER Discharge
- Urgent Care visits, Transportation to or from Urgent Care
Some are for children, pregnancy or other programs and do not fit our residents. A few need plan approval first (for example cosmetic surgery needs prior authorization, and some adult dental services need plan authorization).

## The error you may see
"The rider could not be added. Check the information that you entered." It appears if the information was entered incorrectly **or the resident does not have valid insurance.** Re-check the member ID, date of birth and plan. If it persists, call Modivcare customer service.

## Other problems
- Ride cancelled for a missing PCS form: send the signed form to Utilization Review (see the PCS article).
- Driver left after 5 minutes: add "CALL ON ARRIVAL" or "HAND TO HAND ASSISTANCE" to the driver notes next time.
- Orange rides at the top on login: open them and check the problem.
- Question not answered here: submit a help ticket, then message Leadership marked Important.
$md$,
  array['home_overseer','resident_services_coordinator','accounting_manager','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'modivcare-rides'
on conflict (slug) do nothing;
