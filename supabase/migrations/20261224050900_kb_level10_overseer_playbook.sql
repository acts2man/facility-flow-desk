-- Team Hub: "Level 10 Playbook" category + the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control,
-- Decorating; Safety, Utilities and Technology update) as 34 short articles, one per playbook page, plus an index article.
-- Content only (kb rows; no table, policy or grant change). One topic per article on purpose: the Help assistant reads the first
-- ~3,500 characters of each matching article, so a page-sized article is answered whole instead of being cut off.
-- Visible to administrator overseers (home_overseer), Team Leads (compliance_manager), Home Directors and executives;
-- read access follows the existing kb_category_visible / kb_article policies. Idempotent: re-running changes nothing.

insert into public.kb_category (name, slug, description, sort_order, visible_roles) values
  ('Level 10 Playbook', 'level-10-playbook', 'Level 10 Admin Overseer Playbook: maintenance, purchasing, pest control, decorating, safety, utilities and technology.', 5,
   array['home_overseer','compliance_manager','home_director','executive_director','app_manager'])
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10 Admin Overseer Playbook: start here (full document and index)$t$, 'level-10-admin-overseer-playbook',
  $md$# Level 10 Admin Overseer Playbook

Sacramento Senior Care's standard operating procedure for every admin overseer: maintenance and purchasing, pest control, decorating, and the safety, utilities and technology update. Own your homes from start to finish: handle every safe, routine task within your ability and authority before asking maintenance, and document what you resolved. Leadership is for approvals, hazards, specialist work and resources.

The full playbook is also available as one downloadable PDF, attached to this article.

## Topics (each has its own article in this category)

- Maintenance & purchasing
- Use the CRM the right way
- Respond according to risk
- Chairs & garbage disposals
- The overseer toolkit
- Drawer knobs & pulls
- Thermostat and HVAC
- Monthly HVAC filter check
- Toilets, drains & leaks
- Know the main shutoffs
- Irrigation & landscape watering
- Power & outage response
- Kitchen and bathroom GFCIs
- Smoke alarm chirps & batteries
- Door exit alarms & chimes
- Laundry & kitchen appliances
- Connect & troubleshoot Wi-Fi
- Printer & telephone troubleshooting
- Roaches and ants
- Mice and rodent activity
- Bed bugs / immediate action
- Find the evidence early
- Spiders & daily follow-through
- Find the right piece, not any piece
- Furniture & room standards
- Document the transaction
- Every resident’s bedroom
- A staged, welcoming bedroom
- Room layout, artwork & bedding
- What else to check at every RCFE
- Approved vendor directory
- Maintenance & licensing references
- Pest control references
- Safety, utility & technology sources
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], true, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Maintenance & purchasing$t$, 'level-10-01-maintenance-purchasing',
  $md$# Maintenance & purchasing

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 1 of 34.

Standard operating procedure for every Sacramento Senior Care admin overseer. Applies to all licensed RCFE homes, scaled to actual residents, licensed capacity and care needs.

OUR STANDARD Own your homes from start to finish. A Level 10 overseer is a resourceful problem-solver, not just a reporter. Handle every safe, routine task within your ability and authority BEFORE asking maintenance. Use the toolkit, model manuals, AI and YouTube to learn and diagnose, and document what you personally resolved. Leadership is for approvals, hazards, specialist work and support with resources.

WALKTHROUGH | DIAGNOSE / TRIAGE | OWN OR ESCALATE | VERIFY / CLOSE

The responsibility loop

1. Walk every area. Record the home, room, problem, severity, date, clear photo and resident impact in the CRM.

2. Make the situation safe immediately. Remove unsafe furniture or equipment from service; use a backup that meets resident needs.

3. Diagnose before escalating: ask caregivers for observable symptoms, consult the model manual, an approved AI tool or reputable YouTube tutorial, and compare guidance to this SOP. Do not share resident information. Handle safe tasks yourself or coordinate trained staff; do not call maintenance for light bulbs, loose screws or other routine fixes.

4. If buying something, check existing inventory first, compare options, get the required approval, arrange safe delivery and document payment.

5. If outside your ability or an urgent health/safety issue, contact leadership promptly. Remain responsible for progress, resident protection and verified completion.

Do not do repairs beyond your training No live wiring, electrical panel removal, gas work, structural repairs, refrigerant handling, opening appliances, unapproved chemical use or lifting that risks injury. Use qualified vendors. Never divert necessary caregiver coverage.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Use the CRM the right way$t$, 'level-10-02-use-the-crm-the-right-way',
  $md$# Use the CRM the right way

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 2 of 34.

The CRM maintenance workflow is the foundation. Overseers own the home and problem; leadership coordinates vendor work orders and payment routing.

Admin overseer / walkthrough

1. Take photos of the defect, not residents or confidential records. Enter the exact room/location, description, severity, what was checked, results and any temporary safety measure.

2. If safe for you or trained staff, choose “I’ll handle it” using “Who’s fixing this?” and record what you’re handling. Complete it and upload the finished photo and note.

3. Do not escalate a routine issue until you have investigated safe fixes. If unable to handle, escalate to leadership within the priority deadline. Include photos, what you researched/attempted, result, proposed solution and vendor if known. Never delay an emergency to troubleshoot.

4. For furniture, add listing screenshots/links, size, price including delivery, condition and logistics to the CRM repair/purchase record. Obtain required approval before withdrawing money or purchasing.

Leadership / vendor work order path

1. Open repair task → “Who’s fixing this?” → choose self, known vendor, or “Other” and save. Accessible from home Today → Repairs or Repairs list. Choose the approved vendor after leadership approves; a suggested vendor is not authorization to dispatch.

2. Once leadership approves the diagnosis and dispatch, vendor work orders → “Make work order” → tick jobs → Download PDF / Share PDF. Send work order to vendor manually by text/email. CRM does not send it; confirm dispatch.

3. Follow up by the CRM’s 7-day task for routine work; urgent jobs need same-day tracking, not a 7-day wait.

4. “Sent, not billed yet” → “Vendor finished: send bill” → cost for each home and invoice note → “Send to accounting.” Accounting handles vendor payment. No duplicate cash payment.

5. Verify work, note actual outcome, attach completion photo and close repair. If not fixed, leave open and escalate.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Respond according to risk$t$, 'level-10-03-respond-according-to-risk',
  $md$# Respond according to risk

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 3 of 34.

Never let a task sit because approval or a vendor is pending. Immediate safety action is separate from authorization to spend.

P1 | IMMEDIATE / TODAY Active flooding, sewage backup or no safe toilet/drain, dangerous electrical symptoms, no power, unsafe temperatures, fire/CO/gas, lack of hot water, unsafe exits or critical equipment failure. Protect residents now, call leadership immediately, arrange same-day qualified response and alternative care/utility support. Call 911 for immediate danger.

P2 | SAME DAY PLAN / PROMPT RESOLUTION Washer/dryer outage with no safe linen alternative, refrigerator/food-temperature problem, pest activity, loose dining chair or broken bed, leaking fixture after water is isolated, blocked accessibility route. Remove unsafe item immediately; establish a working backup, notify leadership as needed and document a same-day owner and ETA. Escalate to P1 if no safe alternative.

P3 | ROUTINE / 7-DAY FOLLOW-UP Minor furniture replacements with adequate substitutes, drippy but contained and safe faucet, small nonhazardous paint chips, décor, routine maintenance. Schedule, track and confirm; never allow an unresolved safety issue to remain routine.

What a good CRM report looks like Home 14 | Laundry | Dryer tumbles but no heat; lint screen cleared, cycle set to timed dry, visible hose is kinked. Stopped use; arranged clean linen through backup home today. Photo attached. Appliance vendor requested; owner and ETA pending.

Escalate the impact, not just the item If a resident cannot use the bathroom, access a safe bed or get required care, the issue is urgent even if the repair normally seems minor. Keep leadership updated until safe conditions are restored.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Chairs & garbage disposals$t$, 'level-10-04-chairs-garbage-disposals',
  $md$# Chairs & garbage disposals

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 4 of 34.

Only perform a straightforward fix on intact equipment when trained, safe and authorized. Prevent recurrence.

Dining or bedroom chair / tighten loose fasteners

Metric + SAE hex-key set Fit the screw; never force the wrong size.

1. Tag and remove wobbling chair immediately. Flip it only if safe to lift; inspect bolts, legs, joints and frame for cracks.

2. Use a correctly fitting Allen/hex key (sizes differ; keep metric and SAE sets). Tighten hardware evenly to manufacturer instructions; do not overtighten.

3. On level floor verify every leg is firm without a resident sitting in it. If cracked, missing hardware or still loose, keep out of service and arrange repair/replacement. Log before/after.

Disposal / simple jam (compatible models)

InSinkErator manufacturer illustrations / wrench socket and reset

1. Turn switch OFF; unplug if accessible and dry, or isolate power per site procedure. Never reach inside by hand. Bail standing water if safe.

2. For compatible InSinkErator units, insert the model wrench or 1/4-inch Allen wrench at the bottom center; rock it back and forth until it turns freely. Remove the wrench. Use tongs for visible debris only with power isolated.

3. Follow model-specific reset instruction after cooling (some have automatic reset). Restore power and test briefly with cold water. If jammed, leaking, burning odor, repeated tripping or no safe access, stop and notify leadership.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: The overseer toolkit$t$, 'level-10-05-the-overseer-toolkit',
  $md$# The overseer toolkit

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 5 of 34.

SSC provides a basic toolkit so routine loose or broken hardware does not automatically become a maintenance call. Keep it secured and ready at every assigned home.

Standard supply list / leadership provides Phillips #1 and #2 and flathead screwdrivers, hammer, tape measure, adjustable crescent wrench, metric and SAE Allen/hex keys for furniture, compatible 1/4-inch disposal wrench, pliers, flashlight, spare batteries and light bulbs. Utility knife/razor blade with guarded blade (keep locked away; trained staff only), small assortment of matching furniture fasteners and screws, spare manufacturer-compatible knobs/handles, nonconductive replacement wallplates (matching outlet/switch type), felt furniture pads, spare door stops, gloves and safety glasses. Toilet flange plunger, bucket, towels, disposal wrench, appliance thermometer and cleaning supplies; keep separately secured from residents. Replenish from approved supplies; do not use improvised fasteners.

Light bulbs and loose hardware / handle it yourself For a normal accessible light bulb: switch OFF, let cool, use stable approved step stool if trained, install correct compatible bulb within fixture rating and test. Never climb on furniture or touch a damaged socket. If still dark, isolate and escalate.

1. Check whether only a screw is loose. For standard non-fire-rated interior door knobs, locate the visible mounting screws or manufacturer-specific set screw. Tighten gently with the correct driver. Do not modify lock functions or remove exit/fire door hardware.

2. For cabinet handles, tighten matching screw from inside; support loose hinge/door while tightening accessible screws. For a toilet seat, tighten its mounting hardware evenly. Do not force stripped or cracked parts.

3. Test door opening, latch, privacy and safe egress without locking anyone in; verify cabinet/seat is stable. If structural damage, a stripped anchor, accessible exit malfunction or repeated looseness, remove hazard and escalate.

Cracked switch or outlet cover / plate only

1. If damaged plate exposes conductors, outlet is loose, warm, wet, cracked or scorched, stop using it; protect residents and notify leadership/qualified electrician immediately. Never touch wiring or internal components.

2. Only trained authorized staff may replace a simple cover on an intact device: isolate correct circuit at breaker and verify de-energized with suitable tester; coordinate critical equipment and prevent reenergizing. If uncertain, escalate.

3. Choose matching, approved replacement plate; remove only its cover screw(s), fit plate and snug screws without overtightening. Restore power and verify device safely. No receptacle, switch or wiring repair.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Drawer knobs & pulls$t$, 'level-10-06-drawer-knobs-pulls',
  $md$# Drawer knobs & pulls

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 6 of 34.

A loose furniture knob, pull or screw is normally an overseer fix. Make sure a replacement fits the furniture rather than sending every small item to maintenance.

Hold the knob outside; tighten inside the drawer

Photo: A Concord Carpenter, How to Install Cabinet Drawer Knobs, p.16. For a typical through-screw cabinet knob; hardware varies.

Four steps / check, tighten, verify

1. Open the drawer. Inspect the knob on the front and its screw head inside. Remove any items blocking access; take a before photo if there is a repair task.

2. Hold the knob steady with one hand. With the other, use an appropriately sized Phillips or flathead screwdriver. Turn the screw clockwise until snug; do not overtighten or strip threads.

3. If missing, take the old knob/screw or measure the threaded size, screw length and hole spacing. Find a suitable matching replacement at Walmart, Home Depot or Amazon; use approved purchasing procedure.

4. Fit the replacement screw from inside the drawer, hold the knob while tightening, then test opening and closing. Upload the finished photo and close the CRM task.

Do not improvise Do not drive a long screw through a drawer or repair broken wood with an unsafe fastener. If the drawer front is split, the furniture is unstable or the screw is stripped beyond a simple replacement, secure it and escalate.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Thermostat and HVAC$t$, 'level-10-07-thermostat-and-hvac',
  $md$# Thermostat and HVAC

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 7 of 34.

Do basic troubleshooting before requesting service. Protect residents first: temperature and comfort are care requirements, not just a repair preference.

Real thermostat example / confirm mode and fan AUTO

Photo: U.S. DOE Consumer Guide to Home Heating and Cooling. Use the exact home thermostat model.

1. Check actual room temperature with a thermometer, thermostat display, correct HEAT/COOL mode, fan AUTO, desired setpoint, schedule/hold, batteries (if applicable) and open/clear vents.

2. Set the desired comfortable temperature, e.g. 75°F for cooling. Setting 50°F does not cool a conventional unit faster. Very low settings may contribute to icing; restricted airflow or refrigerant issues can also cause it.

3. Check accessible filter condition and whether outdoor unit is operating/clear, without removing covers or touching wiring. Photograph thermostat, displayed room/set temperature, and visible ice or condition.

4. If ice is visible, turn cooling OFF immediately. Let it thaw naturally; it can take several hours, sometimes six or more. Never chip ice, use heat guns or open equipment. Use fan-only only if manufacturer allows and safe. Call HVAC, especially if icing persists or returns.

5. If the home cannot maintain resident-safe temperatures, notify leadership NOW; arrange safe alternate cooling/heating or relocation under emergency plan. Do not wait six hours without coverage.

Title 22 §87303(b) Occupied rooms: minimum 68°F when heat is needed; comfortable cooling generally 78–85°F, with the regulation’s extreme-heat provision. Aim for resident comfort and individual clinical needs; record temperature and act before unsafe conditions develop. The regulation allows a limited extreme-heat alternative; do not treat that as the normal comfort target.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Monthly HVAC filter check$t$, 'level-10-08-monthly-hvac-filter-check',
  $md$# Monthly HVAC filter check

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 8 of 34.

REQUIRED PREVENTIVE MAINTENANCE. Every overseer personally owns the monthly check and routine filter change for each assigned home. A dirty filter restricts airflow and can strain equipment, increase costs, cause icing and contribute to early system failure.

Real reference photos / know the difference

CLEAN / INTACT | DIRTY / REPLACE | ACCESS / REMOVE Little visible dust | Loaded, darkened pleats | Use normal filter slot Photo references: U.S. Department of Energy HVAC Maintenance and Technologies; EPA wildfire HVAC guidance; EPA Indoor airPLUS filtration bulletin. Photos show different filter types.

Do it yourself / standard accessible filter

1. Set HVAC to OFF at thermostat and follow manufacturer’s shutdown/power instructions; wait for fan to stop. Find each designated filter at a return-air grille or accessible air-handler filter slot. No roof/attic access, electrical/mechanical covers or unsafe ladders.

2. Open the normal access grille/cover, remove the filter and photograph it. Read the actual dimensions, thickness and rating; use compatible replacement per unit instructions. If dirty, damaged or due by manufacturer interval, replace it; clean only if specifically washable.

3. Slide new filter fully into place with airflow arrow pointing toward the blower/air handler, in the correct direction for that unit. Close access grille firmly; restore normal HVAC settings. Never operate without the required filter. Confirm airflow and safe room temperature.

RETURN AIR | FILTER | BLOWER / UNIT

Monthly CRM rule / photo evidence required Create a recurring monthly reminder in the CRM for EACH assigned home (and each HVAC unit/filter). Log date, location, filter size/rating, condition, before photo, replacement/cleaning if performed, after photo and next check. Upload pictures even if clean. Keep spare compatible filters. Check more often in heavy use or dust/smoke; do not wait a month if airflow is poor. Escalate inaccessible or unusual equipment and unresolved faults.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Toilets, drains & leaks$t$, 'level-10-09-toilets-drains-leaks',
  $md$# Toilets, drains & leaks

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 9 of 34.

Avoid recurring clogs. Paper towels, wipes (even “flushable”), pads and sanitary products go into trash; only appropriate toilet tissue and human waste belong in toilets.

A toilet is clogged

Flange plunger: seal first Water covers cup; controlled push/pull.

1. If water is rising, do not flush again. Turn the shutoff valve clockwise (or quarter-turn lever perpendicular to pipe) if accessible and not seized. Wear gloves and protect the floor.

2. Look up a reputable manufacturer or how-to YouTube demonstration of correct toilet-plunging technique before trying if unfamiliar. Use a toilet flange plunger. If bowl is nearly full, remove excess safely into a dedicated bucket; keep enough water to cover plunger cup.

3. Angle plunger to release air, seat flange firmly over drain. Start with a gentle push to seal, then use firm controlled up/down strokes without breaking the seal. Repeat several strokes. Do not splash or use chemical drain cleaner.

4. When water drains to normal level, test a small amount of water; only flush once it drains freely. If repeated attempts fail, multiple drains back up, sewage appears or no toilet is available, stop and arrange same-day qualified help. Disinfect properly; keep residents away.

Water leak / sink or toilet

1. If unfamiliar, look up a reliable video for identifying your fixture’s shutoff valve and a safe technique. Keep residents away from slip hazard. If safe, stop fixture use, put a bucket/towels down, close the fixture’s shutoff valve gently. Do not force a stuck valve.

2. Photograph leak location and affected surfaces. If active flooding, water near electricity or ceiling leak, keep clear, call leadership immediately and use qualified response. If contained, same-day report and handyman/plumber coordination.

A bathroom ready for residents Clear paths, clean floors, reliable fixtures and accessible supplies. Inspect, correct hazards and document.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Know the main shutoffs$t$, 'level-10-10-know-the-main-shutoffs',
  $md$# Know the main shutoffs

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 10 of 34.

Identify and label each home’s domestic water shutoff, separate irrigation shutoff and electrical main disconnect before an emergency. Add a photo and exact location to the home’s CRM emergency record.

Domestic main example / wheel handle | Ball vs. gate valve styles

Photos: Henrico County, Minor Home Repairs (2017), slide 6. Your shutoff may be outside at the water supply entrance or inside a garage/utility room.

Domestic water / when a pipe breaks

1. If water is spreading, keep residents away; prevent slips. Where safe, stop flow at the fixture first. For uncontrollable leaks, close the identified customer-side domestic main. Gate/wheel: turn clockwise gently until closed. Ball/lever: rotate 90° so handle is perpendicular to pipe. Never force a stuck valve or operate a utility-owned meter valve.

2. Verify flow stopped; call leadership/plumber immediately and arrange drinking water, sanitation, heat/hot water alternatives and safe resident care. Do not shut off or impair the building fire-sprinkler supply; never guess which valve is which.

Electrical main / know where it is

Exterior service disconnect next to meter (example)

Photo: CDC/HUD Healthy Housing Reference Manual, Fig. 11.15.

In an electrical emergency, evacuate/call 911 when needed. Only trained staff may operate the identified, intact MAIN disconnect from a dry, safe approach, under the site emergency procedure. Move the labeled handle to OFF; never pull the meter or remove a panel cover. If wet, damaged, smoking, sparking or unsafe, stay clear and call the utility/fire service. Arrange emergency lighting, medical equipment power and phone backup; electrician/leadership controls safe reenergizing.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Irrigation & landscape watering$t$, 'level-10-11-irrigation-landscape-watering',
  $md$# Irrigation & landscape watering

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 11 of 34.

Overseers can operate normal landscaping controls, test zones and report leaks. Know the separate landscape water shutoff; do not touch a fire-sprinkler valve or wiring.

HV valve / wired solenoid | Manual turn marking | ESP-TM2 controller

Rain Bird HV/HVF valve manual p.22–23; Rain Bird ESP-TM2 controller manual cover. Product photos/illustration; exact home model may differ.

Timer / usually near the garage or utility area

1. Identify make/model and locate the zone list. Do not change wiring. Use model manual or reputable YouTube/AI for the exact controller. Enable automatic watering only in season and under local watering rules. Enter actual date/time, approved watering days, start time(s) and each zone’s run time; return dial to AUTO/RUN.

2. Use the controller’s MANUAL or TEST function for one zone and observe every sprinkler. Turn it back to OFF or AUTO as appropriate after the test; check coverage, overspray, dry spots, leaks and standing water.

Manually open or close a compatible landscaping valve

1. Find the correct zone valve. If it is a Rain Bird HV/CP-style valve with an identified manual solenoid, gently turn the solenoid 1/4 turn counterclockwise to open; watch the sprinklers. To close, gently turn clockwise until hand-tight. Follow the exact model manual; do not remove or unscrew the solenoid, disconnect wire, or confuse with flow control.

2. If a landscaping pipe breaks or valve will not close, set controller OFF and close the verified separate irrigation supply valve (wheel clockwise / lever perpendicular). Keep residents away from flooding and trip hazards. If water is still flowing or the valve is seized, escalate immediately. Photograph zone and issue and request the landscaper/plumber only after appropriate approval.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Power & outage response$t$, 'level-10-12-power-outage-response',
  $md$# Power & outage response

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 12 of 34.

Do not perform live electrical work. A simple accessible breaker check is only for staff instructed in that panel and when there is no sign of damage.

Typical covered branch-circuit breaker panel | Exterior main service disconnect example

Photos: CDC/HUD Healthy Housing Reference Manual, Fig. 11.14–11.15. A tripped breaker may be midway or show a flag; use panel labels. Move fully OFF then ON once, only after safe checks.

Only a room or circuit is out

1. Check whether a lamp/device is unplugged or a GFCI has tripped. Disconnect suspect/overloading equipment where safe; no extension cords for high loads.

2. If panel is dry, intact and accessible, use only the external breaker handle behind the normal hinged access door; never remove covers. Identify correct breaker. If trained and safe, move fully OFF, then ON once.

3. If it trips again, do not keep resetting. Stop use and call qualified electrician. Burning odor, sparks, heat, damaged wiring, water or shocks: keep away, notify leadership, call emergency services if danger.

Entire home is out

1. Use emergency lighting immediately; check residents, essential medical equipment and backup power per emergency plan. Look safely to nearby properties for outage clues.

2. Check the actual utility for the home: SMUD outage center (smud.org/support/outage-center) or PG&E outage center (pge.com/outages). Utility bills identify provider. Report outage if needed; never approach downed lines.

3. If neighborhood is not affected or utility confirms service, contact qualified electrician/leadership. Refrigeration, medication storage and resident support need an immediate plan.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Kitchen and bathroom GFCIs$t$, 'level-10-13-kitchen-and-bathroom-gfcis',
  $md$# Kitchen and bathroom GFCIs

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 13 of 34.

A dead outlet in a kitchen, bathroom, garage or outside area may be a tripped ground-fault circuit interrupter (GFCI), not a bad breaker or appliance. Staff may reset an intact unit once when safe.

TEST button / deliberate safety test | RESET button / restore after safe check

Photos: Leviton GFCI Buying Guide, page 6. Button positions and lights differ across models.

Troubleshoot a dead outlet

1. Make sure area is dry, outlet and plug intact, and no burning smell, scorch marks, shocks or other hazards. Unplug affected devices if safe. A GFCI may protect other downstream outlets; look for a nearby receptacle with TEST and RESET buttons, including other nearby rooms.

2. Press RESET firmly once with dry hands. Verify using a known working lamp if safe. If it restores power, reconnect appropriate equipment only after identifying why it tripped; document the check. If it trips again, will not reset or shows an error indicator, stop using the outlet and request qualified electrician.

3. For monthly routine testing on intact accessible devices, coordinate critical equipment first. With a lamp plugged in, press TEST; lamp should lose power. Press RESET; power should return. If not, treat as a fault and escalate. Log test date/result in CRM.

Never bypass protection Do not tape buttons, use adapters to bypass GFCI protection, remove covers, open devices, or keep resetting a trip. If water is present around electrical equipment, stay clear and use emergency procedures.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Smoke alarm chirps & batteries$t$, 'level-10-14-smoke-alarm-chirps-batteries',
  $md$# Smoke alarm chirps & batteries

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 14 of 34.

Smoke alarms are life-safety equipment. Staff own routine approved battery replacement and testing; an unresolved alarm fault is urgent.

9V BATTERY / TOP VIEW

Small +

+ | – | Large –

Match + to + and – to –; never force.

Example: accessible replaceable-battery alarm Photo: Connecticut DMHAS, Emergency & Safety Skills, p.7.

Chirp versus actual alarm A brief intermittent chirp may mean a low battery, a fault, or end of service life. Never assume a sustained or repeated alarm pattern is just a battery. If smoke, fire, CO alarm, or cause is uncertain, follow the emergency plan, evacuate as needed and call 911 from safety. Find the exact device making the chirp, identify manufacturer, model and date label. Determine the chirp pattern from its instructions. A hardwired/monitored fire alarm or sealed battery device requires the designated fire-alarm service process. Never disconnect or silence protections.

Overseer / replace battery and test

1. Use a safe step stool only if trained; follow the device manual. Obtain fresh manufacturer-approved 9V, AA or other specified batteries from approved supplies or Amazon. Keep spare stock; do not wait for delivery while protection is compromised.

2. Open only the normal battery compartment. Match the battery + and – to the marked contacts (9V snap connector: small positive, large negative terminal; fit the connector without force). Seat it securely, close the compartment fully.

3. Notify others before testing; press the device’s TEST button per the manual, verify audible response, and record date, location and result in the CRM. If chirping continues after a correct fresh battery, check expiry/fault per manual; arrange immediate qualified support, not indefinite removal.

Routine schedule Test accessible standalone alarms monthly and log results. Replace ordinary 9V/backup batteries at least annually or sooner if indicated. Replace expired alarms per manufacturer and approved fire plan; never alter an interconnected or monitored system without authorized service.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Door exit alarms & chimes$t$, 'level-10-15-door-exit-alarms-chimes',
  $md$# Door exit alarms & chimes

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 15 of 34.

Company standard: every exterior exit door has a functioning staff alert at all times. Test required accessible gates as well. Never disable an alert because it is annoying.

Example magnetic alert: main unit and magnet separate when opened

Example product image from GE 45115 user-guide reproduction (device style may differ).

Regulation and company practice 22 CCR §87705(d) requires an audible alert or another staff-alert feature for exterior exits and perimeter fence gates accessible to residents who may be at risk of elopement. SSC applies a broader all-exit-door standard. The administrator verifies the individual care plan and fire clearance. An alert is not a lock, restraint, or substitute for staff supervision.

1. Walk every exit, including accessible side/back gates. Open and close one at a time while another staff member confirms the sound is audible in the occupied staff area. Check placement, battery, alignment and secure mounting.

2. For assessed elopement risk, use the approved loud ALARM mode if suitable for the resident’s care/safety plan and effective staff response; otherwise use CHIME mode, never OFF. Follow any required approved alert system. If a loud alarm is unsafe or distressing, notify leadership to arrange an effective alternative.

3. When weak or silent, install the exact approved battery or replace a simple battery-operated unit from approved bulk stock, including Amazon. Fit magnet on the frame/door per instructions, with alignment marks and specified gap. Avoid tampering with monitored systems and fire-rated hardware.

4. Test immediately after replacement, log each exit and mode in CRM and confirm staff know how to respond. Check daily and during walkthroughs; any missing, defective or unheard required alert gets immediate staffing precautions and leadership notification until restored.

Keep residents safe Do not lock or block exits, interfere with emergency egress, or rely on alarms alone. Keep batteries and small parts away from residents. Respond promptly to each actual exit alert.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Laundry & kitchen appliances$t$, 'level-10-16-laundry-kitchen-appliances',
  $md$# Laundry & kitchen appliances

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 16 of 34.

Diagnose the symptom first. Request leadership approval before calling the approved appliance repair or replacement vendor. Verify invoices and warranty.

Washer / dryer Dryer: identify no power, no spin, no heat, shutoff or long dry time. Confirm correct cycle, clean filter before/after EVERY load, check visible vent for crushing/kinks and ensure exterior flap opens if safely accessible. Post a visible “Clean lint filter every load” sign. Never run dryer without filter or with burning odor, blocked vent or overheating. A cool-air complaint may involve a fuse, vent or other fault; do not dismantle or replace fuses yourself. Washer: check settings, load balance, closed door/lid, visible power/water supply, error code and whether it fills, spins or drains. If leaking, stop and isolate water when safe. If no laundry backup, arrange clean linen through another home or approved laundry service today. Request approval for appliance repair. Before replacement, check the reported 90-day warranty against actual invoice/date and coverage.

90-DAY WARRANTY CHECK / ALL APPLIANCES Before authorizing service or replacement, look up the home’s appliance record and check whether the appliance was replaced within the last 90 days. Verify receipt, vendor, installed date, make/model, serial and actual warranty terms. If potentially covered, request leadership approval to contact the supplying vendor for warranty service/exchange; do not pay for duplicate repair or replacement. Document the decision and claim in CRM.

Refrigerator / freezer: overseers can safely defrost

1. Check actual appliance temperatures with thermometer: refrigerator at or below 40°F, freezer at or below 0°F. Check door seal, settings, power, and clear interior air vents; photograph ice buildup.

2. Move food to a functioning cold appliance or cooler with temperature control; protect resident food and any medication via approved procedures. Unplug/turn off using manufacturer instructions, towels and drip pan; allow ice to thaw naturally.

3. Use only a plastic/wood scraper if the model manual allows; never knives, sharp metal, hair dryer, boiling water or force. Clean and dry unit, restore power, wait for correct temperature before returning food.

4. If not cooling, frost quickly returns, or error/odor/damage persists, request approval for the appliance repair or replacement vendor. During outage follow food-safety guidance; discard unsafe perishables and never taste-test them.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Connect & troubleshoot Wi-Fi$t$, 'level-10-17-connect-troubleshoot-wi-fi',
  $md$# Connect & troubleshoot Wi-Fi

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 17 of 34.

Overseers own basic connectivity checks. Diagnose whether the device or the whole network is affected before reporting equipment broken.

Connect a phone, smart TV or printer

1. Obtain the approved home Wi-Fi network name and password from leadership through the secure process; never post credentials in CRM, screenshots, texts or AI prompts. Use only the authorized network, not public or unfamiliar Wi-Fi.

2. Phone: Settings → Wi-Fi → turn Wi-Fi ON → select the correct network → enter password → confirm it shows Connected; test opening an appropriate page.

3. Smart TV: Settings → Network / Internet → Wireless connection → select home network → enter password → confirm internet works and test approved streaming. Check source/input separately if the screen is blank.

4. Printer: open Setup / Network / Wireless → Wireless Setup Wizard, choose home network and enter password. If no display, follow manufacturer’s model-specific app/setup guide. Phone/computer and printer must be on the authorized compatible network; add the printer and print a nonconfidential test page.

If the internet stops working

1. Test at least two connected devices. Check gateway indicator lights, power and securely connected normal cables. Check the Xfinity app or xfinity.com outage information using a cell phone. If only one device fails, reconnect or restart that device first.

2. Before restarting the gateway, arrange a working cell phone and continuity for alarms, care communications, cameras and medical equipment as applicable. Xfinity Voice and some connected services go offline during restart; do not interrupt essential equipment without backup.

3. If no outage, use Xfinity app → WiFi → Troubleshoot → restart gateway if recommended. Manual restart: unplug gateway power (not the coax) only if safe, wait one minute, reconnect and allow up to 12 minutes for full recovery. If battery backup prevents restart or gateway differs, follow exact instructions. Do NOT press the factory-reset pinhole, change network credentials or alter wiring.

4. Recheck internet and home phone on multiple devices. If unresolved, contact Xfinity through the approved account access or 1-800-XFINITY (800-934-6489). Keep the outage reference and ETA in CRM. Notify leadership now if critical communication is impaired.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Printer & telephone troubleshooting$t$, 'level-10-18-printer-telephone-troubleshooting',
  $md$# Printer & telephone troubleshooting

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 18 of 34.

Before asking for replacement, identify symptoms and try safe model-specific steps. Know the make, model, error message, and what you already tried.

Printer / usually a fixable issue

1. Check power, correct paper tray, printer display and selected printer in the computer/phone print menu. Print the device’s built-in nonconfidential test page. If the test prints but the job does not, check connection, selected printer and print queue.

2. If low ink/toner, check levels in printer menu or approved manufacturer app; confirm the model and compatible cartridge or refill kit. Use exact instructions for opening access door, removing protective tape, installing correct cartridge and closing cover. Never force parts or purchase an unnecessary new printer.

3. For paper jam, stop job, follow printer manual’s shutdown and accessible paper path instructions; allow hot laser parts to cool, gently remove jam without tearing, reload correct paper and test. Never reach into moving/hot parts or pry open covers.

4. For offline/wireless problem, confirm printer and device are on approved home Wi-Fi, restart printer after network recovery, reconnect via Wireless Setup Wizard, and clear stale nonessential print jobs. Use model-specific manufacturer tutorial, reputable YouTube, or approved AI without entering private resident data, passwords or files.

Home telephone / Xfinity Voice

1. Keep working emergency communications available immediately. Verify cordless base has power, handset is charged/paired, volume is up and handset is on-hook; test dial tone, then a normal non-emergency incoming/outgoing call. Never dial 911 just to test.

2. Check phone cable is firmly seated at the base and the correct assigned TEL 1/PHONE 1 port on the Xfinity gateway (or the assigned line). Do not use Ethernet jack or rewire wall jacks. Check whether internet or neighborhood service is also down.

3. If appropriate, follow the gateway restart process on the preceding page, with backup phone available. Retest dial tone and calls. If unresolved, call Xfinity using a cell phone, get service ticket and ETA, alert leadership immediately and maintain emergency phone availability.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Roaches and ants$t$, 'level-10-19-roaches-and-ants',
  $md$# Roaches and ants

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 19 of 34.

A clean house is the first line of defense. Document sightings and act immediately; routine staff work continues even after the vendor treats.

Roaches / same-day escalation to leadership and pest vendor

1. Photograph evidence and record location, number, time, droppings or egg cases. Notify leadership today and request the approved licensed pest vendor, especially for kitchen, pantry and resident rooms.

2. Clean crumbs, spills, grease, counters and floors. Take out trash, clean bins, store food in tightly closed containers, repair water leaks and remove cardboard/clutter. Keep resident food away from contamination.

3. Use nonchemical sticky monitoring traps in protected, inaccessible locations approved by the vendor. Check morning and evening; record counts and replace when full, dirty or ineffective. Do not place traps where residents can touch or trip over them.

4. Use only vendor-approved, appropriately labeled enclosed bait stations in inaccessible locations, following label and facility policy. Review and replace empty/expired stations as directed; never refill a disposable station, spread loose poison, mix chemicals or spray near food/residents. Vendor handles gels, crack/crevice or other pesticide treatments.

5. Follow up daily for new evidence, cleaning and trap counts. Confirm treatment date, follow-up visit and safe reentry. Escalate persistent activity or food contamination immediately.

Ants / overseer handles ordinary trails

1. Wipe trails with soap and water; remove food, spills, trash and moisture. Check likely entry gaps and arrange sealing/door sweeps safely.

2. Use approved enclosed ant bait stations only at label-permitted, inaccessible spots away from food and resident pathways. Check/replace per label; avoid spraying near bait. Keep all chemicals secured.

3. If ants persist, spread, contaminate food, sting, or cannot be controlled without pesticides beyond approved use, send CRM task to leadership. Record dates and results.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Mice and rodent activity$t$, 'level-10-20-mice-and-rodent-activity',
  $md$# Mice and rodent activity

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 20 of 34.

Overseers can handle limited mouse activity through safe, consistent trapping and exclusion. Never leave exposed snap traps where residents or staff can contact them.

Snap traps / use only in secure, inaccessible locations

WALL

Trap is perpendicular to wall Bait end faces wall; use a secured tamper-resistant housing.

1. Check droppings, damaged food packages, gnaw marks and nesting sites. Seal food, clean crumbs/garbage, fix water leaks, report gaps at doors/pipes and coordinate safe exclusion.

2. Use commercially made mouse snap traps inside secured, tamper-resistant trap stations located away from residents, pets, foot traffic, food prep surfaces and resident bedrooms. Follow manufacturer instructions. Small dab of peanut butter works; check for peanut-allergy risk and use alternative manufacturer-approved bait as needed.

3. Place against a wall with baited end toward wall, forming a T. Set/check traps daily, particularly evening and morning; log location and catches. Do not leave traps accessible or use loose rodent poison. Keep trapping until one week with no catches or fresh signs.

4. If repeated mice, droppings after one week, suspected rats, widespread contamination, unsafe access, or resident exposure: escalate to licensed pest vendor promptly. Never rely on trapping without sealing entry points.

Safe cleanup (CDC) Do not dry-sweep or vacuum droppings or urine. Keep residents away, ventilate safely, wear gloves, soak contaminated material with approved disinfectant for label contact time, wipe and double-bag dead rodent/waste, discard in covered trash, disinfect reusable trap per CDC/product directions; wash hands. Heavy infestation needs professionals.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Bed bugs / immediate action$t$, 'level-10-21-bed-bugs-immediate-action',
  $md$# Bed bugs / immediate action

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 21 of 34.

Treat suspected bed bugs as urgent: notify leadership and arrange approved licensed bed bug service today. Staff containment and daily follow-through are essential.

Contain without spreading

1. Photograph evidence (bugs, dark spots, shed skins) without resident details. Protect dignity; notify administrator/leadership and coordinate resident comfort, safe sleeping arrangements and pest-vendor inspection. Do not move resident belongings or mattresses to other bedrooms, garages or homes.

2. Reduce clutter carefully. Bag affected clothing, linens and belongings in sturdy sealed bags in the affected room; label room/date, keep separate from clean items, and handle only as directed. Bagging alone does NOT kill them. Do not put chemicals, mothballs or pest strips in bags; vendor determines treatment for items unsuitable for dryer.

3. For dryer-safe linens and clothes, transport sealed; load directly into dryer without shaking. EPA recommends high heat for at least 30 minutes for suitable dry items; use safe garment settings and avoid overloading. Seal cleaned/treated items in NEW clean bags until vendor confirms safe return. Wash as needed; washing alone may not kill bugs.

4. Inspect mattress seams, box spring, bed frame, joints, headboard and baseboards; clean/vacuum as directed by pest vendor. Seal/discard vacuum contents outside immediately. Avoid spraying bedding, mattresses or baseboards yourself; licensed vendor directs labeled treatment, ventilation and reentry.

Mattresses and box springs

1. Use intact bed-bug-proof zippered encasements on both mattress and box spring where present. If treatable, keep existing mattress and follow vendor plan; do not automatically discard resident property.

2. If vendor/leadership determines replacement is necessary, coordinate consent and a safe replacement bed first; wrap/seal infested items in room, clearly mark as infested, arrange lawful prompt disposal or scheduled pickup. Never store in garage/common rooms or leave uncovered on street. Clean/treat frame before installing clean replacement; encase both.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Find the evidence early$t$, 'level-10-22-find-the-evidence-early',
  $md$# Find the evidence early

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 22 of 34.

Inspect with a flashlight and gloves. Do not shake bedding or move uncontained belongings between rooms. A bite alone does not identify bed bugs.

Look along mattress piping and seams

MATTRESS SEAM: LIVE BUGS | DARK SPOTS AND SHED SKIN

Actual reference photographs: EPA Region 9, Bed Bug Biology and Management, slide 32. Images enlarged to show signs; not photos of an SSC home.

1. First inspect the mattress edge (piping/rib), seams, folds, tags, zipper and underside. Carefully check the box spring seams and under covers, without tearing upholstery.

2. Inspect the headboard, bed-frame joints and screw holes, nightstand seams, chair seams and nearby baseboards. Use light; avoid moving infested items around the home.

3. Look for flat oval reddish-brown adults (about apple-seed size), tiny pale eggs, translucent shed skins, dark ink-like spots and rusty stains. Keep photos of evidence in the CRM (no resident information).

4. Report suspected evidence to leadership today; request pest professional identification and follow the containment and laundering steps in the preceding section.

Do not wait for bites Inspect incoming used furniture before it enters any home. Check mattress and box spring encasements regularly for holes, tears or open zippers; do not remove a treatment encasement without vendor guidance.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Spiders & daily follow-through$t$, 'level-10-23-spiders-daily-follow-through',
  $md$# Spiders & daily follow-through

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 23 of 34.

Prevent pests consistently. The overseer owns the plan until elimination is verified, not merely until a technician visits.

Spiders / routine housekeeping Remove webs and egg sacs from corners, around doors and windows, and accessible exterior areas using broom or vacuum. Remove ordinary spiders safely with a container or appropriate tool; no bare-hand handling, unsafe ladders or spraying. Reduce clutter and other pest insects, seal gaps, inspect door sweeps, trim vegetation where authorized. Repeat checks during routine walkthroughs. If a potentially dangerous spider, suspected black widow, inaccessible nest, bites, or repeated infestation: keep people away and request pest professional. Seek medical advice for suspected harmful bite; emergency services for severe symptoms.

Active infestation / daily CRM log AM Check each numbered trap; record activity. Inspect affected rooms, beds, food prep and trash. Confirm safe resident arrangements.

MIDDAY Verify cleaning/decluttering, sealed laundry pathway, trap/bait condition and vendor instructions. Address new sightings promptly.

PM Recheck high-risk areas and traps; clean and reset safely. Update CRM with counts, photos, supplies used, remaining evidence and owner/ETA.

CLOSE Vendor verifies treatment and follow-up where applicable; no fresh activity over agreed monitoring period; safe resident return and clean replacement items documented.

Safety around residents Only use approved, labeled products exactly as directed, with any required training and reentry restrictions. Never place exposed poisons, spray in occupied areas, use foggers or improvised chemical treatments. Keep pesticides, bait, traps and tools inaccessible. For suspected poisoning call Poison Control at 1-800-222-1222; call 911 for severe symptoms.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Find the right piece, not any piece$t$, 'level-10-24-find-the-right-piece-not-any-piece',
  $md$# Find the right piece, not any piece

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 24 of 34.

Own the sourcing and logistics from start to finish. Check inventory before spending; inspect used furniture and make sure it suits resident needs.

The standard purchase sequence

1. Confirm need: is this a repair, a true replacement, or a decoration? Take photo and measure existing space, doorway, clearance and resident access.

2. Check other homes’ approved spare inventory via leadership, especially twin beds, frames and dressers. Arrange transfer only after stock is confirmed and site safety is protected.

3. Search Facebook Marketplace, Craigslist, OfferUp or Eco Thrift; use Walmart or Amazon delivery for new essentials and small items such as silverware or thermostats. Thermostat installation/wiring requires qualified service. Compare two or three reasonable options when possible, with dimensions and total cost.

4. Ask seller about condition, smoke, pets, odor, bed bugs, delivery and price. Request actual photos. No smoke/pet home or signs of pests, stains, tears, odor, water damage, instability or recalls. Decline uncertain or unsafe items.

5. Submit listing photo/link, seller contact only as needed, fit/condition, item cost, delivery, budget and pickup plan via CRM. Obtain approval when required. Do not pay deposits to unknown sellers.

6. Choose delivery first when reasonable (up to $50 proposed delivery allowance for a couch set). If not available, use suitable SUV/vehicle and safe helpers; coordinate approved truck or trailer with leadership if needed. Do not lift beyond ability or leave residents unsupervised.

7. Inspect at pickup, secure load, clean/disinfect with material-safe products, inspect for pests before bringing indoors. Set up and test safe placement; anchor tall furniture according to manufacturer with authorized help. Upload after photo and close.

No shortcuts around safety or purchasing controls Used items should be attractive, durable and easy to clean, never unsuitable just to hit budget. Do not use resident funds, compromise caregiver coverage, or arrange unsafe pickups. Staff can be resourceful without being pressured into unpaid or unsafe work.

A Level 10 common room Choose neutral, cleanable furnishings at the appropriate scale, with clear paths and comfortable resident seating.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Furniture & room standards$t$, 'level-10-25-furniture-room-standards',
  $md$# Furniture & room standards

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 25 of 34.

These are SSC’s usual example purchase prices, not guaranteed market prices. Apply approved authority, not a blank check; verify price and item quality.

Couch / sectional | $200–$350 set; | Used leather or easy-clean microfiber (wipeable delivery up to $50 | preferred); correct scale, condition, neutral color; leadership approval first.

Dining set | $150–$300 | Sturdy, matching table/chairs. Seating for all residents: 6 chairs for 6 residents; scale for actual population. Approval first.

Twin bed | $25 each example | Check spare stock first. Typical mattress $25, box spring components | $25, frame $25. Buy only clean, pest-free, suitable items; new mattress and box spring encasements.

Dresser | $50 typical | Tall if room is small; stable, drawers functional, 8 cubic feet drawer space per resident. Above $50 requires approval; nicer $60 options may be considered.

Nightstand | $25–$30 | Sturdy, clean and matching if possible. Verify spending authority; request approval if not covered.

Bedroom chair | Up to $25 typical | Stable upholstered chair, preferably armrests and easy-clean; recliner only if it fits safely.

32-in smart TV | Target $88 Walmart SSC standard; preapproved like-for-like replacement once proven broken at target price. Diagnose remote, batteries, input, power and network first; document.

Lamps / small items | $10 lamp typical | Eco Thrift for lamps, plates, kitchen supplies, décor and clean usable linens; modern matching styles, intact cords.

Décor | Under $10 each; | Thrift shops: neutral framed art, simple abstracts, scale larger up to $20 | and matching palette. Obtain leadership approval.

Comforter set | Under $35 | Complete matching set with linens; Walmart, Amazon or Eco Thrift examples. Clean, intact and suitable.

Sheet set | Under $10 | Walmart is a common option for a complete sheet set. Buy correct twin size; consider resident preferences.

Pillows | Amazon / Walmart | New clean supportive pillows as needed; select appropriate flame-retardant covers/fillings.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Document the transaction$t$, 'level-10-26-document-the-transaction',
  $md$# Document the transaction

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 26 of 34.

The CRM is the audit trail. Keep responsibility with the overseer even when someone else helps deliver or leadership approves.

Before money leaves the account

1. Record home and purpose; exact listing/item, photos, price, delivery, total and condition; include options and any reason for exceeding target.

2. Get required leadership approval in CRM before spending. Furniture/decor and exceptions require approval; confirmed broken like-for-like bedroom TV at standard target is an authorized exception. Dresser target authority subject to existing spending rules; above $50 requires approval.

3. Use the designated company/home account and approved payment method only. Do not use resident or personal funds. Cash withdrawal is only for approved transaction amount; upload ATM receipt with the home, date, item and approval reference.

At pickup and after delivery

1. Verify the item matches the listing, price and condition. Pay after inspection; obtain vendor/store receipt or a simple signed seller receipt: date, seller, item, amount and confirmation paid. Avoid collecting unnecessary private information.

2. Upload seller/store receipt plus ATM receipt (if cash), approved cost, delivery receipt if applicable, photo after install and remaining change returned to company per accounting rules. Never claim the same cost twice.

3. Reconcile promptly: ATM withdrawal amount minus receipt amount equals change returned or documented balance. For a vendor work order, use “Vendor finished: send bill” instead of direct vendor payment unless accounting authorizes it. Close only after verified delivery/fix and logs are complete.

Example CRM approval request Home 04 | Dining room | Six chairs needed, two unsafe removed. Marketplace set 60 × 36 in, six sturdy chairs, $210 + $35 delivery = $245. Photos attached, no smoke/pets/odor, measured doorway and clearances. Request approval; seller delivery Tuesday. Owner: overseer.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Every resident’s bedroom$t$, 'level-10-27-every-resident-s-bedroom',
  $md$# Every resident’s bedroom

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 27 of 34.

California Title 22, 22 CCR §87307(a)(2)–(3). Scale per resident, not just per room. Do not use a non-approved room or exceed licensed occupancy.

Title 22 required / individual resident Individual bed (married couples exception), good springs, clean comfortable mattress, pillows and warm lightweight bedding; flame-retardant mattress/pillow covers/fillings and rubber sheeting when needed. Chair, nightstand, reading light (lamp or equivalent) and chest of drawers per resident. Access to closet AND at least 8 cubic feet of drawer space per resident. Clean linen in good condition: blankets, bedspreads, top/bottom sheets, pillowcases, mattress pads, bath/hand towels and washcloths; enough for weekly changes and more frequently as needed; no shared towels/washcloths. Easy passage, safe access to furnishings and mobility aids; generally no more than two residents sleeping in a bedroom; bedroom not a through-passage or unapproved converted room. Protect personal belongings and resident preferences.

How to measure drawer capacity

INSIDE length × width × usable height Add each drawer’s cubic inches; divide by 1,728. Example: 5 drawers × 30 × 16 × 6 in = 8.33 cu ft.

SSC standard beyond the rule Twin beds and encasements for mattress and box spring, sturdy attractive chairs, matching nightstand/dresser, clean modern lamp and 32-inch smart TV, neutral décor, safe cords, no loose rugs or obstructed routes. Confirm needs before changing a resident’s personal furniture.

A Level 10 bedroom Comfortable bed, coordinated furnishings, adequate resident storage and clean, unobstructed paths.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: A staged, welcoming bedroom$t$, 'level-10-28-a-staged-welcoming-bedroom',
  $md$# A staged, welcoming bedroom

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 28 of 34.

Create the feel of a beautifully staged house: clean, coordinated, comfortable and simple. This is the resident’s home first; respect preferences, meaningful possessions and accessibility.

Room inspiration / coordinated neutral palette

Examples from the Level 10 Caregiver Playbook: warm neutrals, soft textiles, balanced artwork and open pathways. Use comparable room-appropriate furnishings rather than copying the exact sizes.

Warm ivory | Natural oak | Soft sage | Charcoal | Taupe

The six key bedroom pieces / plus storage Twin bed with safe mattress, box spring/appropriate foundation, frame and encasements; a neat comforter with matching linens. Make it easy to approach the bed and provide the required care. Nightstand with reading lamp; sturdy supportive chair with a clear path; dresser (per resident drawer volume plus closet); 32-inch smart TV safely mounted or on stable furniture. Keep cords out of pathways. Choose simple, complementary artwork and one or two accents. No crowded tabletops, loose rugs, excessive decorative pillows or trip hazards. Do not remove the resident’s valued possessions without permission.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Room layout, artwork & bedding$t$, 'level-10-29-room-layout-artwork-bedding',
  $md$# Room layout, artwork & bedding

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 29 of 34.

Example only: use actual measurements, mobility needs, approved room occupancy and fire clearance. Never obstruct exits, windows used for egress, or care access.

32-IN TV

LAMP + STAND | DRESSER TWIN BED CLEAR PATH CHAIR

ENTRY / EXIT ROUTE CLEAR

Scale and install art correctly

1. Select art in a matching neutral palette: warm wood, black or understated gold frames; simple abstract, botanical or landscape images. Make empty wall sections purposeful, but leave some breathing room.

2. For a standalone piece, use the center of the image around 57–60 inches above floor as a starting point (adjust for seated residents and actual room). Above a dresser, group visually with furniture; choose a piece around half to two-thirds the furniture width, not tiny or oversized. Use secure lightweight mounting; avoid heavy objects over the bed.

3. Make the bed with a clean fitted sheet on the mattress, flat sheet between resident and comforter, and comforter as the attractive top layer. Fold back or remove the comforter before sitting or lying on the bed; use the flat sheet and appropriate washable warmth. If soiled, launder immediately. Never restrict a resident’s comfort or linen needs to preserve staging.

TOO HIGH | BALANCED | TOO LOW

Illustrative comparison: connect artwork visually to the furniture below; keep it at a comfortable viewing height.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: What else to check at every RCFE$t$, 'level-10-30-what-else-to-check-at-every-rcfe',
  $md$# What else to check at every RCFE

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 30 of 34.

Use these items at every home, based on actual license, fire clearance and resident needs. Escalate safety issues immediately.

Bedrooms, common areas & accessibility Count usable beds, resident chairs, nightstands, reading lights, drawer volume and closets per resident; clean linen and extra sets. Inspect bed frames, encasements, chair legs, tall furniture anchors, cords, flooring and mobility paths. Dining seating and tableware for every resident; adaptive utensils as needed (Title 22 §87555(b)(33)–(34)). Living/activity areas comfortable and large enough; attractive décor, safe lighting and resident access. All doors, exits, hallways, outdoor walkways and stairs unobstructed; check doors/locks/gates against fire clearance; no unauthorized bedroom conversions or blocked egress. Verify smoke/CO/fire equipment, audible exit alerts and emergency lighting according to required inspection/testing plan; test chime/alarm at each exit daily.

Bathroom, kitchen, laundry & property Resident hot water 105–120°F; check grab bars at toilets, tubs and showers, nonskid bath surfaces, toilet paper/soap, leaks and functioning drains. Keep cleaning supplies inaccessible to residents. [§87303(e), §87307(a)] Kitchen: actual refrigerator/freezer temperatures, safe storage/sanitation, working appliances, enough plates/cups/utensils, clean counters and pest evidence. No sharp tools/chemicals left accessible. Laundry: clean and soiled linen separation, lint screen/sign, visible vent, backups. Check HVAC filter monthly with photos, thermostat, resident comfort, intact GFCIs and emergency lights. Confirm working telephone and internet or backup. Exterior: trip hazards, drainage, roof/water damage signs, safe steps/ramps/rails, gates, outdoor furniture and pest entry. Identify sprinkler timer and landscape/domestic shutoff valves, test zones safely, and confirm labeled electrical main. Document repairs and preventive maintenance.

Preventive kit / keep secure Metric + SAE hex keys, appropriate disposal wrench, flashlight, toilet flange plunger, gloves, bucket, tape measure, appliance thermometer, spare batteries and printed emergency contacts. No tools or cleaners accessible to residents.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Approved vendor directory$t$, 'level-10-31-approved-vendor-directory',
  $md$# Approved vendor directory

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 31 of 34.

Approved businesses may be contacted after leadership verifies the diagnosis and authorizes the service. Urgent resident safety issues are reported immediately; do not delay emergency response.

Approved vendors / provided by leadership

Repair appliances | NRN Appliance Repair 916-533-6059. Confirm symptom, model, age, warranty and photos; arrange service after approval.

Replace appliances | Caesar’s Appliances 279-444-6607. Confirm repair vs. replacement, actual 90-day warranty/invoice, model, delivery and removal arrangements after approval.

Pest control | CJ Pest Exterminator 916-215-2078. For roaches and bed bugs escalate promptly; confirm leadership approval, resident-safe treatment plan and follow-up. Staff continue prevention and monitoring.

Before and after a vendor call Record issue, diagnosis, photos, priority, safe steps attempted and requested solution in CRM. Obtain leadership go-ahead; send work order by the CRM process, not a verbal request alone. After service: verify outcome, document cost per home, submit bill to accounting and close with final photo. Always keep leadership informed if the issue persists.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Maintenance & licensing references$t$, 'level-10-32-maintenance-licensing-references',
  $md$# Maintenance & licensing references

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 32 of 34.

Authoritative regulatory, manufacturer and safety references for staff. Follow current facility-approved procedures and the exact equipment manual.

Source references / clickable 22 CCR §87307 – Personal accommodations and services Open source

22 CCR §87303 – Maintenance and operation Open source

22 CCR §87555 – General food-service requirements Open source

InSinkErator – Model-specific jam clearing Open source

Carrier – Frozen AC troubleshooting Open source

US Fire Administration – Dryer fire prevention Open source

Whirlpool – Safe manual defrost Open source

FoodSafety.gov – Food safety during power outages Open source

SMUD – Outage center and breaker safety Open source

ENERGY STAR – Monthly HVAC filter maintenance Open source

Carrier – Filter replacement and airflow arrows Open source

EPA – Indoor airPLUS technical bulletin: filtration Open source

DOE – HVAC Maintenance and Technologies, slide 51 Open source

EPA – Wildfire HVAC guidance, slide 46 Open source
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Pest control references$t$, 'level-10-33-pest-control-references',
  $md$# Pest control references

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 33 of 34.

Authoritative pest prevention and safety resources for staff and the designated pest-control vendor.

Integrated pest management / safe methods EPA – Preparing for treatment against bed bugs Open source

EPA – Integrated pest management for bed bugs Open source

EPA – Safe and legal bed bug treatment Open source

CDC – Snap trapping rodents Open source

CDC – Cleaning up after rodents Open source

UC IPM – Cockroaches Open source

UC IPM – Ants Open source

UC IPM – Spiders Open source

California Department of Pesticide Regulation – community health Open source

EPA – Mattress seam and spotting photographs, slide 32 Open source

NIA – Room-by-room fall prevention Open source

Pottery Barn – Wall art scale and placement Open source
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Level 10: Safety, utility & technology sources$t$, 'level-10-34-safety-utility-technology-sources',
  $md$# Safety, utility & technology sources

From the Level 10 Admin Overseer Playbook (Maintenance, Purchasing, Pest Control, Decorating), page 34 of 34.

Official regulations, manuals, safety guides and example reference photographs. Use actual equipment labels and home-specific procedures.

Staff reference links / clickable California Title 22 §87705(d) – dementia and exit monitoring Open source

U.S. Fire Administration – smoke alarm maintenance Open source

Kidde – replace battery and investigate intermittent chirps Open source

Connecticut DMHAS – smoke battery reference photo, p.7 Open source

Jasco – example battery-operated chime/alarm Open source

Sacramento Suburban Water District – main shutoff Open source

Henrico County – water shutoff photos, slide 6 Open source

CDC/HUD – covered breaker panel / main disconnect, Fig 11.14–15 Open source

Rain Bird – HV/HVF valve manual and photos Open source

Rain Bird – ESP-TM2 timer manual Open source

Leviton – test and reset a GFCI, photo instructions p.6 Open source

Xfinity – gateway restart; internet and phone troubleshooting Open source

HP – connect printer to Wi-Fi Open source

Xfinity Voice – troubleshoot phone calls Open source
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;
