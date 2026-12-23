-- Team Hub: the full Level 10 Caregiver Playbook (complete packet) merged with the Maintenance / Purchasing / Pest Control /
-- Decorating section already published, as ONE playbook inside the Administrative Overseer role box.
-- Content only (kb rows). Page-sized articles on purpose: the Help assistant reads the first ~3,500 characters of each match.
-- Visibility is unchanged from the category (overseers, Team Leads, Home Directors, executives). Idempotent.

update public.kb_category
   set name = 'Level 10 Caregiver Playbook',
       description = 'The complete Level 10 Caregiver Playbook: resident care, meals, safety, running a dependable home, plus the maintenance, purchasing, pest control and decorating chapter.'
 where slug = 'level-10-playbook';

update public.kb_article
   set title = 'Maintenance & Decorating: ' || substr(title, length('Level 10: ') + 1)
 where slug like 'level-10-__-%' and title like 'Level 10: %';

update public.kb_article
   set title = 'Level 10 Caregiver Playbook: start here (chapters and full document)',
       body_markdown = $md$# Level 10 Caregiver Playbook: start here

Sacramento Senior Care's complete caregiver playbook, for administrator overseers, Team Leads, Home Directors and executives. Each page is its own short article in this box, titled with its chapter, so you can open the one you need or ask the Help assistant.

## Chapters

- Welcome
- Welcoming New Residents
- Daily Resident Care & Dignity
- Resident Rights & Speaking Up
- Activities & Resident Engagement
- Dementia Care & Responding to Distress
- Family Communication
- Resident Belongings & Personal Funds
- Food Service
- Oral Care & Mealtime Safety
- Infection Prevention & Hygiene
- Medication Assistance & Documentation
- Mobility & Fall Prevention
- Nighttime Care & Overnight Routines
- Resident Safety & Incident Response
- Protecting Residents from Abuse & Neglect
- Emergency Preparedness & Evacuation
- Hospital Transfers & Coming Home
- Appointments, Outings & Transportation
- Shift Handoffs & Follow-Through
- Staffing & Call-Out Coverage
- Cleanliness & Home Upkeep
- Staff Training & Quality Checks
- Home Readiness & Licensing Visits
- Maintenance & Decorating (maintenance, purchasing, pest control, decorating, safety, utilities and technology)

The full playbook is also available as one downloadable PDF, attached to this article.
$md$
 where slug = 'level-10-admin-overseer-playbook';

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Welcome: Welcome to Level 10$t$, 'level-10-cg-002-welcome-to-level-10',
  $md$To every caregiver and leader who opens this playbook: Thank you for caring for the people who call our homes theirs. At Sacramento Senior Care, our mission is Serving God by Serving Others. In Matthew 25:35–40, Jesus speaks of feeding the hungry, giving drink to the thirsty, welcoming the stranger, clothing people in need, and caring for those who are sick or alone. He says that what we do for others, we do for Him. That is why the ordinary moments matter here: offering a drink, knocking before we enter, taking time to listen, and coming back when we said we would. OUR VISION

To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.

Level 10 means maturity, not perfection. It means doing the best we can with everything we have and where we are now, and continuing to grow. Mature caregivers take ownership, ask for help when they need it, follow through, and learn when they fall short. That never means accepting an unsafe shortcut. A Level 10 home is safe and welcoming, and its routines hold across shifts. A Level 10 caregiver knows the person, sees what needs attention, and takes responsibility for the next step. Level 10 service means residents feel known, loved, and respected, including when their preferences or beliefs differ from our own. Use this playbook on ordinary days, not just when someone is watching. Practice one thing at a time. Ask what matters to the resident, and check whether we delivered it. A home that runs well does not depend on one person being on shift. It depends on all of us doing what we say we will do.

- Mark LaBella
- Sacramento Senior Care

WELCOME LETTER
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Welcoming New Residents: The First Day Is About Welcome$t$, 'level-10-cg-005-the-first-day-is-about-welcome',
  $md$*Welcoming New Residents*

Moving in is a big change. Greet the resident as the person whose home this is, not as a checklist or a set of papers.

Illustration, not a photograph of an SSC home or resident.

**1. Greet and ask**  
Use their preferred name. Ask what would help first: quiet, their room, a visit with family or something else.

**2. Show how to get help**  
Introduce the caregiver on duty, show the resident the help method that works for them, and explain who is available tonight.

**3. Settle in and pass it on**  
Ask before touching belongings. Share preferences and open items in the approved private handoff. The next caregiver repeats back what they own.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Jesus identifies with the stranger who is welcomed. Make that welcome tangible: learn the person’s name, help them feel at home, and respect their beliefs and choices without asking them to share yours.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Welcoming New Residents: Show how life works here$t$, 'level-10-cg-006-show-how-life-works-here',
  $md$*Welcoming New Residents*

Use the resident’s preferred language and communication supports. Ask whom to involve; verify who may make decisions or receive private information.

- Start with what matters today
- Show the room, bathroom, common spaces and how to
- request help. Offer a quieter time for the rest. Introductions
- are optional; a resident can meet people at their own pace.

**1. Explain rights and house routines together**  
Explain privacy, choices, how to raise a concern and who can help. Explain actual house routines without presenting them as limits on rights. Offer the applicable rights information in a form the person can use.

**2. Explain services, food and real overnight coverage**  
Discuss everyday help, meals, food preferences and current diet instructions. Explain who is available overnight and how the resident reaches them. Describe the actual approved coverage; never promise awake or one-to-one staffing unless provided.

**3. Use teach-back without turning it into a test**  
“So I know I explained it well, can you show me how you would ask for help tonight?” Let the resident show, tell or use their preferred support. If it was not clear, explain another way.

Leave one clear next step “I’ll come back after you settle in to answer questions.” Name who will return and when. Record open follow-up in the approved private system.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Welcoming New Residents: Notice without taking over$t$, 'level-10-cg-007-notice-without-taking-over',
  $md$*Welcoming New Residents*

The administrator compares what staff observe with the admission information and approved plan. A welcome check is not a medical assessment, exam or diagnosis.

- Ask before you begin
- “Would it be okay if I ask how you usually get around and
- what helps you feel comfortable?” Explain why you are
- asking, obtain permission and offer privacy or a later
- conversation when appropriate.

**1. Notice only what you can see or hear in ordinary care**  
Record observed movement with the usual aid, hearing or language preferences, what the resident says feels comfortable, and help they ask for, when relevant and within your role.

**2. Report mismatches or a change promptly**  
If their needs differ from the plan, notify the administrator and follow the approved procedure. Do not test, undress, photograph or examine someone to create a baseline. A qualified professional directs clinical evaluation.

**3. Separate permission, observations and follow-up**  
Record what was offered, accepted or declined, the facts, whom you notified and who will verify next. Use the approved private record. If an urgent concern arises, use the home’s emergency procedure right away.

A decline is not an invitation to ask harder Acknowledge it without pressure. Offer another time if appropriate. Follow the resident’s plan and approved procedure if delaying could affect safety.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Welcoming New Residents: Make the welcome last$t$, 'level-10-cg-008-make-the-welcome-last',
  $md$*Welcoming New Residents*

These are operational coaching prompts, not legal deadlines. Carry the resident’s preferences from the first caregiver to the next, including nights and weekends.

BEFORE THE FIRST HANDOFF

First shift: make the essentials usable Show the way to get help and confirm the method works for the person. Record preferred name, communication support, routines and decisions the resident shared. Hand off only what staff need to know.

CHECK WHAT THE RESIDENT EXPERIENCED

Next shifts: follow through on one promise Ask whether the room, first meal or night routine worked for them. Offer to revisit orientation if they want. If the resident asked for space or a later check-in, respect that and return as agreed. Update only verified changes in the approved record.

CONTINUITY, NOT JUST A FIRST-DAY CHECKBOX

First week: administrator rechecks Review what settled well, what remains open and whether support matches the plan. Ask the resident privately if they want to add or change anything. Confirm one named owner and due time for each unresolved item.

Example handoff: “They prefer a quiet morning before breakfast. Tonight’s help method was shown and they demonstrated it. The agreed room-setup change is open; Maya, the incoming caregiver, will confirm it after breakfast.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Welcoming New Residents: Keep the paperwork in order$t$, 'level-10-cg-009-keep-the-paperwork-in-order',
  $md$*Welcoming New Residents*

Use the approved admission packet and verify what applies to the resident and home. This sequence does not replace the signed records.

TITLE 22 §§87456–87458

Before accepting: evaluate suitability Interview the prospective resident and responsible person, if any. Complete and document the pre-admission appraisal; obtain and evaluate a medical assessment made within the last year, signed by a licensed medical professional acting within scope. Execute the admissions agreement as part of the before-acceptance process; confirm consent and verified authority.

TITLE 22 §§87468, 87507

LIC 613C-2 AS APPLICABLE

At signing and admission: rights and copies At signing, personally advise the resident and representative, if applicable, of their rights and provide written copies. Give the applicable nondiscrimination notice, retain the signed rights acknowledgment and attach the applicable rights and abuse-reporting information to the agreement. Retain the original signed agreement and signed changes; give copies immediately upon signing. Give reasonable written house rules for acknowledgment before or at admission (HSC §1569.269(a)(13)); they cannot waive rights.

TITLE 22 §§87467, 87507

Keep the outer deadlines distinct Admission agreement: §87507(c) requires signatures and dates from the resident or representative and licensee or designee no later than seven days after admission. That outer deadline does not remove §87456’s before-acceptance requirements. Resident participation: §87467 requires agreement on services and preferences before or within two weeks after admission. Document the date, participants and roles, and agreed services and preferences. Give the written record to the resident’s regular physician, if any.

Use current medical assessment documentation (see LIC 602A). LIC 625 is a courtesy form, not a substitute for required records.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Welcoming New Residents: Give the resident the lead$t$, 'level-10-cg-010-give-the-resident-the-lead',
  $md$*Welcoming New Residents*

These are words to try, not required scripts. Ask how the person wants to be helped and keep options open.

- A room full of unpacked boxes
- “Would you like to show me what should stay close by, or would
- you rather I come back?” Ask before opening, moving or labeling
- belongings. Offer help without taking over.

- Dinner is offered, but they want quiet
- “I can tell you the meal options, or we can talk after you rest.”
- Follow the approved meal and diet plan. Confirm the next step and
- tell the next caregiver what the resident chose.

ACCESS TO HELP

The resident is unsure who helps at night Demonstrate the home’s actual approved help method and overnight coverage. “Can you show me what you would use if you need us tonight?” If it is not usable for them, tell the administrator and verify an appropriate option before relying on it.

Optional welcome touches: offer introductions, a simple welcome gift, or a preferred-name badge only if the resident wants it and the home approves. None is a condition of care.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Welcoming New Residents: What still needs follow-through?$t$, 'level-10-cg-011-what-still-needs-follow-through',
  $md$*Welcoming New Residents*

Copy these fields into the approved private record, or print for approved use and secure storage. This does not replace the resident record or admission packet.

Orientation and rights conversation Date and staff lead; written material provided; communication support and next questions.

Getting help, especially overnight Actual method demonstrated; teach-back or other check; any barrier that still needs action.

What matters to the resident Preferences they chose to share; space, meals, communication or first-night routine.

Permission and private observation What help or observation was offered, accepted or declined; objective facts; concern routed if needed.

Named owner and agreed follow-up List the next step, who owns it and when. Incoming caregiver confirms unresolved work.

Recheck / verified outcome Record what worked, what is still open, and who verified or escalated it.

Use only verified authorized contacts and approved channels for family updates or sharing.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Welcoming New Residents: Verify before promising support$t$, 'level-10-cg-012-verify-before-promising-support',
  $md$*Welcoming New Residents*

The home’s plan and staffing must meet the resident’s actual needs. Explain the coverage the person can count on, not a generic promise.

TITLE 22 §§87415, 87705

NOT A STAFFING PLAN

Night coverage depends on size and needs §87415 applies from 10 p.m. to 6 a.m. A home caring for fewer than 16 residents needs a qualified person on call on the premises. In addition, §87705(c)(2) requires an awake, on-duty night worker in such a home if a resident with diagnosed dementia is found through appraisal, reappraisal or observation to need awake supervision. Larger homes have different rules. Verify applicable requirements and demonstrate actual access to help.

CHECK §87467 AND THE APPROVED ADMISSION PROCESS

Include the right people in the services discussion Under §87467 include the resident, representative if any, facility staff, home-health agency representative if any, and others as appropriate. Verify the person’s role and scope; do not assume a family member can sign.

OUR VISION

“To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.” The welcome should carry across shifts without the resident having to explain every preference again.

OFFICIAL REFERENCES

CLICK TO OPEN

Current CDSS Title 22 RCFE regulations index

§87456: Suitability before acceptance

§87507: Admission agreements

LIC 613C-2: Private RCFE rights

§87415: Night supervision

§87705: Care of persons with dementia

§87467: Resident participation

§87466: Observation of the resident

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Daily Resident Care & Dignity: DAILY RESIDENT CARE & DIGNITY How We Help Without$t$, 'level-10-cg-013-daily-resident-care-dignity-how-we-help-without',
  $md$*Daily Resident Care & Dignity*

DAILY RESIDENT CARE & DIGNITY

- How We Help Without
- Taking Over
- Ask first. Give the resident time. Help only as much as needed.

Illustration, not a photo of an SSC resident.

OUR MISSION

MATTHEW 25:35-40

Serving God by Serving Others Jesus describes feeding the hungry, giving drink to the thirsty, welcoming the stranger, clothing those in need, caring for the sick, and visiting those in prison. He identifies with the people served: what is done for them is done for him. What that asks of us: Welcome someone by name. Offer food and drink as their plan allows. Let them choose what to wear. Be present when they feel unwell or alone. Serve people of every belief with the same respect. Offer prayer or Bible reading only if they want it; care never depends on taking part.

Our vision: Revolutionize the industry with self-sustaining Level 10 care homes, Level 10 caregivers, and Level 10 service.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Daily Resident Care & Dignity: Ask, wait, then help$t$, 'level-10-cg-014-ask-wait-then-help',
  $md$*Daily Resident Care & Dignity*

Know the resident’s care plan. Remember what matters to them: names, preferred routines, and how they hear and communicate best.

**1. Knock, introduce yourself and protect privacy**  
Knock and wait before routine entry. Ask who the resident wants present. Close the door or curtain for personal care, keep them covered and speak quietly where others cannot overhear.

**2. Explain what you are offering and ask permission**  
Say what you are about to do before touching the person or moving belongings. Offer two real options when possible. Use the person’s preferred language and communication supports.

**3. Give them time to do what they can**  
Set up what they need within reach, wait, and ask where a hand would help. Give enough time between steps. Follow the care plan for any assistance; never rush someone to finish.

**4. Check comfort and leave things where they want**  
Ask whether they are comfortable and what they would like within reach. Put belongings back as they prefer. Share a lasting preference only in the approved record or private handoff.

Speak to the resident, not around them Use the person’s preferred name. Face them, lower background noise or ask which side they hear best on. Use approved language support when helpful and address the resident directly. A pause is not permission; stop and clarify if unsure.

Meaningful roles are optional. Ask a resident who likes music to pick a song during their routine; do not make ordinary care or attention depend on saying yes.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Daily Resident Care & Dignity: Small choices change the tone$t$, 'level-10-cg-015-small-choices-change-the-tone',
  $md$*Daily Resident Care & Dignity*

Use these examples to practice what to say and what to do. Adapt the offer to each resident’s abilities, preferences and care plan.

- Getting dressed
- Avoid: “I’ll do it; we’re late.”
- Try: “Blue or green today? Want to start or have help?”
- Then: Place clean choices within reach. Let the resident
- start and help with the part they request, within their plan.

- At the table
- Avoid: “Let me feed you.”
- Try: “Would you like to start, or would you like a hand?”
- Then: Give the resident time. Provide only the support and
- food or drink specified in the care plan.

Entering a personal space Avoid: “I’m coming in.” Try: “Good morning. Is now a good time for me to come in and help?” Then: Wait for a response. If they usually want a quiet start to the day, confirm that still works for them. Keep personal conversations and care out of public view.

Illustrations show fictional people. The words are examples, not a script to force.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Daily Resident Care & Dignity: Respect the answer$t$, 'level-10-cg-016-respect-the-answer',
  $md$*Daily Resident Care & Dignity*

A decline is information. Listen to it without assuming what the person means. Follow the care plan and approved procedures when care cannot safely wait.

**1. Pause and acknowledge**  
Stop the routine action. “Okay, I hear you.” Avoid threats, trading basic care for cooperation, repeated pressure or speaking over them.

**2. Offer a real alternative or a later check-in**  
When appropriate, ask “Would you prefer after breakfast or a different way?” Give time and space. If they agree to a later check-in, return when you said you would.

**3. Use the existing escalation process when needed**  
If a delay could be unsafe, the person appears unwell, or declines continue and may affect care, follow the care plan and the home’s approved procedure. For an urgent issue, act through that procedure now; do not wait for handoff.

**4. Record what happened and what comes next**  
In the private record, note the offer, the person’s response and words if useful, the alternative or support provided, who was notified and any agreed follow-up.

COACHING CASE

ROUTINE PERSONAL CARE

A resident says, “Not right now.” Instead of “You have to,” say, “Okay. Would you like me to check after breakfast?” If their plan or current condition calls for prompt action, follow the approved procedure now rather than making up a time or promising to wait.

Never shame a resident for needing help, taking more time or declining an offer.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Daily Resident Care & Dignity: Describe what changed$t$, 'level-10-cg-017-describe-what-changed',
  $md$*Daily Resident Care & Dignity*

Caregivers are often the first to notice a change. Report what you observed rather than assigning a motive or diagnosis.

OBSERVE AND REPORT

Say what you saw, heard and did Name the time and situation, what is different from the resident’s usual routine, the person’s words if useful, your action and whom you notified. Follow the care plan and approved reporting process. Do not diagnose.

WORDS MATTER

Avoid: “They were difficult and wouldn’t eat.” Try: “At lunch they ate two bites, moved the plate away and said, ‘I don’t feel like eating.’ They usually eat most of lunch. I reported the change through the home’s approved procedure.”

Urgent concerns are not handoff items first Follow the home’s urgent or emergency procedure promptly. Give the needed update at handoff after taking the required action. Do not use a note as a substitute for escalation.

FOLLOW THROUGH ACROSS SHIFTS

Name the next action, owner and due time In the private handoff, identify what remains open, who owns it and when to check back. Incoming staff repeat it back and accept their items. The overseer follows overdue items and verifies the result.

Use only approved private records and channels. No resident details on public boards.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Daily Resident Care & Dignity: Teach dignity on a real shift$t$, 'level-10-cg-018-teach-dignity-on-a-real-shift',
  $md$*Daily Resident Care & Dignity*

Make the standard visible without making a resident feel watched. Practice personal care scenarios away from residents. Observe routine care only with appropriate privacy and permission.

**1. Demonstrate one ordinary moment**  
Model knocking, explaining and waiting long enough for a response. Show how a small setup can let the resident take the lead.

**2. Practice two responses before the shift**  
Practice an ordinary decline and an observation that needs to be reported. Ask the caregiver to say the words out loud and identify when to use the approved escalation process.

**3. Observe and give one private coaching note**  
Notice whether staff used the person’s preferred name, explained the help, offered a real choice and waited before stepping in. Name one strength and one adjustment.

**4. Verify that it carries into the next shift**  
Recheck the same skill on a later shift. Confirm the handoff names what changed and who is following up, without exposing private details.

PRINTABLE COACHING CHECK-IN

- Shift / date:
- One thing the caregiver did well:
- One phrase or action to practice:
- Who will recheck, and when:

Keep resident details out of this coaching sheet. Use the approved care record when needed.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Rights & Speaking Up: When a Resident Speaks Up$t$, 'level-10-cg-019-when-a-resident-speaks-up',
  $md$*Resident Rights & Speaking Up*

01 / FIRST RESPONSE

What you do in the first minute sets the tone. Take the concern seriously, protect privacy and make sure someone follows through.

1 / Listen without defending Pause and give the resident your attention. Ask if they would like to talk somewhere private. Say: “Thank you for telling me. What would you like me to know?” Do not argue or ask them to prove it.

2 / Check immediate safety If there is immediate danger or a medical emergency, follow the home’s emergency procedure without delay. Suspected abuse or neglect goes through the separate mandatory-reporting pathway, not only this concern process. An internal notification does not replace any individual duty to report; use the companion reporting guide and the home’s approved procedure.

3 / Ask what they want next Offer support without taking over. Ask how they want to be reached about follow-up. Explain that you will share only what’s necessary, and cannot promise secrecy when safety or reporting duties apply.

4 / Record, route and check back Write objective facts in the approved record. Tell the designated lead what still needs action. Assign an owner and check-back time, and tell the resident what to expect. Do not mark it resolved only because you sent a message.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Rights & Speaking Up: Privacy, dignity & choice$t$, 'level-10-cg-020-privacy-dignity-choice',
  $md$*Resident Rights & Speaking Up*

02 / EVERYDAY CARE

Rights show up in everyday decisions. Ask first, give real choices and treat adult residents as adults.

Protect the private moment Knock, identify yourself and wait for a response before entering, unless urgent safety requires action. Ask before moving personal belongings. Use doors, curtains and quiet voices for personal care, and discuss private matters only in appropriate places.

Offer choices that actually exist Ask when and how the resident would like help with dressing, bathing or grooming. Offer available options for meals, activities and daily routines consistent with their care plan and any documented restrictions. Do not present staff convenience as a rule.

Do not punish a preference No teasing, shaming, threats, withholding help or excluding someone because they declined, asked for changes, complained or contacted an advocate. Report possible retaliation immediately.

Try this line “Would you prefer now or after breakfast? If neither works, let’s talk about what does.” Explain any real constraint and ask the lead to help find a workable alternative.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Rights & Speaking Up: When someone says no$t$, 'level-10-cg-021-when-someone-says-no',
  $md$*Resident Rights & Speaking Up*

03 / REFUSAL

Respond to what the resident is communicating. Do not force, pressure, threaten or hide care or medication.

Acknowledge the choice Ask respectfully if they are comfortable sharing why. “Is there anything we could do differently?” Listen for privacy, timing, discomfort, a preferred caregiver or another barrier. Do not assume the reason.

Offer options without pressure If within the care plan, offer a different time or approach. If a need is urgent, the change could create a safety issue, or you are unsure of next steps, ask the designated lead promptly. Use the emergency procedure for immediate danger.

Use the right workflow Document the specific care offered and the resident’s response, actions taken, and follow-up owner. Medication refusal uses the separate medication-assistance process, including recording the actual outcome and following required notifications.

Worked example A resident declines a shower before breakfast. Respect the refusal, ask whether another time would work, and arrange the agreed option if permitted. Record the choice factually instead of writing “uncooperative.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Rights & Speaking Up: Speaking up privately$t$, 'level-10-cg-022-speaking-up-privately',
  $md$*Resident Rights & Speaking Up*

04 / ACCESS

Residents can raise concerns to staff or outside the home. Asking for help internally is not a prerequisite for contacting an outside agency.

Help the resident connect privately Provide access to the appropriate posted contact and a private way to call or meet. If asked, help with dialing or accessibility, then give privacy. Do not screen what they say, require permission or tell them to use staff first.

Community Care Licensing Division (CCLD) Residents may contact California CDSS Community Care Licensing about licensed care, rights or safety concerns. Licensing can interview residents privately. 1-844-LET-US-NO (1-844-538-8766). Email: letusno@dss.ca.gov.

Long-Term Care Ombudsman Residents may speak privately with the Long-Term Care Ombudsman for resident-directed support and help with concerns. Statewide 24/7 CRISISline: 1-800-231-4024.

Protect access, even after a complaint Do not discourage a call or change how you treat the resident afterward. Escalate suspected interference or retaliation promptly. When the resident wants an update, keep it private and explain what can be shared.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Rights & Speaking Up: Document, route & close$t$, 'level-10-cg-023-document-route-close',
  $md$*Resident Rights & Speaking Up*

05 / FOLLOW-THROUGH

Treat a concern as open until the next action is complete and the outcome has been checked.

Write observable facts Use the approved record. Include when and where, what you observed, the resident’s own words when useful, what you did, who was notified and when, and the next action. Distinguish what you saw from what someone told you.

Name an owner and check-back time Tell the designated lead promptly. Do not put private details in casual messages or public areas. At shift change, repeat the unresolved action, owner and timing to incoming staff and confirm they heard it.

Close the loop with the resident Check what was done and ask whether the response addressed the concern. If it is not resolved, explain the next step and keep it open. Do not pressure someone to say they are satisfied.

Example: Replace a label with a fact Instead of “Resident was rude about the shower,” write: “At 8:10 a.m., resident said, ‘Please ask me after breakfast.’ I offered 9:30 a.m.; resident agreed. Day caregiver will check back then.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Rights & Speaking Up: Try it with a partner$t$, 'level-10-cg-024-try-it-with-a-partner',
  $md$*Resident Rights & Speaking Up*

06 / PRACTICE

Use fictional names and role-play only. For each situation, name the first action, what to record and who owns the follow-up.

01 / A private outside call A resident asks to call the Ombudsman without staff listening. Offer private access and help only as requested. How would you respond if a coworker wanted to sit on the call?

02 / A routine preference A resident wants to wear a different outfit and declines the bath time offered. Name two respectful options and write one objective handoff.

03 / Safety and reporting A resident says someone threatened them for complaining, and says they feel unsafe right now. What immediate safety action and separate reporting pathway apply? Why is a routine note alone insufficient?

- Write a practice response
- What I would say / do first
- Who owns follow-up / what will confirm it

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Rights & Speaking Up: Coach the response$t$, 'level-10-cg-025-coach-the-response',
  $md$*Resident Rights & Speaking Up*

07 / COACH SHEET

Watch for the habits below during supervised role-play and everyday care. Correct the behavior, then have the caregiver try again.

Observable coaching checks Caregiver listens without defensiveness, offers privacy and realistic choices, responds respectfully to refusal, supports private outside contact, identifies when emergency or mandatory reporting takes priority, and documents facts plus a follow-up owner.

Debrief questions Did the resident keep control of the choice? Did we protect privacy and access? Did we recognize safety/reporting needs? Did we confirm the outcome and check back?

Mission & vision Serving God by Serving Others. Matthew 25:35-40. Revolutionize the industry with self-sustaining Level 10 care homes, Level 10 caregivers, and Level 10 service.

California references Title 22 §87468.1 | §87468.2 | §87755 | CDSS Personal Rights form LIC 613C-2 CDSS complaint hotline | California Long-Term Care Ombudsman

- Coach notes
- Caregiver / coach / date
- Skill to revisit / check-in date

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Activities & Resident Engagement: Level 10 Activities & Resident$t$, 'level-10-cg-026-level-10-activities-resident',
  $md$*Activities & Resident Engagement*

Level 10

Activities & Resident Engagement Playbook Everyday roles, activities and celebrations that help residents feel known, included and at home.

Illustration: a caregiver invites a resident to fold a towel together.

OUR MISSION

MATTHEW 25:35-40

- Serving God by Serving Others
- OUR VISION

To revolutionize the industry with self-sustaining Level 10 care homes, Level 10 caregivers, and Level 10 service. Start by listening and offering a meaningful choice every day.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Activities & Resident Engagement: How to invite someone$t$, 'level-10-cg-027-how-to-invite-someone',
  $md$*Activities & Resident Engagement*

Start with the person, not the activity. A one-to-one moment counts just as much as a group event.

**1. Find a real connection**  
Think about what the resident enjoys or used to do. Ask what sounds good today. If you are unsure, offer two simple choices.

**2. Invite them into a specific role**  
“You always pick good songs. Would you like to choose what we play first?” Ask privately or at eye level when helpful. Give them time to answer.

**3. Adjust the activity, not the person**  
Offer an easy grip, a seat at the table, a demonstration or a quieter spot. They can do a small part, watch, choose something else or pass.

**4. Thank them and follow through**  
Use the song they picked or listen to the story they offered. If they decline, say “No problem” and let it go. Offer another opportunity later if appropriate.

What staff always own Caregivers remain responsible for all work. Follow the resident’s support instructions and house safety procedures. Everyday engagement is not formal therapy. Any formal therapy is separate and individualized, with a qualified clinician; do not assign it as an activity.

On a busy day: Spend two minutes listening to a story, offer a choice of music or ask if the resident wants to help choose a table decoration.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Activities & Resident Engagement: A moment of connection$t$, 'level-10-cg-028-a-moment-of-connection',
  $md$*Activities & Resident Engagement*

A clean towel, a comfortable seat and a warm invitation are enough. The relationship matters more than a perfectly folded towel.

Invite

Do it together

- “Would you like to fold this towel with me or
- just keep me company?”

- Set one towel within reach. Demonstrate one
- fold or simply work side by side.

Follow their lead

- If they start a story, pause and listen. Let them
- choose when to stop.

Close warmly

- “I enjoyed spending time with you.” If they
- decline, thank them just the same.

Home 12 inspiration: caregiver Ellie Issa has invited residents to fold together. This illustration models a voluntary invitation, not a required chore or blanket approval.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Activities & Resident Engagement: Four easy activities$t$, 'level-10-cg-029-four-easy-activities',
  $md$*Activities & Resident Engagement*

Keep these cards in the Activity Binder. Invite a resident into one role that fits today; someone can join for only a minute.

MUSIC

10 TO 15 MIN

GARDEN

5 TO 15 MIN

Pick a song and a memory

Care for a plant

- Set out: Two familiar song options.
- Invite: Ask a music lover to choose the
- opener or introduce it.
- Adapt: Point, hum, listen or pass. If a story
- comes up, make time to hear it.

- Set out: An approved plant and a small, light
- watering cup.
- Invite: Ask a garden lover to choose which
- plant needs attention.
- Adapt: Point to the plant, look at it or water
- a little with support.

GAME

ONE TO ONE

15 TO 25 MIN

5 TO 15 MIN

Host a short game

Stories or quiet reflection

- Set out: Large-print bingo cards or an easy
- game people know.
- Invite: Ask someone who enjoys hosting to
- welcome the group or call a number with
- staff help.
- Adapt: Offer a quiet seat or skip the game.

- Set out: A photo, familiar object or short
- reading.
- Invite: Ask someone to choose a prompt or
- share a favorite memory. If they want prayer
- or Bible reading, let them choose.
- Adapt: Listen quietly, talk privately or pass.

Afterward, share one useful adjustment with the next shift. Keep private details off public boards.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Activities & Resident Engagement: Plan a week people want$t$, 'level-10-cg-030-plan-a-week-people-want',
  $md$*Activities & Resident Engagement*

Use the home’s own activity blocks. This is an example, not a schedule or a requirement for residents to attend.

DAY

SUGGESTED ACTIVITY

A SPECIFIC INVITATION

Mon

Music & memories

Choose the first song.

Tue

Plants & garden time

Choose which plant we check.

Wed

Bingo or a favorite game

Welcome the group or call a number.

Thu

Towels & conversation

Fold one towel together or pick a story.

Fri

Movie night

Pick the movie from two options.

Sat

Family get-together or theme social

Choose a song or help greet guests.

Sun

Quiet reflection or life stories

Choose a reading or share a memory.

Keep a flexible backup If the group activity does not fit, offer a smaller choice: music in a quiet spot, a one-to-one chat or time alone. Post the activity, not who participates.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Activities & Resident Engagement: Make it easy to repeat$t$, 'level-10-cg-031-make-it-easy-to-repeat',
  $md$*Activities & Resident Engagement*

A familiar monthly rhythm helps caregivers plan. Reusable kits keep the work manageable and leave room for creative touches.

CELEBRATE TOGETHER

- Plan one celebration
- Try a favorite decade, a hat day or a family social.
- Ask what residents want. Invite someone to choose
- colors, pick a song or greet guests with staff support.
- Keep a quieter option available.

READY TO REUSE

Pack simple labeled kits Music: song choices and a charged speaker. Games: large-print cards and easy-to-hold pieces. Celebrations: reusable banners, table signs and decorations. Keep supplies clean, return them to a known spot and report missing items. Use only items appropriate for the residents and the space.

CALENDAR + BINDER

Keep two things up to date Public calendar: list what is offered and when, without resident details. It can be separate from the menu. Activity Binder: keep the matching how-to card, supplies and a flexible backup. Follow the home’s posting and recordkeeping procedures.

A self-sustaining routine is caregiver-owned Caregivers keep it going and adapt it creatively. Never make it depend on resident labor.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Activities & Resident Engagement: Teach it on a normal shift$t$, 'level-10-cg-032-teach-it-on-a-normal-shift',
  $md$*Activities & Resident Engagement*

Practice the invitation out loud. Then coach one real moment kindly and privately, without asking residents to perform for an observer.

**1. Show the invitation**  
A lead models a specific invitation and shows how to adjust it: one step, a shorter time, watching or choosing another option.

**2. Practice the decline**  
Caregiver: “Would you like to choose the music?” Role-play a “no.” Respond, “No problem,” then move on without pressure.

**3. Observe and give one useful note**  
On a normal shift, notice whether the caregiver offered a specific role, waited for an answer and followed the resident’s lead. Name one thing that worked and one adjustment to try.

**4. Use the next handoff**  
Share what to repeat or change. Keep it factual and brief: “Offering two song choices worked; try a quieter space next time.” Use the home’s approved system for resident-specific information.

Three questions to check consistency Was the invitation specific to the resident? Did the caregiver respect the answer? Could the next caregiver run it from the binder?

Coaching prompt: “Your invitation was warm. Next time, offer a choice the resident can make without having to join the whole activity.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Activities & Resident Engagement: Blank activity card$t$, 'level-10-cg-033-blank-activity-card',
  $md$*Activities & Resident Engagement*

Print and add to the Activity Binder. Keep individual preferences or care instructions in the home’s approved private records.

- Activity name and approximate time
- Write a short title that can also go on the public calendar.

Set up What do we need? Where is the kit or supply? Who handles setup and cleanup?

Offer a specific voluntary role Write an invitation staff can say aloud. Match it to the resident, without naming them here.

Offer an accessible option or backup How might someone participate for a shorter time, observe, choose something else or pass?

- Close the activity
- How will staff thank the resident and reset the supplies?

What should the next shift repeat or change? Note one practical improvement. No private stories or health details on this card.

Quick check: the role is voluntary, within the person’s safe abilities and never replaces a staff duty.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Dementia Care & Responding to Distress: Respond to the person first$t$, 'level-10-cg-034-respond-to-the-person-first',
  $md$*Dementia Care & Responding to Distress*

Quick reference. Distress may communicate a need. Slow down and stay curious without treating every new change as dementia.

**1. Pause and lower the pressure**  
Stop the routine action if safe. Approach calmly from where the resident can see you; use their preferred name, words or language. Give them space and time to respond.

**2. Acknowledge the feeling and ask one question**  
“I can see this is upsetting. How can I help right now?” Listen. Check ordinary needs within your role: discomfort, noise, privacy, the bathroom, or a missing familiar aid.

**3. Offer one actual choice; respect the answer**  
Give a simple, safe choice or offer to come back later when appropriate. Follow the individual plan; do not argue, shame, threaten, force care, restrain or use medication for staff convenience.

**4. Get help for a sudden change or a safety concern**  
Use the approved procedure promptly. For immediate danger or a medical emergency, call 911 and follow dispatch. Record what you observed and carry open actions into the private handoff.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Jesus identifies with the people we serve. Patience, reassurance and help without humiliation are how a resident experiences that mission in a hard moment. Our vision: “To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Dementia Care & Responding to Distress: Make the moment easier$t$, 'level-10-cg-035-make-the-moment-easier',
  $md$*Dementia Care & Responding to Distress*

Use the resident’s familiar routines and communication preferences. Ask what seems to be bothering them, rather than assuming what their words mean.

- One voice, one idea at a time
- Approach at eye level when comfortable. Use a calm tone
- and short sentences, then wait. Reduce noise or the
- crowd if helpful. Use their preferred language and hearing
- or visual supports.

WHAT CHANGED JUST BEFORE?

Look for a need, not a label Notice what happened just before: new noise, a different caregiver, being rushed, privacy, unfamiliar surroundings, pain the person reports, hunger, thirst, fatigue or a need to use the restroom. Check only what is safe, appropriate and within your role.

REASSURE WITHOUT TAKING OVER

Choose an offer the person can accept or decline “Would you like me to sit with you, or give you some space?” Offer a familiar activity or routine if they want one. Do not crowd, surround or touch someone without permission. Do not withdraw care as a punishment.

Illustration, not a photo of an SSC resident. Never promise that a particular response will calm everyone.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Dementia Care & Responding to Distress: Bathing and toileting with dignity$t$, 'level-10-cg-036-bathing-and-toileting-with-dignity',
  $md$*Dementia Care & Responding to Distress*

Keep personal care private and explain the next step before helping. Protect coverage and safety while offering a different approach when appropriate.

BATHING DISTRESS

“I don’t want a shower.” Try: “Okay. Would you rather I come back later, or would you like to talk about a different option?” Do: Pause if safe. Check for a practical barrier such as cold, noise, timing or embarrassment. Offer choices allowed by the care plan or a familiar caregiver if available. Ask before any touch; never force or shame.

TOILETING DISTRESS

A resident pulls away when offered toilet help Try: “Would you like me to show you where the bathroom is, or would you like a moment?” Do: Protect privacy, use the resident’s preferred cue, and follow the approved level of help. Give time and allow them to do what they can. If a delay may be unsafe, get direction promptly rather than forcing care.

Follow through with the person, not just the chart If they choose another time, return as agreed. If distress is new, repeated or affecting essential care, notify the designated lead and pass along what helped or did not help.

This guide does not set bathing or toileting schedules, techniques or clinical instructions.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Dementia Care & Responding to Distress: Listen before correcting$t$, 'level-10-cg-037-listen-before-correcting',
  $md$*Dementia Care & Responding to Distress*

You can acknowledge a concern without arguing or agreeing that an unverified thing happened. Be truthful and stay with the feeling.

WANTING HOME

“I want to go home.” Try: “It sounds like you miss home. What would help you feel more comfortable right now?” Do: Offer a familiar place, person or activity if they want it, or ask if they would like help exploring what they mean. If the person is trying to leave and may be unsafe, use the individual plan and approved safety process; raise the concern promptly.

MISSING BELONGING

“Someone took my hearing aid.” Try: “I’m sorry it’s missing. Would you like help finding it?” Do: Do not dismiss the report because they have dementia or say theft occurred without facts. Ask before looking in belongings; provide approved communication support. Document the resident’s words and use the property and reporting process if indicated.

Do not block, confine or restrain as a tactic Get help and follow the resident’s plan and the approved safety or missing-person process. Do not change access, add devices or improvise restrictions on your own.

Companion chapters: Resident Belongings & Personal Funds; Resident Safety & Incident Response.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Dementia Care & Responding to Distress: Do not just call it dementia$t$, 'level-10-cg-038-do-not-just-call-it-dementia',
  $md$*Dementia Care & Responding to Distress*

Look for a change from what is usual for this person. Caregivers describe what changed; qualified clinicians determine the cause and treatment.

Immediate danger or a medical emergency? Call 911. Use the home’s approved emergency process and follow dispatch. Do not wait to diagnose the change, finish a note or tell the next shift.

EXAMPLE

A CHANGE FROM THE USUAL PATTERN

New confusion, discomfort or a different level of help If something changes suddenly or is not usual, report promptly through the approved route. Describe timing, what you observed and what the resident said. Do not label a cause, give unapproved medicine or leave an unresolved concern for handoff alone.

SAFETY RESPONSE

NO IMPROVISED WAIT

If a resident is not accounted for Start the home’s approved missing-person response promptly, maintain supervision of others, and share last known location and time with the designated lead and responders. Call 911 if there is immediate danger. See the Incident Response chapter.

OBJECTIVE NOTE

FICTIONAL

“At 5:20 p.m. the resident turned away from their usual dinner and said, ‘My mouth hurts.’ This was new to me. I reported it through the approved procedure and recorded who will follow up.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Dementia Care & Responding to Distress: Make what helped carry forward$t$, 'level-10-cg-039-make-what-helped-carry-forward',
  $md$*Dementia Care & Responding to Distress*

Practice with staff using fictional cases. Observe ordinary care only with appropriate permission and privacy, and follow up on a different shift when relevant.

**1. Demonstrate a calm approach**  
Have one person speak, use the resident’s preferred name and ask a simple question. Show how to pause or change the environment without withholding care.

**2. Practice the decline and the reapproach**  
Use a bathing, toileting or wanting-home case. Ask staff to model a reassuring sentence and a real choice, then explain when a safety concern requires escalation instead of waiting.

**3. Record what happened, not a character label**  
Write what happened just before, the resident’s words or actions, what was offered or declined, and what happened next. Note any change from usual and whom you notified and when.

**4. Coach one improvement and verify it**  
Ask for teach-back and recheck the routine on another shift. The incoming caregiver confirms any unresolved action, named owner and due time. Use approved records for private details.

- Practice words, not pressure
- “I can give you a minute, or I can sit with you. What would
- you prefer?” A choice is real only if staff respect the
- answer and follow up as agreed.

Illustration for staff coaching; real resident details stay in the approved private record.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Dementia Care & Responding to Distress: What happened? What helped?$t$, 'level-10-cg-040-what-happened-what-helped',
  $md$*Dementia Care & Responding to Distress*

Use this for fictional training or copy fields into an approved private record. Do not put resident identifiers or care details on open coaching sheets.

Home / shift / scenario or routine Was this practice or an ordinary observation with appropriate permission?

What happened just before and what was different Record time and context, including changes from the usual routine if actually known.

What the resident said or did Use exact words when useful; describe visible actions rather than assigning motives.

What we offered / accepted / declined Note the choice, response and whether the plan or safety procedure needed escalation.

Who was notified / action, owner and due time Record actual notification times and what the incoming caregiver confirmed.

- Recheck / outcome or next step
- Who verified what helped, when, and what remains open?

Avoid “difficult” or “refused everything.” Write what you saw, heard and offered.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Dementia Care & Responding to Distress: Verify dementia care guidance$t$, 'level-10-cg-041-verify-dementia-care-guidance',
  $md$*Dementia Care & Responding to Distress*

The administrator connects the resident’s observations and choices to approved care, training and qualified input. No single response fits all residents.

CALIFORNIA RCFE

PERSON-CENTERED CARE

Train for individual needs under §87705 Use current dementia care requirements for staff training and resident safeguards. Teach communication, supportive routines and what to report. Verify required supervision against assessed or observed needs. A dementia diagnosis is not permission for blanket restrictions.

CALIFORNIA RCFE

DO NOT TURN CAREGIVER OBSERVATION INTO DIAGNOSIS

Observe, notify and reappraise as needed §87466: observe regularly, provide appropriate help for unmet needs, document changes and bring them to the attention of the physician and responsible person if any. §87463: update the written appraisal for significant change or at least every 12 months, whichever comes first. For a significant change, notify the appropriate licensed professional, resident and representative as applicable immediately or as soon as reasonably possible. Document follow-up.

OFFICIAL REFERENCES

CLICK TO OPEN

- CDSS: Dementia care in California RCFEs and current guidance
- Title 22 §87705: Care of persons with dementia
- Title 22 §87463: Reappraisals
- Title 22 §87466: Observation of the resident
- NIA: Communicating with a person who has Alzheimer’s disease
- NIA: Bathing, dressing and grooming
- NIA: Coping with agitation, aggression and sundowning

Sources checked November 2026. NIA materials are caregiver resources, not a clinical protocol or California licensing rule.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Family Communication: How We Keep Families Informed$t$, 'level-10-cg-042-how-we-keep-families-informed',
  $md$*Family Communication*

Families should hear from a person who knows what happened, respects the resident’s choices and follows through when they say they will.

**1. Listen before you answer**  
Ask what the person is worried about. Acknowledge the concern without guessing why it happened. Remember whose choices and information are at the center: the resident’s.

**2. Verify who can receive an update**  
Use the home’s approved process and current authorized contacts. Check what may be shared and respect the resident’s documented preferences. Use an approved channel and a private setting.

**3. Share what you know. Say what you don’t.**  
Use plain facts and the resident’s words where appropriate. Explain what staff did and what happens next. Never speculate, promise an outcome or discuss other residents.

**4. Name the callback owner and agree on when**  
If the update is not complete, name who will call, agree on a time and record both. Transfer open items at shift change; the incoming caregiver confirms. The overseer follows overdue items and verifies closure.

Urgent concerns: act through the existing procedure now Do not wait for a routine callback or a shift change. Follow the home’s approved escalation process promptly and handle family updates through the designated route.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Jesus identifies with the people who receive care. Listen to a worried family while honoring the person at the center of the conversation. Our vision: “To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Family Communication: Listen and give a useful update$t$, 'level-10-cg-043-listen-and-give-a-useful-update',
  $md$*Family Communication*

Families often want to know what life feels like for the resident. Ask what the resident wants shared, and use details you are allowed to share.

CONCERN ABOUT LONELINESS

“I’m worried they’re lonely.” Say: “I hear how much this matters. What have you been hearing from them?” Do: Check privately with the resident. Ask what kind of company, contact or activity they would enjoy, or whether they want some quiet time. Report any meaningful change through the approved process. Follow through: After verifying authorization, tell the family what you can confirm, or agree who will call back and when.

EVERYDAY ROUTINE UPDATE

“How has their morning routine been?” Say: “They asked for a quieter start this morning and chose breakfast after some time in the living room.” Share only if authorized and true. Do: Keep the resident’s preference in the approved private record. If the family suggests something new, ask the resident rather than promising the change. Instead of: “They’re doing great,” share one specific, relevant observation.

Make room for the resident’s own voice Ask whether the resident would like to speak or send a message themselves, have help, or keep the matter private. Support their preference through the home’s approved process.

Level 10 service: Attention means listening without dismissing a concern, and following up even when the answer is not yet complete.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Family Communication: When trust is on the line$t$, 'level-10-cg-044-when-trust-is-on-the-line',
  $md$*Family Communication*

A missed promise calls for ownership. An unverified request calls for a clear boundary. You can be warm without sharing what you should not.

MISSED CALLBACK

“Nobody called me back.” Say: “I’m sorry we missed the time we agreed on. Let me check what we know and who can help.” Do: Check the record and verify the recipient. If you cannot answer now, confirm a named owner and agree on a callback time the team can keep. If a shift change is coming, hand it off and get confirmation. Close the loop: Call at the agreed time even if the answer is still pending; give the next step without guessing.

RELATIVE OR CALLER NOT YET VERIFIED

“I’m family. Just tell me how they’re doing.” Say: “I understand why you’re asking. I can’t confirm or discuss anyone’s care unless I verify who may receive an update. I can take a message through our usual process.” Do: Do not assume authorization from a relationship claim, caller ID or tone. Follow the approved verification process or route the request to the overseer. Do not confirm residence, care or contact details while authorization is unclear.

Use approved channels, not convenient ones If you are unsure who may receive the information or how much you may share, pause and check. Do not send private details through personal accounts, unapproved group messages or public boards.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Family Communication: Give every callback an owner$t$, 'level-10-cg-045-give-every-callback-an-owner',
  $md$*Family Communication*

Use the approved private record or communication log. This is a field guide, not a separate system. Print only where your home approves secure use and storage.

Contact and authorization Date/time; who contacted us; how authorization and channel were verified.

What was asked and what we observed Write the concern and specific observations; avoid labels, motives or diagnoses.

- What we said or did
- Record what was shared or escalated, and to whom; be factual.

Next action, named owner and agreed time Record the name and the agreed callback date/time, not just “next shift.”

Incoming confirmation Who confirmed understanding or accepted the action when the shift changed?

Outcome and closure Record contact or attempt, next agreed step if still open, and who verified closure and when.

Still open? Give the incoming caregiver the action, owner and agreed time. The overseer follows overdue items and verifies the result before closure.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Family Communication: Practice, then verify$t$, 'level-10-cg-046-practice-then-verify',
  $md$*Family Communication*

Start with a short role-play away from residents. Coach for calm words, safe boundaries and callbacks families can count on across shifts and weekends.

**1. Demonstrate both parts of the conversation**  
Show how to acknowledge a real concern and set a clear next step. Model what the handoff and approved record sound like, not just what the caller hears.

**2. Role-play one concern and one boundary**  
Pair up. One person plays a worried caller or an unverified relative. The other practices the response, documents the next step and hands it to the incoming caregiver, who repeats it back.

**3. Observe and coach privately**  
Ask: Did staff verify what could be shared? Did they share observations rather than assumptions? Is there a named owner and agreed callback time? Give one strength and one improvement.

**4. Recheck at the next appropriate shift**  
Review an approved record for an open or recently closed callback. For anything overdue, coordinate the next step. Confirm what actually happened before closing it.

PRINTABLE COACHING CHECK-IN

NO RESIDENT DETAILS

- Skill practiced:
- One phrase or action to improve:
- Who will recheck, and when:

A dependable caregiver keeps the promise; a dependable home makes sure it survives the shift change.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Belongings & Personal Funds: Protect what belongs to them$t$, 'level-10-cg-047-protect-what-belongs-to-them',
  $md$*Resident Belongings & Personal Funds*

Quick first-day reference. A hearing aid, favorite photo or spending money is part of someone’s daily life. Ask what matters and keep their choices at the center.

**1. Inventory together on day one**  
Use the approved itemized inventory process. Ask the resident or verified representative to review the belongings with you. Use LIC 621 for the property and valuables entrusted to the facility, record accurately and provide the copy.

**2. Ask before labeling or moving anything**  
Explain how identification helps prevent loss. Ask about their preferences for a label and where items should go. If they decline a marking method, record that and ask the administrator for a respectful alternative.

**3. Offer choices rather than imposing limits**  
Explain SSC’s advice to avoid bringing valuables worth $100 or more when practical. It is not a ban, condition of care, waiver of rights or limit on the facility’s duties. Explain approved safekeeping choices if they keep an item.

**4. Never take over the resident’s money informally**  
If asked to receive, store or spend funds, confirm the approved home process and the authorized person first. Document through that route with receipts; do not use a personal account, payment app or wallet.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Jesus identifies with the people we welcome and care for. Respect what is theirs, listen before acting, and follow through when something goes missing. Our vision: “To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Belongings & Personal Funds: Inventory belongings together$t$, 'level-10-cg-048-inventory-belongings-together',
  $md$*Resident Belongings & Personal Funds*

An itemized record helps the resident and the next shift know what came in, where things are and whether the facility agreed to hold anything.

DAY-ONE PERSONAL PROPERTY INVENTORY

Record what was actually seen Record description, quantity, location and date. Under the required inventory process, write in ink, have the facility and resident or representative witness it, and provide a copy. Distinguish what the resident keeps from what the facility holds.

OFFICIAL RECORD AND RECEIPT

Use LIC 621 for entrusted property Follow the form instructions for signatures on each entry. Explain if the resident does not sign; never sign in their name. Give the resident a copy and keep a copy in the approved private record. Use a dated removal entry and obtain required signatures when entrusted property leaves.

KEEP THE INVENTORY CURRENT

Update it when things change Use the approved written-request process for additions or removals and verify who is requesting. Date and jointly witness additions in ink where required. Ask before labeling a device. Do not engrave, alter or move it without the appropriate approval or qualified help. Record where the resident wants items they use daily.

A photo is not a substitute for the written record. Keep any storage or property records private.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Belongings & Personal Funds: Explain the advice and the options$t$, 'level-10-cg-049-explain-the-advice-and-the-options',
  $md$*Resident Belongings & Personal Funds*

Residents keep a say over their belongings. Advice about expensive items is meant to prevent loss, not make it harder to feel at home.

SAY IT WITH CHOICE

“We generally suggest leaving valuables worth $100 or more somewhere safe if that works for you. If you want to keep it here, let’s talk through how you’d like to identify it and what safekeeping options the home has.”

SUPPORT ACCESS AND INDEPENDENCE

Keep everyday aids usable A hearing aid or other necessary device is not just a valuable. Keep it available as the resident needs it, and ask where they want it when not in use. Do not remove necessary equipment because of its price or place it out of reach without an approved reason.

CHOICE, CUSTODY AND RECEIPTS

Safekeeping and possession are not the same Offer approved secure storage when requested. If the resident keeps the item, note their choice and explain current options. If the facility accepts it, use the approved custody and receipt process. Never treat a person’s choice as a release of the facility’s responsibilities.

The administrator explains the home’s theft and loss policy at admission and checks applicable legal safeguards. Keep the resident involved rather than discussing their property over their head.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Belongings & Personal Funds: The resident’s money stays theirs$t$, 'level-10-cg-050-the-resident-s-money-stays-theirs',
  $md$*Resident Belongings & Personal Funds*

Residents may manage their own funds; a deposit is not required. Ask what help they want. A family relationship does not give someone authority over the money.

**1. Verify the authority before accepting funds**  
If the home is not approved or set up to safeguard cash, do not accept it informally. Ask the administrator to verify the resident’s choices, documented needs and the verified representative’s authority where applicable.

**2. If entrusted, issue a receipt and safeguard it**  
The approved handler documents the amount and date, gives the appropriate receipt, and uses approved secure storage or account procedures. Keep resident funds separate from facility and personal funds and from other licensed homes’ funds.

**3. Record each transaction and keep the balance current**  
Use the approved resident ledger, such as LIC 405 where used. Record income and expenses separately, keep supporting receipts in order, and obtain signatures or acknowledgments as applicable. Recheck any discrepancy instead of filling it by guesswork.

**4. Never spend or withhold money on your own**  
Do not borrow, lend using resident funds, make an unauthorized purchase or pay for a basic service already included. Do not use staff payment apps, personal accounts or personal shopping as a workaround. Route a disputed charge or access issue promptly.

Administrator checkpoint The facility generally need not handle residents’ cash. If it admits a resident documented as unable to manage cash, it must safeguard it as required. Verify the home’s LIC 400 affidavit, applicable bond and safeguards before handling funds.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Belongings & Personal Funds: Receive or spend with permission$t$, 'level-10-cg-051-receive-or-spend-with-permission',
  $md$*Resident Belongings & Personal Funds*

Keep a real trail: who approved the action, what actually came in or went out, and how the resident was told.

CASH DROP-OFF

A family member drops off cash Say: “Thanks for bringing it. We’ll confirm the resident’s preference and the approved way to receive it before anyone takes custody.” If accepted by an authorized handler, verify and document the amount, provide the receipt and use approved secure custody. Do not leave cash in a drawer or move it through a staff account.

RESIDENT PURCHASE REQUEST

A resident asks for a personal purchase Say: “What would you like me to help with? Let’s confirm the item and total before anything is spent.” Verify the resident’s or appropriate representative’s authorization and use only the approved purchasing route. Record the amount, keep the store receipt, return any change and show the resident what happened.

Teach-back: which step is missing? “The item arrived, but there was no receipt or ledger entry.” Ask who verifies the actual transaction, how the resident will receive an update and who owns the correction.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Belongings & Personal Funds: Act without assuming theft$t$, 'level-10-cg-052-act-without-assuming-theft',
  $md$*Resident Belongings & Personal Funds*

A missing item is not proof of theft. Take the resident seriously, protect their access to care, and never let an inventory check delay a required report.

PRACTICE

MISSING HEARING AID

“I can’t find my hearing aid.” “I’m sorry it’s missing. Where would you like us to look first?” Ask permission before checking belongings. Confirm the last known location, document the facts, notify the administrator and arrange approved communication support. Agree who will update the resident and when.

ADMINISTRATOR

DISTINCT LOSS AND THEFT DUTIES

Facility theft and loss: track both clocks HSC §1569.153 and Title 22 §87218: document lost or stolen resident property valued at $25 or more within 72 hours of discovery. Report to local law enforcement within 36 hours when the administrator has reason to believe property with a current value of $100 or more was stolen. Use the approved theft/loss record, such as LIC 9060.

PERSONAL MANDATED REPORTING

EARLIER CLOCKS STILL APPLY

Suspected financial abuse: no dollar minimum If facts give reasonable suspicion of abuse, follow WIC §15630 promptly. Do not wait for a search or internal investigation. The theft/loss thresholds do not replace or delay this duty. See Level 10 Protecting Residents from Abuse & Neglect, pages 4–6, for reporting lanes and separate forms.

For safety concerns, use the approved escalation procedure without waiting for the property issue to close.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Belongings & Personal Funds: Leave a reliable record$t$, 'level-10-cg-053-leave-a-reliable-record',
  $md$*Resident Belongings & Personal Funds*

Copy into the approved private record, or use this page for fictional practice. Do not use it in place of LIC 621, the approved ledger or a reporting form.

- Home / date / task or request
- Note inventory entry, safekeeping, purchase, return or missing item.

What the resident chose / authority checked Record consent or instructions and verify the applicable role if another person is involved.

What was actually seen, received or spent Record specific description, quantity or amount and time. Label uncertain information as unknown.

Where it was recorded / receipt or copy provided Use the approved inventory, custody log, ledger or theft/loss record as applicable.

Open action / owner / agreed time Hand off unresolved issues privately. Include who will update the resident and when.

Recheck and closure Record what was verified, who checked it and when; keep any separate reporting action visible.

Never put bank details, uploaded receipts or resident identifiers on an open staff board.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Belongings & Personal Funds: Teach the limits and verify$t$, 'level-10-cg-054-teach-the-limits-and-verify',
  $md$*Resident Belongings & Personal Funds*

Practice a cash drop-off or missing-item call, then sample an actual authorized record. Verify that the resident’s choice, custody and receipts agree.

PRACTICE

RECHECK ON ANOTHER SHIFT

Practice an honest, respectful response Ask staff to show how they offer a copy of the inventory and how they would ask before labeling. Then ask: “What if a family member leaves cash or a resident asks for a purchase?” Listen for verified authority, no informal custody, a receipt and an agreed follow-up.

ADMINISTRATOR FOLLOW-THROUGH

Review disputes and returns case by case The administrator verifies signed receipts for releases and the facts of a loss. If the facility failed to make reasonable safeguarding efforts, §87218 requires reimbursement or replacement at current value. Do not assume the result or ask for a waiver.

OFFICIAL REFERENCES

CLICK TO OPEN

LIC 621: Personal property

LIC 405: Safeguarded cash resources

LIC 9060: Theft and loss record

§87217: Cash and property safeguards

Title 22 §87216: Bonding

Title 22 §87218: Theft and loss

HSC §1569.153: Theft and loss program

WIC §15630: Mandated abuse reporting

Sources checked November 2026. Use the current approved facility procedures for your role.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Food Service Playbook$t$, 'level-10-cg-055-food-service-playbook',
  $md$*Food Service*

Menus, recipes, grocery ordering and dinner service. The plan rotates two weeks of meals.

Dinner service

Week 1 menu and illustrated recipes

Week 1 dinner plating reference

Week 2 menu and illustrated recipes

Walmart grocery ordering

Week 1 Walmart shopping list

Week 2 Walmart shopping list

Level 10 at the Table: cookbook concept

Walmart prices are estimates. Confirm availability, delivery and checkout totals when ordering. The hardcover cookbook pages are a concept, not operating guidance. No rollout is scheduled.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Level 10 Dinner Service (1 of 2)$t$, 'level-10-cg-056-level-10-dinner-service-1-of-2',
  $md$*Food Service*

Sacramento Senior Care · One-home pilot

Dinner is a time to enjoy a good meal together. Help each resident feel welcome and find a way to take part that suits them.

Illustrative image

Before dinner

**1. Check the menu and each resident’s current diet, texture, and**  
- assistance instructions. Know what backup meal you can offer if
- someone wants a different option.

**2. Use the recipe card to prep ahead. Write the menu on the chalkboard or**  
announce it. Set a clean table with real plates, utensils, napkins, and drinks ready according to each resident’s instructions.

**3. Personally invite residents to the table. Offer help freshening up if**  
they’d like it. Encourage each person to take part in a way they might enjoy, such as setting out napkins, choosing music, or sharing a memory. Respect their choice if they decline.

LEVEL 10 PLAYBOOK / ONE-HOME PILOT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Level 10 Dinner Service (2 of 2)$t$, 'level-10-cg-057-level-10-dinner-service-2-of-2',
  $md$*Food Service*

Sacramento Senior Care · One-home pilot

Serve dinner

**4. Give each plate a quick look before serving. Arrange the food neatly,**  
- even when the meal is simple. Check that each resident gets the right
- meal and assistance.

**5. Start a conversation the table can join. On a theme night, use the**  
- decorations and music to set the mood. Give residents time to eat and
- enjoy one another’s company.

After dinner

**6. Ask what residents enjoyed or would change. Note any substitutions,**  
- concerns, or feedback the next shift should know about. Reset the
- dining area.

Overseer check Show the team the routine, then observe a weekday dinner and a weekend dinner on different shifts. Check that meals and assistance match resident instructions, the table is ready, and caregivers personally encourage participation. Ask a resident how dinner felt. If something slips, coach it and check the next dinner. Record what held and what still needs work.

LEVEL 10 PLAYBOOK / ONE-HOME PILOT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Week 1 Menu & Recipe Cards$t$, 'level-10-cg-058-week-1-menu-recipe-cards',
  $md$*Food Service*

7 servings per meal / 6 residents + 1 caregiver / 21 meals and one backup

WEEKLY OVERVIEW / SELECT A MEAL FOR ITS RECIPE Follow each resident’s dietary, texture and assistance instructions. Invite participation and respect a decline.

DAY

BREAKFAST

LUNCH

DINNER

Monday

Oatmeal, banana and yogurt

- White bean and vegetable soup, toast
- and apple

- Lemon chicken, roasted potatoes and
- carrots

Tuesday

Scrambled eggs, toast and orange

Chicken and vegetable rice bowls

- Chicken and black bean tacos, cabbage
- slaw and corn

Wednesday

Yogurt, oats and apple

- Egg salad sandwiches, cucumber and
- fruit

- Turkey meatloaf, mashed potatoes and
- green beans

Thursday

- Toasted waffles, sausage, fruit and
- milk; syrup on the side

Lentil and carrot soup, toast and fruit

Turkey tomato penne with broccoli

Friday

Eggs, toast and fruit

- Black bean and cheese quesadillas,
- cabbage slaw

- Lemon-baked white fish, rice and green
- beans

Saturday

Yogurt, oats and fruit

- Turkey and tomato pasta bake with
- vegetables

Chicken vegetable stir-fry with rice

Sunday

Vegetable omelet, toast and fruit

- Chickpea salad sandwiches,
- cucumbers and fruit

- Slow-cooked chicken and white bean
- stew, whole-grain toast

Backup dinner: page 23 / Weekly prep and grocery cross-check: page 24 Weekly grocery target: $300–$350 for all meals before delivery. See the Walmart lists for estimates.

WEEK 1 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Oatmeal, banana and yogurt$t$, 'level-10-cg-059-oatmeal-banana-and-yogurt',
  $md$*Food Service*

MONDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Set out seven bowls. Peel and slice bananas just before serving. Keep yogurt chilled.

MAKE IT

1. Bring water to a boil in a large pot.

2. Stir in oats; simmer about 5 minutes, stirring, until tender.

3. Portion into bowls and serve with banana and yogurt.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 3½ cups rolled oats
- 7 cups water
- 4 bananas
- 3½ cups plain Greek yogurt

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Serve warm oatmeal in bowls, with banana and a ½-cup yogurt portion beside it. INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys hosting to set out clean spoons. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: White bean and vegetable soup, toast and apple$t$, 'level-10-cg-060-white-bean-and-vegetable-soup-toast-and-apple',
  $md$*Food Service*

MONDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Drain and rinse beans. Wash produce. Dice carrots and onion.

MAKE IT

1. Soften onion and carrots in oil over medium heat for 5 minutes.

**2. Add broth, beans, green beans and garlic powder; simmer 20 minutes, until carrots**  
are fork-tender.

3. Toast bread and slice apples just before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 3 cans no-salt-added white beans (15 oz each)
- 6 cups low-sodium broth
- 2 cups diced carrots
- 2 cups chopped frozen green beans
- 1 cup diced onion
- 1 Tbsp oil
- 1 tsp garlic powder
- 7 slices whole-grain bread
- 4 apples

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Ladle soup into bowls. Set toast and ½ apple on a side plate.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who likes welcoming others to announce the soup at the table. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Lemon chicken$t$, 'level-10-cg-061-lemon-chicken',
  $md$*Food Service*

MONDAY / 7 SERVINGS / ROASTED POTATOES & CARROTS

PREP AHEAD

Thaw the chicken in the fridge. Cut potatoes and carrots into roughly 1-inch pieces. Keep raw chicken separate from produce. COOK

1. Heat the oven to 425°F. Set out two sheet pans.

**2. Toss potatoes and carrots with 2 Tbsp oil and half the seasonings. Spread out**  
on one pan and roast for 15 minutes.

**3. Coat the chicken with 1 Tbsp oil, the remaining seasonings and lemon juice. Put**  
it on the second pan and roast.

**4. Check the center of the thickest pieces with a thermometer: chicken must**  
reach 165°F. Vegetables are ready when a fork slides in easily.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

2½ lb boneless, skinless chicken breasts

TEMPERATURE CHECK: CHICKEN 165°F

2½ lb potatoes

Use a food thermometer. Before plating, follow each resident’s dietary, texture and assistance instructions.

- 1½ lb carrots
- 3 Tbsp oil, divided
- 2 lemons, juiced
- 2 tsp garlic powder
- 1 tsp dried oregano; pepper to taste

PLATE

Slice the chicken. Place it beside separate groups of potatoes and carrots on a real plate. INVITE A RESIDENT TO HELP

Invite a resident who likes hosting to help set out napkins. Respect a decline.

- Food safety: FoodSafety.gov safe minimum internal temperatures.
- WEEK 1 / PILOT DRAFT

- 04 01
- / 24/ 02
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Scrambled eggs, toast and orange$t$, 'level-10-cg-062-scrambled-eggs-toast-and-orange',
  $md$*Food Service*

TUESDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Peel and divide oranges. Crack eggs into a clean bowl and whisk with milk.

MAKE IT

1. Heat oil in a nonstick skillet over medium-low heat.

2. Add eggs and stir gently until fully set with no liquid egg, 160°F.

3. Toast bread while eggs cook and serve right away.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 14 large eggs
- ¼ cup milk
- 1 Tbsp oil
- 7 slices whole-grain bread
- 4 oranges

CHECK BEFORE SERVING Cook until both yolks and whites are firm; mixed egg dishes must reach 160°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Place a soft mound of eggs, toast and orange pieces in separate groups. INVITE A RESIDENT TO TAKE PART

Invite a resident who likes setting the table to lay out clean napkins. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Chicken and vegetable rice bowls$t$, 'level-10-cg-063-chicken-and-vegetable-rice-bowls',
  $md$*Food Service*

TUESDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Cut chicken with a separate board from other foods. Set out seven bowls.

MAKE IT

1. Cook rice according to the package.

**2. Heat oil; add chicken and garlic powder and cook in batches until thickest pieces**  
reach 165°F.

3. Cook vegetables per package and toss with chicken and lemon juice.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 2 lb boneless skinless chicken
- 2 cups dry brown rice
- 4½ cups water, or as package directs
- 4 cups frozen mixed vegetables
- 1 Tbsp oil
- 1 lemon, juiced
- 1 tsp garlic powder

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Spoon rice into bowls and top with chicken and vegetables.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys music to choose the lunch playlist. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Taco Tuesday$t$, 'level-10-cg-064-taco-tuesday',
  $md$*Food Service*

TUESDAY / 7 SERVINGS / CHICKEN & BLACK BEAN TACOS

PREP AHEAD

Thaw the chicken in the fridge. Shred the cabbage; drain and rinse the beans. Keep raw chicken separate from the slaw. COOK

1. Cut chicken into bite-size pieces. Toss with cumin and mild chili powder.

**2. Heat 1 Tbsp oil in a skillet over medium-high heat. Cook the chicken in batches**  
if needed. Check the thickest pieces with a thermometer: 165°F.

**3. Warm the beans and tortillas. Cook the corn according to its package**  
directions.

**4. Toss cabbage with lime juice and 1 Tbsp oil. Fill each tortilla with chicken and**  
beans.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

2 lb boneless, skinless chicken breasts

TEMPERATURE CHECK: CHICKEN 165°F

2 cans black beans (15 oz each), drained

Use a food thermometer. Before plating, follow each resident’s dietary, texture and assistance instructions.

- 14 small soft tortillas
- 1 small cabbage, shredded
- 1 lb frozen corn

PLATE

2 limes, juiced; 2 Tbsp oil, divided

Set two tacos on each plate, with slaw and corn alongside. Adapt the plate as needed for the resident.

2 tsp cumin; 2 tsp mild chili powder

INVITE A RESIDENT TO HELP

Invite residents to pick the music or share a favorite dinner memory. Respect a decline.

- Food safety: FoodSafety.gov safe minimum internal temperatures.
- WEEK 1 / PILOT DRAFT

- 07 02
- / 24/ 02
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Yogurt, oats and apple$t$, 'level-10-cg-065-yogurt-oats-and-apple',
  $md$*Food Service*

WEDNESDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Wash and grate or finely dice apples. Keep yogurt refrigerated at 40°F or below.

MAKE IT

1. Set out seven bowls with ¾ cup yogurt each.

2. Stir ¼ cup oats into each bowl and let soften for 5 minutes.

3. Top each with apple and a little cinnamon; serve promptly.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 5¼ cups plain Greek yogurt
- 1¾ cups rolled oats
- 4 apples
- ½ tsp cinnamon

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Show the apple clearly on top and serve in individual bowls.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who likes sharing recipes to tell the table a favorite apple dish. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Egg salad sandwiches, cucumber and fruit$t$, 'level-10-cg-066-egg-salad-sandwiches-cucumber-and-fruit',
  $md$*Food Service*

WEDNESDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Wash cucumbers and peel oranges. Use store-bought mayonnaise; keep prepared salad at 40°F or below. MAKE IT

**1. Cover eggs with water, bring to a boil, then cover off heat 12 minutes. Chill fully in**  
ice water.

2. Peel and chop hard-cooked eggs; mix with mayonnaise and mustard.

3. Make seven sandwiches; slice cucumbers and portion oranges.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 14 large eggs
- ½ cup mayonnaise
- 1 tsp mustard
- 14 slices whole-grain bread
- 2 medium cucumbers
- 4 oranges

CHECK BEFORE SERVING Cook eggs until whites and yolks are firm; keep egg salad at 40°F or below until service. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Cut each sandwich in halves with cucumber and fruit beside it.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who likes being a host to place clean napkins by the plates. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Turkey meatloaf, mashed potatoes and green beans$t$, 'level-10-cg-067-turkey-meatloaf-mashed-potatoes-and-green-beans',
  $md$*Food Service*

WEDNESDAY / DINNER / 7 SERVINGS

PREP AHEAD

Heat oven to 375°F. Line a rimmed pan, cut potatoes into 1-inch chunks and trim beans. Keep raw turkey separate from sides. MAKE IT

**1. Mix turkey, eggs, crumbs, 1/2 cup milk, onion and pepper just until combined. Form**  
two equal loaves on the pan and spread ketchup over them.

2. Bake 35–45 minutes, until both centers reach 165°F. Rest 5 minutes before slicing.

**3. Cover potatoes with water and boil until fork-tender, 15–20 minutes. Drain and**  
mash with the remaining milk and butter.

4. Steam beans 6–9 minutes until tender; drain and portion.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 2 lb ground turkey
- 2 large eggs
- 3/4 cup plain breadcrumbs
- 1/2 cup milk for the meatloaf
- 1/2 cup finely diced onion
- 1/4 cup ketchup
- 1/2 tsp black pepper
- 2 1/2 lb Yukon Gold potatoes
- 1/2 cup milk for the potatoes
- 2 tbsp unsalted butter
- 1 1/2 lb green beans

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Divide each side into seven portions. Serve the sliced meatloaf alongside a scoop of mash and a pile of beans. INVITE A RESIDENT TO TAKE PART

Invite residents to help fold napkins or wash the beans before cooking, away from raw turkey. Respect a decline. Food safety: FoodSafety.gov minimum internal temperatures. WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Toasted waffles, sausage, fruit and milk; syrup on the side (1 of 2)$t$, 'level-10-cg-068-toasted-waffles-sausage-fruit-and-milk-syrup-on-th',
  $md$*Food Service*

THURSDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Wash fruit. Keep milk cold. Check sausage and waffle package heating instructions.

MAKE IT

1. Heat sausage according to package directions until hot throughout.

2. Toast waffles according to package directions; slice fruit just before serving.

3. Pour ½ cup milk each; put syrup in seven small cups, about 1½ tsp each.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 14 frozen waffles
- 7 fully cooked breakfast sausage links
- 4 bananas
- 3 apples
- 3½ cups milk
- ¼ cup maple syrup

CHECK BEFORE SERVING Use fully cooked sausage and follow the package directions to heat it. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Serve two waffles, one link and mixed fruit per plate; put milk and syrup alongside. INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys hosting to set a clean syrup cup at each place. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Lentil and carrot soup, toast and fruit$t$, 'level-10-cg-069-lentil-and-carrot-soup-toast-and-fruit',
  $md$*Food Service*

THURSDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Sort and rinse lentils; wash and dice carrots. Cut fruit just before serving.

MAKE IT

1. Soften onion and carrots in oil 5 minutes.

**2. Add lentils, garlic powder and broth. Simmer 30–35 minutes until soft; add water if**  
thick.

3. Toast bread and portion the apples.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 2 cups dry brown lentils
- 7 cups low-sodium broth
- 2 cups diced carrots
- 1 cup diced onion
- 1 Tbsp oil
- 1 tsp garlic powder
- 7 slices whole-grain bread
- 4 apples

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Ladle soup into bowls and place toast and fruit on a side plate.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys talking about food to describe a favorite homemade soup. Respect a decline. Food safety: FoodSafety.gov minimum internal temperatures. WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Turkey tomato penne with broccoli$t$, 'level-10-cg-070-turkey-tomato-penne-with-broccoli',
  $md$*Food Service*

THURSDAY / DINNER / 7 SERVINGS

PREP AHEAD

Chop onion and garlic, cut broccoli into even florets, and put a large pot of water on to boil.

MAKE IT

1. Cook penne according to the package and drain.

**2. Heat oil in a large skillet. Soften onion about 4 minutes; add garlic and turkey and**  
cook, breaking up the meat, until turkey reaches 165°F.

**3. Stir in marinara, diced tomatoes and Italian seasoning; simmer 10 minutes, then**  
fold in the pasta.

4. Steam broccoli 5–8 minutes until tender.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 1 lb dried penne
- 1 1/2 lb ground turkey
- 1 tbsp olive oil
- 1/2 cup diced onion
- 2 cloves garlic, minced
- 1 jar (24 oz) lower-sodium marinara
- 1 can (14.5 oz) no-salt-added diced tomatoes
- 1 tsp dried Italian seasoning
- 1 1/2 lb broccoli florets

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Divide the turkey penne among seven bowls or plates; add tender broccoli on the side. INVITE A RESIDENT TO TAKE PART

Invite a resident to measure the dried Italian seasoning into a small cup. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Eggs, toast and fruit$t$, 'level-10-cg-071-eggs-toast-and-fruit',
  $md$*Food Service*

FRIDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Set out seven plates. Slice bananas only just before serving.

MAKE IT

1. Warm oil in a nonstick skillet on medium-low heat.

2. Cook eggs in batches until whites and yolks are firm. Flip gently if needed.

3. Toast bread and divide the bananas.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 14 large eggs
- 1 Tbsp oil
- 7 slices whole-grain bread
- 4 bananas

CHECK BEFORE SERVING Cook until both yolks and whites are firm; mixed egg dishes must reach 160°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve two eggs with toast and banana in separate groups.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who likes a polished table to arrange clean napkins. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Black bean and cheese quesadillas, cabbage slaw$t$, 'level-10-cg-072-black-bean-and-cheese-quesadillas-cabbage-slaw',
  $md$*Food Service*

FRIDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Wash cabbage; shred finely. Rinse and drain beans, then mash lightly.

MAKE IT

1. Toss cabbage with lime juice and 1 Tbsp oil; refrigerate until service.

2. Divide beans and cheese among tortillas and fold in half.

**3. Brush pan with remaining oil; cook both sides until golden, filling hot and cheese**  
melted.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 7 medium soft tortillas
- 3 cans no-salt-added black beans (15 oz each)
- 2 cups shredded cheddar
- 4 cups finely shredded cabbage
- 2 limes, juiced
- 1½ Tbsp oil, divided

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Cut into wedges; keep slaw separate. Use approved adaptations for crunchy or raw foods. INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys the dining room to choose the table music. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Lemon-baked white fish, rice and green beans$t$, 'level-10-cg-073-lemon-baked-white-fish-rice-and-green-beans',
  $md$*Food Service*

FRIDAY / DINNER / 7 SERVINGS

PREP AHEAD

Thaw frozen fish in the refrigerator before cooking. Heat oven to 400°F, line a rimmed pan, and trim beans. MAKE IT

1. Cook rice in water according to the package; let stand covered 5 minutes and fluff.

**2. Place fish in a single layer. Brush with oil and drizzle with juice from 1 lemon;**  
sprinkle with parsley and pepper.

**3. Bake 12–18 minutes, depending on thickness, until each fillet reaches 145°F in the**  
thickest part. Check for and remove any bones.

4. Steam green beans 6–9 minutes until tender.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 7 boneless white-fish fillets, about 5 oz each
- (cod or pollock)
- • 1 1/2 tbsp olive oil
- • 1 lemon, plus 1 extra if serving wedges
- • 1 tsp dried parsley
- • 1/2 tsp black pepper
- • 1 3/4 cups dry long-grain rice
- • 3 1/2 cups water (or amount on rice package)
- • 1 1/2 lb green beans

CHECK BEFORE SERVING Fish: check the thickest part with a thermometer; it must reach 145°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Plate one fillet with rice and beans; offer lemon wedges separately.
- INVITE A RESIDENT TO TAKE PART

Invite residents to choose whether they would like a lemon wedge or help place clean napkins. Respect a decline. Food safety: FoodSafety.gov minimum internal temperatures. WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Yogurt, oats and fruit$t$, 'level-10-cg-074-yogurt-oats-and-fruit',
  $md$*Food Service*

SATURDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Set out seven bowls. Keep yogurt refrigerated at 40°F or below.

MAKE IT

1. Portion ¾ cup yogurt into each bowl.

2. Stir in ¼ cup oats per bowl and let soften for 5 minutes.

3. Slice bananas into the bowls just before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 5¼ cups plain Greek yogurt
- • 1¾ cups rolled oats
- • 4 bananas

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Place banana on top of the yogurt and oats; serve chilled.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys hosting to set out clean spoons. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Turkey and tomato pasta bake with vegetables$t$, 'level-10-cg-075-turkey-and-tomato-pasta-bake-with-vegetables',
  $md$*Food Service*

SATURDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Heat oven to 375°F. Lightly oil a 9-by-13-inch baking dish; use a separate utensil for raw turkey. MAKE IT

1. Cook penne until just tender; drain. Heat vegetables per package.

2. Cook turkey in oil, breaking it up, to 165°F. Stir in sauce, oregano and vegetables.

**3. Mix sauce with penne in dish, top with cheese and bake about 20 minutes to 165°F**  
in center.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 1½ lb lean ground turkey
- 1 lb dry whole-grain penne
- 1 jar no-salt-added tomato sauce (24 oz)
- 3 cups frozen mixed vegetables
- 1 cup shredded cheddar
- 1 Tbsp oil
- 1 tsp dried oregano

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Scoop a neat portion with the colorful vegetables visible.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys greeting others to share the lunch menu with the table. Respect a decline. Food safety: FoodSafety.gov minimum internal temperatures. WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Chicken vegetable stir-fry with rice$t$, 'level-10-cg-076-chicken-vegetable-stir-fry-with-rice',
  $md$*Food Service*

SATURDAY / DINNER / 7 SERVINGS

PREP AHEAD

Cut vegetables before handling chicken. On a separate board cut chicken into 1-inch pieces. Whisk soy sauce, sauce water, cornstarch, ginger and garlic. MAKE IT

1. Cook rice to package directions and keep it covered.

**2. Heat half the oil in a large skillet. Cook chicken in batches until the largest pieces**  
reach 165°F; transfer to a clean plate.

**3. Add remaining oil and vegetables; stir 5–8 minutes until tender. Add a spoonful of**  
water and cover briefly if needed.

**4. Return chicken to skillet and stir in the whisked sauce. Bring to a bubble and stir**  
1–2 minutes until thickened.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 1 3/4 lb boneless skinless chicken breast
- 1 3/4 cups dry long-grain rice
- 3 1/2 cups water (or amount on rice package)
- 2 tbsp neutral oil, divided
- 5 cups mixed stir-fry vegetables, cut small
- 3 tbsp reduced-sodium soy sauce
- 1/2 cup water for the sauce
- 1 tbsp cornstarch
- 1 tsp finely grated ginger
- 2 cloves garlic, minced

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Divide rice into seven portions and top with sauced chicken and vegetables. INVITE A RESIDENT TO TAKE PART

Invite a resident to help measure dry rice before any raw chicken is handled. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Vegetable omelet, toast and fruit$t$, 'level-10-cg-077-vegetable-omelet-toast-and-fruit',
  $md$*Food Service*

SUNDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Cook vegetables per package, drain, and chop if needed. Peel oranges. Whisk eggs with milk. MAKE IT

**1. Warm a little oil in a skillet and add one-seventh of the egg mixture per omelet**  
(about ⅓ cup plus 1 Tbsp).

**2. Add a spoonful of vegetables, fold, and cook until fully set and 160°F. Repeat in**  
batches.

3. Toast bread and divide oranges; serve the omelets promptly.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 14 large eggs
- • 2 cups thawed frozen mixed vegetables, finely
- chopped
- • ¼ cup milk
- • 1 Tbsp oil
- • 7 slices whole-grain bread
- • 4 oranges

CHECK BEFORE SERVING Cook until both yolks and whites are firm; mixed egg dishes must reach 160°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve one folded omelet with toast and orange portions on the side.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys hosting to help lay out clean silverware. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Chickpea salad sandwiches, cucumbers and fruit$t$, 'level-10-cg-078-chickpea-salad-sandwiches-cucumbers-and-fruit',
  $md$*Food Service*

SUNDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Drain and rinse chickpeas. Wash cucumbers and apples. Keep salad at 40°F or below until service. MAKE IT

1. Mash chickpeas well with a fork.

2. Mix in yogurt, lemon and mustard, then divide between seven sandwiches.

3. Slice cucumbers and apples just before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 3 cans no-salt-added chickpeas (15 oz each)
- ½ cup plain Greek yogurt
- 1 Tbsp lemon juice
- 1 tsp mustard
- 14 slices whole-grain bread
- 2 medium cucumbers
- 4 apples

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Cut sandwiches in halves, with cucumber and apple alongside.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who likes hosting to set out clean napkins. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Slow-cooked chicken and white bean stew with whole-grain toast$t$, 'level-10-cg-079-slow-cooked-chicken-and-white-bean-stew-with-whole',
  $md$*Food Service*

SUNDAY / DINNER / 7 SERVINGS

PREP AHEAD

Chop vegetables, rinse beans, and use thawed chicken. Use a 5- to 6-quart slow cooker and keep the lid on during cooking. MAKE IT

**1. Put vegetables, thawed chicken, broth, thyme and bay leaf in the slow cooker.**  
Cover and cook on LOW 6–7 hours or HIGH 3–4 hours until vegetables are tender and chicken reaches 165°F.

**2. Remove the bay leaf. Lift chicken to a clean plate, shred with two forks and return**  
it to the pot.

**3. Add drained beans, cover and cook on HIGH 20–30 minutes until hot throughout.**  
Toast bread just before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 1 1/2 lb thawed boneless skinless chicken thighs
- • 2 cans (15 oz each) no-salt-added white beans,
- rinsed and drained
- • 1 cup chopped onion
- • 1 1/2 cups sliced carrots
- • 1 cup chopped celery
- • 4 cups low-sodium chicken broth
- • 1 tsp dried thyme
- • 1 bay leaf
- • 7 slices whole-grain bread

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Ladle into seven bowls and serve one toast slice on the side.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to count seven slices of bread before staff uses the toaster. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: White bean vegetable soup with toast (1 of 2)$t$, 'level-10-cg-080-white-bean-vegetable-soup-with-toast-1-of-2',
  $md$*Food Service*

BACKUP / DINNER / 7 SERVINGS

PREP AHEAD

Dice the vegetables, rinse beans and spinach, and set bread aside for toasting.

MAKE IT

**1. Heat oil in a soup pot. Cook onion, carrots and celery 6–8 minutes, stirring. Add**  
garlic and Italian seasoning and stir 30 seconds.

**2. Add broth, beans and tomatoes. Bring to a boil, then simmer 15–20 minutes until**  
vegetables are tender.

**3. Stir in spinach and cook 2–3 minutes until wilted. Serve hot with toast. If using**  
chilled leftover soup, reheat to 165°F before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

1 tbsp olive oil

1 cup diced onion

1 cup diced carrots

1 cup diced celery

2 cloves garlic, minced

1 tsp dried Italian seasoning

6 cups low-sodium vegetable broth

3 cans (15 oz each) no-salt-added white beans, rinsed and drained

PLATE

1 can (14.5 oz) no-salt-added diced tomatoes

Divide soup among seven bowls and serve toast on the side.

2 cups chopped baby spinach

7 slices whole-grain bread

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

INVITE A RESIDENT TO TAKE PART

Invite a resident to help rinse spinach in a colander or choose between an unsliced or halved piece of toast. Respect a decline. Food safety: FoodSafety.gov minimum internal temperatures. WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Weekly Prep & Grocery Check (1 of 2)$t$, 'level-10-cg-081-weekly-prep-grocery-check-1-of-2',
  $md$*Food Service*

Check quantities against these cards before placing any order

01 / Buy once, use across several meals Set aside chicken for Monday dinner, Tuesday lunch and dinner, Saturday stir-fry and Sunday stew. Pull turkey for the meatloaf, penne and pasta bake. Split cabbage between taco night and Friday quesadillas. Rice, potatoes, carrots and frozen vegetables work across the week.

02 / Check the old starter grocery list Allow 9¾ lb chicken, 5 lb ground turkey and 7 fish fillets (about 35 oz). Increase to 5 dozen eggs and about 128 oz plain Greek yogurt. Plan for 47 pieces of fruit and 77 slices of bread including backup toast. Add 14 waffles, 7 fully cooked sausage links and syrup. Count 8 cans white beans (including backup), 5 black beans and 3 chickpeas; check broth and pantry stock before ordering.

03 / Prep now, finish at service Assign a labeled portion to each recipe. Do not stretch one batch of cooked chicken across the whole week from the refrigerator. Freeze later portions when appropriate and thaw in the fridge. Follow the facility’s rules for cooling, storage and reheating.

04 / Keep the reserve separate The backup soup is a replacement dinner, not the home’s required reserve. Account for backup food, the home’s reserve, individual adaptations and delivery fees separately when checking the weekly target.

WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Dinner Prep & Plating$t$, 'level-10-cg-082-dinner-prep-plating',
  $md$*Food Service*

Simple home cooking, a welcoming table and time to connect with residents

Lemon chicken

Taco Tuesday

- Roast chicken, potatoes and carrots. Keep the
- potatoes and carrots in separate clusters beside the
- chicken.

- Shred the cabbage ahead. Fill soft tortillas with
- chicken and black beans; place slaw and corn
- alongside.

Turkey meatloaf

Turkey penne

- Mix and shape the loaf ahead; bake before serving.
- Plate neat slices next to mash and green beans.

- Make the turkey-tomato sauce ahead. Toss with
- penne and serve the broccoli beside the pasta.

Lemon-baked fish

Chicken stir-fry

- Set out the sides while the fish bakes. Serve the fillet
- next to a scoop of rice and green beans.

- Chop vegetables ahead. Cook with chicken and spoon
- the colorful mixture next to the rice.

Chicken and bean stew

Backup: bean soup

- Prep the vegetables ahead, then slow-cook with
- chicken and white beans. Serve in a bowl with toast.

- Simmer white beans and vegetables in broth. Serve in
- a bowl with toast, or use the home’s approved
- alternative.

EVERY DINNER

Prep ahead where possible. Set real plates and napkins, have drinks ready, and post or announce the menu. Personally invite residents and encourage a role they enjoy, like setting out napkins. Offer a conversation starter and respect anyone who declines. Photos are AI-generated examples. Follow the home’s food-safety procedures and each resident’s instructions. WEEK 1 / PILOT DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Week 2 Recipe Cards$t$, 'level-10-cg-083-week-2-recipe-cards',
  $md$*Food Service*

7 servings per meal / 6 residents + 1 caregiver / 21 meals and one backup

WEEKLY OVERVIEW / PAGE NUMBERS OPEN EACH CARD Check each resident’s dietary, texture and assistance instructions. Photos show plating examples. Invite residents to take part without pressure.

DAY

BREAKFAST

LUNCH

DINNER

Monday

02 Scrambled eggs, whole-grain toast and

03 Turkey and cucumber wraps with apples

04 Garlic herb chicken with brown rice and

oranges

Tuesday

05 Oatmeal, plain Greek yogurt and berries

- broccoli
- 06 Tomato and white bean soup with toast

and pears

Wednesday

08 Greek yogurt, oats and banana

09 Chickpea and cucumber pita pockets with

fruit

Thursday

11 Toasted waffles, sausage, fruit and milk;

12 Vegetable barley soup with cheddar toast

syrup on the side

Friday

14 Scrambled eggs, toast and fruit

07 Chicken and pepper fajita bowls with

- pinto beans and cabbage
- 10 Turkey meatballs with roasted sweet

- potatoes and green beans
- 13 Chicken and spinach penne with white

- beans and tomato sauce
- 15 Turkey and vegetable rice soup with fruit

16 Baked white fish with roasted potatoes

and peas

Saturday

17 Greek yogurt, oats and fruit

18 Mild black bean and sweet potato chili

19 Turkey and vegetable shepherd’s pie

with toast

Sunday

20 Spinach and cheese omelet, toast and

fruit

21 Hummus and vegetable wraps with fruit

and yogurt

22 Paprika chicken with mashed potatoes

and roasted carrots

Backup dinner: page 23 / Weekly prep and grocery cross-check: page 24 Weekly grocery target: $300–$350 for all meals before delivery. The cart has not been priced.

WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Scrambled eggs, whole-grain toast and oranges$t$, 'level-10-cg-084-scrambled-eggs-whole-grain-toast-and-oranges',
  $md$*Food Service*

MONDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Wash, peel and portion oranges. Whisk eggs with milk in a clean bowl.

MAKE IT

1. Warm oil in a nonstick skillet over medium-low heat.

2. Cook eggs, stirring gently, until fully set and 160°F. Cook in batches if needed.

3. Toast bread and serve immediately with oranges.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 14 large eggs
- ¼ cup milk
- 1 Tbsp oil
- 7 slices whole-grain bread
- 4 oranges

CHECK BEFORE SERVING Cook until both yolks and whites are firm; mixed egg dishes must reach 160°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Serve a mound of soft scrambled eggs, one slice of toast and orange pieces on each plate. INVITE A RESIDENT TO TAKE PART

Invite a resident who likes hosting to lay out clean napkins. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Turkey and cucumber wraps with apples$t$, 'level-10-cg-085-turkey-and-cucumber-wraps-with-apples',
  $md$*Food Service*

MONDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Wash cucumber and apples. Thinly slice cucumber. Mix yogurt and lemon juice in a clean bowl; keep chilled. MAKE IT

**1. Heat oil over medium heat. Crumble in turkey, add garlic and oregano, and cook,**  
stirring, until 165°F.

**2. Warm tortillas, spread each with about 1½ Tbsp yogurt sauce, and divide cooked**  
turkey and cucumber evenly.

3. Fold wraps and slice apples just before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 1¼ lb lean ground turkey
- 1 Tbsp olive oil
- ½ tsp garlic powder
- ½ tsp dried oregano
- 7 whole-wheat tortillas (8-inch)
- 1 large cucumber
- ¾ cup plain Greek yogurt
- 1 Tbsp lemon juice
- 4 apples

CHECK BEFORE SERVING Cook turkey to 165°F and use clean utensils to assemble wraps. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Place one wrap and apple slices on each plate.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to choose a napkin color. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Garlic herb chicken with brown rice and broccoli$t$, 'level-10-cg-086-garlic-herb-chicken-with-brown-rice-and-broccoli',
  $md$*Food Service*

MONDAY / DINNER / 7 SERVINGS

PREP AHEAD

Heat oven to 400°F and line a rimmed pan. Cut broccoli before handling chicken.

MAKE IT

1. Cook brown rice according to package directions, then fluff with a fork.

**2. Combine oil, garlic, herbs and pepper; brush onto chicken. Arrange in one layer and**  
bake 18–25 minutes until each thickest part reaches 165°F.

3. Steam broccoli 5–8 minutes until tender.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 7 boneless skinless chicken cutlets (about 5 oz
- each)
- • 2 tbsp olive oil
- • 3 cloves garlic, minced
- • 1 tsp dried oregano
- • 1 tsp dried parsley
- • 1/2 tsp black pepper
- • 1 3/4 cups dry brown rice
- • 3 1/2 cups water (or amount on rice package)
- • 1 1/2 lb broccoli florets

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve one cutlet with a scoop of brown rice and tender broccoli.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to measure the dried parsley before staff handles raw chicken. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Oatmeal, plain Greek yogurt and berries$t$, 'level-10-cg-087-oatmeal-plain-greek-yogurt-and-berries',
  $md$*Food Service*

TUESDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Wash fresh berries and cut larger ones as needed. Keep yogurt refrigerated.

MAKE IT

1. Bring water to a boil and stir in the oats.

2. Simmer about 5 minutes, stirring, until the oats are tender.

3. Divide oatmeal into seven bowls; add ½ cup yogurt and ½ cup berries per person.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 3½ cups rolled oats
- 7 cups water
- 3½ cups plain Greek yogurt
- 3½ cups berries

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve warm oatmeal in a bowl with the yogurt and berries alongside.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who likes a welcoming table to set out clean spoons. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Tomato and white bean soup with toast and pears$t$, 'level-10-cg-088-tomato-and-white-bean-soup-with-toast-and-pears',
  $md$*Food Service*

TUESDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Wash and prep produce. Drain and rinse the beans.

MAKE IT

**1. Soften onion and carrots in oil in a large pot, about 6 minutes; stir in garlic for 30**  
seconds.

**2. Add tomatoes, beans, broth and basil. Bring to a boil, then simmer about 15**  
minutes until carrots are tender.

3. Toast bread and slice pears just before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 1 Tbsp olive oil
- 1 medium yellow onion, diced
- 2 medium carrots, diced
- 2 garlic cloves, minced
- 1 can crushed tomatoes (28 oz)
- 2 cans low-sodium white beans (15 oz each),
- drained and rinsed
- 4 cups low-sodium vegetable broth
- 1 tsp dried basil
- 7 slices whole-grain bread
- 4 pears

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve about 1¼ cups soup, one toast slice and pear slices.
- INVITE A RESIDENT TO TAKE PART

Invite residents to tell you their favorite soup for another day. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Chicken and pepper fajita bowls with pinto beans and cabbage$t$, 'level-10-cg-089-chicken-and-pepper-fajita-bowls-with-pinto-beans-a',
  $md$*Food Service*

TUESDAY / DINNER / 7 SERVINGS

PREP AHEAD

Slice vegetables first. Use a separate board to cut chicken into thin, even strips.

MAKE IT

**1. Cook rice to package directions. Warm beans in a small covered saucepan with a**  
splash of water.

**2. Toss chicken with the spices. Heat half the oil in a skillet and cook chicken in**  
batches until the largest pieces reach 165°F; transfer to a clean plate.

**3. In remaining oil sauté peppers and onion 5 minutes, then add cabbage and cook**  
4–6 minutes until tender.

**4. Return cooked chicken to the pan and stir with the vegetables. Finish with lime**  
juice to taste.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 1 3/4 lb boneless skinless chicken breast
- 1 3/4 cups dry long-grain rice
- 3 1/2 cups water (or amount on rice package)
- 3 bell peppers, sliced
- 1 large onion, sliced
- 3 cups thinly sliced green cabbage
- 2 tbsp olive oil, divided
- 2 tsp mild chili powder
- 1 tsp ground cumin
- 1/2 tsp garlic powder
- 2 cans (15 oz each) no-salt-added pinto beans,
- rinsed and drained
- • 1 lime

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Divide rice and beans among seven bowls. Top with chicken and vegetables. INVITE A RESIDENT TO TAKE PART

Invite a resident to pick which colors of bell pepper to serve. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Greek yogurt, oats and banana$t$, 'level-10-cg-090-greek-yogurt-oats-and-banana',
  $md$*Food Service*

WEDNESDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Set out seven bowls. Keep yogurt refrigerated at 40°F or below.

MAKE IT

1. Portion ¾ cup yogurt into each bowl.

2. Stir ¼ cup oats into each serving and let soften 5 minutes.

3. Slice bananas and divide among bowls just before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 5¼ cups plain Greek yogurt
- • 1¾ cups rolled oats
- • 4 bananas

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Arrange banana slices over the yogurt and oats.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who likes conversation to choose a breakfast question for the table. Respect a decline. Food safety: FoodSafety.gov minimum internal temperatures. WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Chickpea and cucumber pita pockets with fruit$t$, 'level-10-cg-091-chickpea-and-cucumber-pita-pockets-with-fruit',
  $md$*Food Service*

WEDNESDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Wash cucumber, parsley and fruit. Dice cucumber finely and drain off excess liquid.

MAKE IT

**1. Coarsely mash half the chickpeas; fold in remaining chickpeas, cucumber, yogurt,**  
lemon juice, parsley and garlic powder.

2. Warm pitas briefly, open the pockets and divide filling equally.

3. Portion the strawberries and serve the filled pitas promptly.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 3 cans low-sodium chickpeas (15 oz each),
- drained and rinsed
- • 1 large cucumber, diced
- • ¾ cup plain Greek yogurt
- • 2 Tbsp lemon juice
- • 2 Tbsp chopped parsley
- • ½ tsp garlic powder
- • 7 small whole-wheat pitas
- • 3½ cups sliced strawberries

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve one filled pita and ½ cup strawberries per person.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys hosting to set out clean plates. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Turkey meatballs with roasted sweet potatoes and green beans$t$, 'level-10-cg-092-turkey-meatballs-with-roasted-sweet-potatoes-and-g',
  $md$*Food Service*

WEDNESDAY / DINNER / 7 SERVINGS

PREP AHEAD

Heat oven to 400°F and line two rimmed pans. Cut sweet potatoes in 3/4-inch cubes and trim beans before handling turkey. MAKE IT

**1. Toss sweet potatoes with oil and pepper and roast 25–35 minutes, stirring once,**  
until fork-tender.

**2. Gently combine turkey, egg, crumbs, milk and seasonings. Make 21 equal**  
meatballs on the second pan.

**3. Bake meatballs 16–22 minutes until the centers of the largest reach 165°F. Steam**  
green beans 6–9 minutes until tender.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 1 3/4 lb ground turkey
- 1 large egg
- 1/2 cup plain breadcrumbs
- 1/4 cup milk
- 1 tsp dried Italian seasoning
- 1/2 tsp garlic powder
- 2 lb sweet potatoes
- 1 1/2 tbsp olive oil
- 1/4 tsp black pepper
- 1 1/2 lb green beans

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve three meatballs per plate with sweet potatoes and beans.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to rinse the green beans away from the raw-turkey preparation area. Respect a decline. Food safety: FoodSafety.gov minimum internal temperatures. WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Toasted waffles, sausage, fruit and milk; syrup on the side (2 of 2)$t$, 'level-10-cg-093-toasted-waffles-sausage-fruit-and-milk-syrup-on-th',
  $md$*Food Service*

THURSDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Wash fruit. Keep milk cold. Check sausage and waffle package heating instructions.

MAKE IT

1. Heat sausage according to package directions until hot throughout.

2. Toast waffles according to package directions; slice fruit just before serving.

3. Pour ½ cup milk each; put syrup in seven small cups, about 1½ tsp each.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 14 frozen waffles
- 7 fully cooked breakfast sausage links
- 4 bananas
- 3 apples
- 3½ cups milk
- ¼ cup maple syrup

CHECK BEFORE SERVING Use fully cooked sausage and follow the package directions to heat it. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Serve two waffles, one link and mixed fruit per plate; put milk and syrup alongside. INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys hosting to set a clean syrup cup at each place. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Vegetable barley soup with cheddar toast$t$, 'level-10-cg-094-vegetable-barley-soup-with-cheddar-toast',
  $md$*Food Service*

THURSDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Dice onion, carrots and celery. Rinse barley and set out seven cheese portions.

MAKE IT

1. Soften onion, carrots and celery in oil for 6 minutes.

**2. Add barley, broth, tomatoes and thyme. Simmer 30 to 40 minutes until barley is**  
tender, adding frozen vegetables for the last 8 minutes.

3. Toast bread, add one cheese portion per slice and warm until melted.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 1 Tbsp olive oil
- 1 medium onion, diced
- 2 carrots, diced
- 2 celery ribs, diced
- ¾ cup dry pearled barley, rinsed
- 6 cups low-sodium vegetable broth
- 1 can diced tomatoes (14½ oz)
- 1½ cups frozen mixed vegetables
- ½ tsp dried thyme
- 7 slices whole-grain bread
- 7 oz pasteurized cheddar cheese, sliced

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve about 1¼ cups soup and one cheddar toast per person.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to pick music for lunch. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Chicken and spinach penne with white beans and tomato sauce$t$, 'level-10-cg-095-chicken-and-spinach-penne-with-white-beans-and-tom',
  $md$*Food Service*

THURSDAY / DINNER / 7 SERVINGS

PREP AHEAD

Rinse and chop the spinach; drain beans. Use a separate board to cut chicken into bite-size pieces. MAKE IT

1. Cook penne according to the package and drain.

**2. Heat oil in a large skillet. Cook chicken in batches until the largest pieces reach**  
165°F. Add garlic for the last 30 seconds.

**3. Stir in sauce and beans, bring to a simmer for 5 minutes, then stir in spinach until**  
wilted and tender.

4. Fold in pasta and heat through.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 12 oz dry penne
- 1 1/4 lb boneless skinless chicken breast
- 1 tbsp olive oil
- 2 cloves garlic, minced
- 1 jar (24 oz) lower-sodium tomato pasta sauce
- 1 can (15 oz) no-salt-added white beans, rinsed
- and drained
- • 4 packed cups baby spinach

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

Divide into seven shallow bowls, with chicken and beans in every serving. INVITE A RESIDENT TO TAKE PART

Invite a resident to help measure dry penne into a bowl. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Scrambled eggs, toast and fruit$t$, 'level-10-cg-096-scrambled-eggs-toast-and-fruit',
  $md$*Food Service*

FRIDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Wash and slice the apples just before service. Whisk eggs with milk in a clean bowl.

MAKE IT

1. Warm oil in a nonstick skillet over medium-low heat.

2. Stir eggs gently until fully set and 160°F. Cook in batches if needed.

3. Toast bread and divide the apple slices among seven plates.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 14 large eggs
- ¼ cup milk
- 1 Tbsp oil
- 7 slices whole-grain bread
- 4 apples

CHECK BEFORE SERVING Cook until both yolks and whites are firm; mixed egg dishes must reach 160°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve scrambled eggs, toast and apple slices in separate groups.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys music to choose a breakfast song. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Turkey and vegetable rice soup with fruit$t$, 'level-10-cg-097-turkey-and-vegetable-rice-soup-with-fruit',
  $md$*Food Service*

FRIDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Wash and prep produce. Rinse rice. Keep melon chilled after cutting.

MAKE IT

1. Heat oil in a large pot and brown turkey, breaking it up; cook to 165°F.

**2. Stir in onion, carrots and celery and cook about 5 minutes. Add broth, rice and**  
thyme. Simmer 18 to 20 minutes until rice and vegetables are tender.

3. Stir in peas for the last 5 minutes; bring soup back to a simmer before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 1 lb lean ground turkey
- 1 Tbsp olive oil
- 1 medium onion, diced
- 2 carrots, diced
- 2 celery ribs, diced
- 6 cups low-sodium chicken broth
- ¾ cup dry white rice
- 1 cup frozen peas
- ½ tsp dried thyme
- 3½ cups chopped melon

CHECK BEFORE SERVING Cook turkey to 165°F; promptly chill leftover soup in shallow containers. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve about 1¼ cups soup with ½ cup chilled melon per person.
- INVITE A RESIDENT TO TAKE PART

Invite residents to name a fruit they would enjoy next week. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Baked white fish with roasted potatoes and peas$t$, 'level-10-cg-098-baked-white-fish-with-roasted-potatoes-and-peas',
  $md$*Food Service*

FRIDAY / DINNER / 7 SERVINGS

PREP AHEAD

Thaw fish in the refrigerator if frozen. Heat oven to 400°F. Line two rimmed pans and cut potatoes into 3/4-inch pieces. MAKE IT

**1. Toss potatoes with 1 1/2 tbsp oil, garlic powder and pepper. Roast 30–40 minutes,**  
stirring once, until tender.

**2. Arrange fish on second pan, brush with remaining oil, and add parsley and lemon**  
juice. Bake 12–18 minutes until the thickest part of each fillet reaches 145°F.

**3. Cook peas to package directions until tender. Check fish carefully for bones before**  
serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 7 boneless white-fish fillets, about 5 oz each
- (cod or pollock)
- • 2 lb Yukon Gold potatoes
- • 2 tbsp olive oil, divided
- • 1 tsp dried parsley
- • 1/2 tsp garlic powder
- • 1/4 tsp black pepper
- • 1 lemon
- • 4 cups frozen peas

CHECK BEFORE SERVING Fish: check the thickest part with a thermometer; it must reach 145°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve one fillet per plate alongside roast potatoes and peas.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to decide whether they would like a lemon wedge on the side. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Greek yogurt, oats and fruit$t$, 'level-10-cg-099-greek-yogurt-oats-and-fruit',
  $md$*Food Service*

SATURDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Wash fresh berries and cut larger ones as needed. Keep yogurt at 40°F or below.

MAKE IT

1. Portion ¾ cup yogurt into each bowl.

2. Stir in ¼ cup oats per bowl and let soften 5 minutes.

3. Top each bowl with ½ cup berries just before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 5¼ cups plain Greek yogurt
- • 1¾ cups rolled oats
- • 3½ cups berries

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve chilled with berries on top and a clean spoon beside each bowl.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys setting the table to place clean spoons. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Mild black bean and sweet potato chili with toast$t$, 'level-10-cg-100-mild-black-bean-and-sweet-potato-chili-with-toast',
  $md$*Food Service*

SATURDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Peel and dice sweet potatoes into ½-inch pieces. Drain and rinse beans.

MAKE IT

**1. Soften onion in oil for about 5 minutes. Add sweet potatoes, beans, tomatoes,**  
broth, cumin and paprika.

**2. Simmer 20 to 25 minutes until the sweet potatoes are tender. Mash a few beans in**  
the pot if a thicker chili is preferred.

3. Toast bread just before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 1 Tbsp olive oil
- • 1 medium onion, diced
- • 2 medium sweet potatoes (about 1¼ lb), peeled
- and diced
- • 3 cans low-sodium black beans (15 oz each),
- drained and rinsed
- • 1 can diced tomatoes (14½ oz)
- • 2 cups low-sodium vegetable broth
- • 1 tsp ground cumin
- • 1 tsp sweet paprika
- • 7 slices whole-grain bread

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve about 1¼ cups mild chili and one toast slice per person.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to help pick the table setting. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Turkey and vegetable shepherd’s pie$t$, 'level-10-cg-101-turkey-and-vegetable-shepherd-s-pie',
  $md$*Food Service*

SATURDAY / DINNER / 7 SERVINGS

PREP AHEAD

Heat oven to 400°F. Lightly grease a 9 x 13-inch baking dish. Cut potatoes into 1-inch pieces. MAKE IT

**1. Boil potatoes in water 15–20 minutes until tender. Drain and mash with milk and**  
butter.

**2. Heat oil; soften onion 4 minutes, then add turkey and cook, breaking it up, until it**  
reaches 165°F.

**3. Stir flour, paste and thyme into the turkey. Add broth and vegetables, then simmer**  
5–8 minutes until vegetables are tender and filling thickens.

**4. Spread filling in dish, top with mash and bake 20–25 minutes until the center**  
reaches 165°F. Rest 5 minutes before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 2 1/2 lb Yukon Gold potatoes
- 1/2 cup milk
- 2 tbsp unsalted butter
- 1 tbsp olive oil
- 1 small onion, diced
- 1 1/2 lb ground turkey
- 3 cups frozen mixed vegetables
- 1 cup low-sodium chicken broth
- 1 tbsp tomato paste
- 1 tbsp all-purpose flour
- 1/2 tsp dried thyme

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Cut or scoop into seven portions, keeping the potato topping visible.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to help count seven plates while the pie rests. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Spinach and cheese omelet, toast and fruit$t$, 'level-10-cg-102-spinach-and-cheese-omelet-toast-and-fruit',
  $md$*Food Service*

SUNDAY / BREAKFAST / 7 SERVINGS

PREP AHEAD

Wash spinach, pat it dry and chop finely. Wash, peel and portion oranges. Whisk eggs with milk. MAKE IT

1. Wilt spinach in a nonstick skillet with a little oil; set it aside.

**2. Add one-seventh of the egg mixture per omelet. Add spinach and cheese, fold and**  
cook until fully set and 160°F. Repeat in batches.

3. Toast bread and serve the omelets promptly with oranges.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 14 large eggs
- ¼ cup milk
- 3 cups chopped fresh spinach
- ¾ cup shredded cheddar
- 1 Tbsp oil
- 7 slices whole-grain bread
- 4 oranges

CHECK BEFORE SERVING Cook until both yolks and whites are firm; mixed egg dishes must reach 160°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve one folded omelet with toast and orange pieces on the side.
- INVITE A RESIDENT TO TAKE PART

Invite a resident who enjoys welcoming others to announce the breakfast menu. Respect a decline. Food safety: FoodSafety.gov minimum internal temperatures. WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Hummus and vegetable wraps with fruit and yogurt$t$, 'level-10-cg-103-hummus-and-vegetable-wraps-with-fruit-and-yogurt',
  $md$*Food Service*

SUNDAY / LUNCH / 7 SERVINGS

PREP AHEAD

Wash vegetables and fruit. Slice grapes lengthwise and keep yogurt chilled.

MAKE IT

1. Warm tortillas just enough to fold. Spread each with ¼ cup hummus.

**2. Divide cucumber, carrots and romaine across wraps. Fold tightly and cut each wrap**  
in half.

**3. Portion yogurt. Prepare the grapes according to each resident’s eating instructions;**  
serve promptly.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 7 whole-wheat tortillas (8-inch)
- 1¾ cups plain hummus
- 1 large cucumber, thinly sliced
- 2 medium carrots, grated
- 2 cups shredded romaine
- 3½ cups grapes
- 3½ cups plain Greek yogurt

CHECK BEFORE SERVING Check prescribed textures before serving raw produce, grapes or wraps. Hummus commonly contains sesame. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Serve one wrap, ½ cup grapes and ½ cup yogurt per person.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to choose the plate or bowl for the fruit. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Paprika chicken with mashed potatoes and roasted carrots$t$, 'level-10-cg-104-paprika-chicken-with-mashed-potatoes-and-roasted-c',
  $md$*Food Service*

SUNDAY / DINNER / 7 SERVINGS

PREP AHEAD

Heat oven to 400°F and line two rimmed pans. Cut carrots into thin sticks and potatoes in 1-inch pieces before handling chicken. MAKE IT

1. Toss carrots in 1 tbsp oil. Roast 22–30 minutes, turning once, until tender.

**2. Mix remaining oil with paprika, garlic powder and pepper; coat chicken. Bake on**  
separate pan 18–25 minutes until each thickest part reaches 165°F.

3. Boil potatoes 15–20 minutes until fork-tender; drain and mash with milk and butter.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- • 7 boneless skinless chicken cutlets (about 5 oz
- each)
- • 2 tbsp olive oil, divided
- • 2 tsp sweet paprika
- • 1/2 tsp garlic powder
- • 1/4 tsp black pepper
- • 2 1/2 lb Yukon Gold potatoes
- • 1/2 cup milk
- • 2 tbsp unsalted butter
- • 1 1/2 lb carrots

CHECK BEFORE SERVING Chicken and turkey: cook to 165°F in the thickest part. Reheat cooked leftovers to 165°F. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Plate one cutlet with a scoop of mashed potatoes and roasted carrots.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to help count the carrots before staff cuts them. Respect a decline.

- Food safety: FoodSafety.gov minimum internal temperatures.
- WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: White bean vegetable soup with toast (2 of 2)$t$, 'level-10-cg-105-white-bean-vegetable-soup-with-toast-2-of-2',
  $md$*Food Service*

BACKUP / DINNER / 7 SERVINGS

PREP AHEAD

Dice the vegetables, rinse beans and spinach, and set bread aside for toasting.

MAKE IT

**1. Heat oil in a soup pot. Cook onion, carrots and celery 6–8 minutes, stirring. Add**  
garlic and Italian seasoning and stir 30 seconds.

**2. Add broth, beans and tomatoes. Bring to a boil, then simmer 15–20 minutes until**  
vegetables are tender.

**3. Stir in spinach and cook 2–3 minutes until wilted. Serve hot with toast. If using**  
chilled leftover soup, reheat to 165°F before serving.

AI-generated example, not a portion guide.

INGREDIENTS FOR 7

- 1 tbsp olive oil
- 1 cup diced onion
- 1 cup diced carrots
- 1 cup diced celery
- 2 cloves garlic, minced
- 1 tsp dried Italian seasoning
- 6 cups low-sodium vegetable broth
- 3 cans (15 oz each) no-salt-added white beans,
- rinsed and drained
- • 1 can (14.5 oz) no-salt-added diced tomatoes
- • 2 cups chopped baby spinach
- • 7 slices whole-grain bread

CHECK BEFORE SERVING Cold foods stay refrigerated until service. Follow the home’s food-safety procedures. Follow each resident’s current dietary, texture and assistance instructions.

PLATE

- Divide soup among seven bowls and serve toast on the side.
- INVITE A RESIDENT TO TAKE PART

Invite a resident to help rinse spinach in a colander or choose between an unsliced or halved piece of toast. Respect a decline. Food safety: FoodSafety.gov minimum internal temperatures. WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Weekly Prep & Grocery Check (2 of 2)$t$, 'level-10-cg-106-weekly-prep-grocery-check-2-of-2',
  $md$*Food Service*

Check quantities against these cards before placing any order

01 / Buy once, use across several meals Portion bulk chicken for Monday, Tuesday, Thursday and Sunday dinners, and ground turkey for the wraps, meatballs, rice soup and shepherd’s pie. Set cabbage aside for the fajita bowls. Split carrots, potatoes, greens and frozen vegetables across soups, sides and casseroles.

02 / Check key shopping quantities The cards call for about 7½ lb boneless chicken, 5½ lb ground turkey, seven white-fish fillets (about 35 oz total), 43 eggs and 19 cups plain Greek yogurt. Include 49 toast slices (with backup), 14 tortillas, 7 pitas, 14 waffles and 7 sausage links. Check six cans of white beans (with backup), two pinto, three black and three chickpea, plus broth, produce and pantry supplies.

03 / Prep now, finish at service Assign a labeled portion to each recipe. Do not stretch one batch of cooked chicken across the whole week from the refrigerator. Freeze later portions when appropriate and thaw in the fridge. Follow the facility’s rules for cooling, storage and reheating.

04 / Keep the reserve separate The backup soup is a replacement dinner, not the home’s required reserve. Account for backup food, the home’s reserve, individual adaptations and delivery fees separately when checking the weekly target.

WEEK 2 / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Walmart Grocery Ordering Guide$t$, 'level-10-cg-107-walmart-grocery-ordering-guide',
  $md$*Food Service*

Use with the Week 1 and Week 2 menus and shopping lists.

Caregivers build the cart. The admin overseer reviews and checks out.

CAREGIVER / BUILD THE ORDER

1. ADMIN OVERSEER & CAREGIVER / CLOSE THE LOOP

Match the menu and shopping list

- Open the right week’s menu and its shopping list. Check how
- many people you’re serving, the backup meal, and any changes
- needed for residents’ diets, allergies or textures.

**2. The admin overseer verifies quantities, replacements, total,**  
- delivery address and who will receive the order, then checks out.
- Caregivers with checkout privileges follow the review process
- assigned to them.

- Count what the house already has
- Check the pantry, fridge and freezer. Count only usable stock and
- make sure it covers every meal that needs it that week. Keep the
- home’s emergency food reserve separate.

**6. Handle missing items or replacements**  
- For diet-, allergy- or texture-sensitive items, choose only an
- approved replacement or select no substitution. If an item is
- missing and there’s no suitable replacement, tell the overseer
- and use the planned backup meal if needed.

- Build the cart in the Walmart app
- Use the home’s approved account and delivery address. Add only
- what’s short. Check package sizes, quantities, proposed
- replacements, the delivery window and the total with fees and
- any tip.

4. Review before checkout

7. Send the cart to the admin overseer

- Check the delivery and record the cost
- The receiving caregiver matches items and quantities to the
- order, checks package condition and refrigerates or freezes
- perishables promptly. Flag missing, wrong or damaged items for
- refund or replacement. Save the receipt and record actual spend.

Share the cart or screenshots in the approved staff channel. Include the details below. Don’t place the order yourself unless you’ve been explicitly granted checkout privileges. COPY INTO YOUR CART HANDOFF Home: ______ | Week: 1 / 2 | Cart link/screenshots: ______ | Quantity changes or proposed replacements: ______ Estimated total with fees/tip: $______ | Delivery window: ______ | Receiving caregiver: ______

LEVEL 10 PLAYBOOK / REVIEW DRAFT
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Week 1 Walmart Shopping List (1 of 4)$t$, 'level-10-cg-108-week-1-walmart-shopping-list-1-of-4',
  $md$*Food Service*

Cold, bread & wraps | WEEK 1 WITH CANNED BEANS: $357.56

Target: $300–$350. Empty-pantry shop shown; $313.92 if pantry check items and butter are stocked.

ITEM / WALMART | PACK | BUY | UNIT PRICE | LINE TOTAL | SHOPPING NOTE

Freeze and label 1¾ lb for Week 2; cut breasts

Boneless skinless chicken breast | 5 lb | 2 | $14.72 | S | $29.44 | into cutlets.

Freeze remaining thigh meat for another menu

Boneless skinless chicken thighs | 3 lb | 1 | $9.87 | $9.87 | cycle.

93% lean. Freeze the 1 lb left from Week 1 for

Lean ground turkey | 3 lb | 2 | $15.92 | $31.84 | Week 2.

Priced with tilapia. Allow 35 oz for 7 portions

Plain frozen white-fish fillets | 2 lb | 2 | $8.87 | $17.74 | each week.

Large eggs | 60 count | 1 | $8.12 | S | $8.12 | Recipe count: 58 in Week 1; 43 in Week 2.

14½ cups W1; 19 cups W2 at ~8 oz/cup. Check

Plain unsweetened Greek yogurt | 32 oz | 4 | $3.28 | $13.12 | label and usable amount.

Milk is for recipes and waffles; buy a half gallon

Milk | 1 gallon | 1 | $3.19 | $3.19 | instead if cheaper.

Pasteurized cheddar block | 8 oz | 2 | $1.97 | $3.94 | Slice or shred one product for both weeks.

Unsalted butter | 16 oz | 1 | $2.96 | $2.96 | Need is in tablespoons; 1 lb = 32 tbsp.

Buy a fresh pack each week; freeze extras for a

Fully cooked breakfast sausage links | 12 count | 1 | $4.97 | $4.97 | future rotation.

Week 2: use 10 from Week 1 plus 4 from a new

Frozen plain waffles | 24 count | 1 | $4.14 | $4.14 | box.

Budget 20 usable slices per loaf; freeze leftovers

100% whole-wheat bread | 20 oz loaf | 4 | $1.97 | $7.88 | promptly.

Count: 14 tacos + 7 quesadillas W1. Use only

Soft whole-wheat tortillas | 10 count | 3 | $2.76 | $8.28 | soft wraps.

SECTION SUBTOTAL $145.49

Price check: Nov 20, 2026 Pacific. Comparison store: Florin Rd #2735, Sacramento 95823; choose your home’s store and delivery address in Walmart.

L = Walmart listing; S = nearby Sacramento snapshot; E = estimate; M = marketplace. Florin Road stock and checkout totals are unverified.

Budget option: dry white beans instead of marketplace cans. See page 3.

Food subtotal only: excludes delivery, tip, taxes if applicable, extra drinks/snacks, resident-specific add-ons and the separate facility food reserve.

WEEK 1 / SHOPPING & PREP | 01 / 04
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Week 1 Walmart Shopping List (2 of 4)$t$, 'level-10-cg-109-week-1-walmart-shopping-list-2-of-4',
  $md$*Food Service*

Produce & frozen vegetables | WEEK 1 WITH CANNED BEANS: $357.56

Tap an item to open Walmart. Use the exact pack size listed or adjust the count before ordering.

ITEM / WALMART | PACK | BUY | UNIT PRICE | LINE TOTAL | SHOPPING NOTE

Bananas | each | 16 | $0.20 | $3.20 | Count; Walmart may charge by weight.

Count at pickup: 19 W1, 11 W2. Budget assumes

Apples | 3 lb bag | 4 | $3.26 | $13.04 | 6 usable apples per bag.

Navel oranges | each | 12 | $0.88 | $10.56 | Count; choose loose or equivalent bag.

Yukon Gold / gold potatoes | 5 lb bag | 1 | $6.74 | $6.74 | 7 lb in Week 2; unused potatoes carry if sound.

Whole carrots | 2 lb bag | 2 | $2.26 | $4.52 | Allow trim loss; includes soup and sides.

Yellow onions | 3 lb bag | 1 | $3.46 | $3.46 | Reuse sound onions from Week 1.

Celery | 1 bunch | 1 | $2.87 | $2.87 | Backup soup included.

Slicing cucumbers | each | 4 | $0.76 | $3.04

Green cabbage | per head | 2 | $2.68 | $5.36 | One small head plus 4 cups in Week 1.

Baby spinach | 10 oz | 1 | $2.00 | $2.00 | 2 cups W1; about 9 packed/chopped cups W2.

Lemons | each | 5 | $0.68 | $3.40 | Includes juice; optional garnish not priced.

Limes | each | 4 | $0.22 | $0.88

Fresh garlic | 1 bulb | 1 | $0.64 | $0.64 | 6 cloves W1; 9 W2.

Fresh ginger | ~0.35 lb | 1 | $1.39 | $1.39 | 1 tsp grated; price by weight.

Frozen green beans | 12 oz | 5 | $0.98 | $4.90 | Both green bean sides plus soup W1.

Frozen mixed vegetables | 12 oz | 4 | $0.98 | $3.92 | Allow about 5 oz per cup; reuse W1 remainder.

Frozen broccoli florets | 12 oz | 2 | $1.16 | $2.32 | No sauce or added salt.

Frozen stir-fry vegetables | 20 oz | 2 | $2.84 | $5.68 | 5 cups; two packs if using 20 oz.

Frozen corn kernels | 12 oz | 2 | $0.98 | $1.96

SECTION SUBTOTAL $79.88

Buy by count or weight as listed. Rinse and prep for the cards; weigh produce with trim loss in mind. Walmart may adjust variable-weight prices.

WEEK 1 / SHOPPING & PREP | 02 / 04
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Week 1 Walmart Shopping List (3 of 4)$t$, 'level-10-cg-110-week-1-walmart-shopping-list-3-of-4',
  $md$*Food Service*

Cans, broth & grains | WEEK 1 WITH CANNED BEANS: $357.56

Tap an item to open Walmart. Use the exact pack size listed or adjust the count before ordering.

ITEM / WALMART | PACK | BUY | UNIT PRICE | LINE TOTAL | SHOPPING NOTE

Old-fashioned rolled oats | 42 oz | 1 | $4.18 | $4.18 | 7 cups per week; about 2.8 oz/cup.

Dry brown rice | 32 oz | 1 | $1.37 | $1.37 | 2 cups W1; 1¾ cups W2.

Dry long-grain white rice | 32 oz | 1 | $1.82 | $1.82 | 3½ cups W1; 2½ cups W2.

Dry brown lentils | 16 oz | 1 | $1.92 | $1.92 | 2 dry cups for lunch soup.

Dry penne | 16 oz | 1 | $1.24 | $1.24

Dry whole-grain penne | 16 oz | 1 | $1.74 | $1.74 | Week 1 pasta bake.

Marketplace price; ZIP availability and shipping

White beans, no salt added / low sodium | 15 oz can | 8 | $5.49 | M | $43.92 | unconfirmed.

Black beans, no salt added | 15 oz | 5 | $0.92 | $4.60

Chickpeas, no salt added / low sodium | 15 oz | 3 | $1.98 | $5.94

Diced tomatoes, no salt added | 14.5 oz | 2 | $0.96 | $1.92

Lower sodium jar is ½ oz short. Use full jar;

Lower-sodium marinara / pasta sauce | 23.5 oz | 1 | $2.53 | $2.53 | adjust sauce if needed.

Tomato sauce, no salt added | 8 oz can | 3 | $0.48 | $1.44 | Three 8-oz cans equal the recipe’s 24 oz.

W1 uses vegetable broth for both cards that say

Vegetable broth, low sodium | 32 fl oz | 5 | $3.47 | $17.35 | low-sodium broth.

Cook or freeze per instructions; no opened stock

Chicken broth, low sodium | 32 fl oz | 1 | $1.54 | $1.54 | assumed.

SECTION SUBTOTAL $91.51

Each week includes the backup soup. Match low/no-salt labels where listed; confirm substitutions against each resident’s instructions.

Budget option: buy two 32 oz bags of dry Great Northern beans for $4.44 instead of $43.92 canned. Week 1 becomes $318.08.

Shop the dry beans. Allow prep time; portion 12 cups cooked/drained for Week 1 and 9 for Week 2. Confirm yield before relying on carryover.

WEEK 1 / SHOPPING & PREP | 03 / 04
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Week 1 Walmart Shopping List (4 of 4)$t$, 'level-10-cg-111-week-1-walmart-shopping-list-4-of-4',
  $md$*Food Service*

Pantry check first | WEEK 1 WITH CANNED BEANS: $357.56

Tap an item to open Walmart. Use the exact pack size listed or adjust the count before ordering.

ITEM / WALMART | PACK | BUY | UNIT PRICE | LINE TOTAL | SHOPPING NOTE

Approx. tbsp needed includes individual recipes

Olive oil | 17 fl oz | 1 | $6.12 | $6.12 | calling for olive oil.

Neutral oil (canola) | 48 fl oz | 1 | $3.97 | $3.97 | Spices and oil may already be in the kitchen.

Pure maple syrup | 8 fl oz | 1 | $5.48 | $5.48 | ¼ cup each week; refrigerate opened per label.

Mayonnaise | 15 fl oz | 1 | $2.18 | $2.18

Yellow mustard | 8 oz | 1 | $0.82 | $0.82

Ketchup | 24 oz | 1 | $1.72 | $1.72

Plain breadcrumbs | 15 oz | 1 | $1.27 | $1.27

Reduced-sodium soy sauce | 15 fl oz | 1 | $1.76 | $1.76

Cornstarch | 16 oz | 1 | $1.97 | $1.97 | 1 tbsp; buy only if absent.

Week 2 uses 3 tsp; jar bought in Week 1 covers

Garlic powder | 3.4 oz | 1 | $1.08 | $1.08 | both.

Ground cinnamon | 2.5 oz | 1 | $1.27 | $1.27

Black pepper | 3 oz | 1 | $3.58 | $3.58

Italian seasoning | 0.95 oz | 1 | $1.08 | $1.08

Dried oregano | 0.87 oz | 1 | $1.08 | $1.08

Ground cumin | 2.5 oz | 1 | $1.48 | $1.48

Mild chili powder | 3 oz | 1 | $1.08 | $1.08

Dried parsley | 0.4 oz | 1 | $1.08 | $1.08

Dried thyme | 0.75 oz | 1 | $2.12 | $2.12

Bay leaves | 0.12 oz | 1 | $1.54 | $1.54

SECTION SUBTOTAL $40.68

Check unopened or usable supplies before purchasing. Label, date and rotate leftovers; follow the home’s storage and food-safety procedures.

WEEK 1 / SHOPPING & PREP | 04 / 04
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Week 2 Walmart Shopping List (1 of 4)$t$, 'level-10-cg-112-week-2-walmart-shopping-list-1-of-4',
  $md$*Food Service*

Cold, bread & wraps | WEEK 2 WITH CANNED BEANS: $313.72

Target: $300–$350. Includes usable Week 1 stock; allow $368.71 if shopping Week 2 from scratch.

ITEM / WALMART | PACK | BUY | UNIT PRICE | LINE TOTAL | SHOPPING NOTE

Use 1¾ lb reserved plus new stock. Cut breasts

Boneless skinless chicken breast | 5 lb | 2 | $14.72 | S | $29.44 | into cutlets.

Lean ground turkey | 3 lb | 2 | $15.92 | $31.84 | Use 1 lb reserved plus 4½ lb from new packs.

Use about 29 oz reserved plus 6 oz new. Divide

Plain frozen white-fish fillets | 2 lb | 1 | $8.87 | $8.87 | into 7 portions.

Large eggs | 18 count | 3 | $2.47 | $7.41 | Recipe count: 58 in Week 1; 43 in Week 2.

14½ cups W1; 19 cups W2 at ~8 oz/cup. Check

Plain unsweetened Greek yogurt | 32 oz | 5 | $3.28 | $16.40 | label and usable amount.

Milk is for recipes and waffles; buy a half gallon

Milk | 1 gallon | 1 | $3.19 | $3.19 | instead if cheaper.

Pasteurized cheddar block | 8 oz | 1 | $1.97 | $1.97 | Use 4 oz reserved plus 6 oz from a new block.

Use Week 1 stock; top up only if short. Need is in

Unsalted butter | 16 oz | Use W1 | $2.96 | $0.00 | tablespoons; 1 lb = 32 tbsp.

Buy a fresh pack each week; freeze extras for a

Fully cooked breakfast sausage links | 12 count | 1 | $4.97 | $4.97 | future rotation.

Frozen plain waffles | 24 count | 1 | $4.14 | $4.14 | Use 10 waffles reserved plus 4 from a new box.

Plain hummus | 10 oz | 2 | $2.87 | $5.74 | 1¾ cups, about 14–15 oz depending on brand.

Check Week 1 stock before ordering. Budget 20

100% whole-wheat bread | 20 oz loaf | 3 | $1.97 | $5.91 | usable slices per loaf; freeze leftovers promptly.

Soft whole-wheat tortillas | 10 count | 1 | $2.76 | $2.76 | Use 9 wraps reserved plus 5 from a new pack.

Whole-wheat pita pockets | 6 count | 2 | $2.24 | $4.48

SECTION SUBTOTAL $127.12

Price check: Nov 20, 2026 Pacific. Comparison store: Florin Rd #2735, Sacramento 95823; choose your home’s store and delivery address in Walmart.

L = Walmart listing; S = nearby Sacramento snapshot; E = estimate; M = marketplace. Florin Road stock and checkout totals are unverified.

Budget option: dry white beans instead of marketplace cans. See page 3.

Food subtotal only: excludes delivery, tip, taxes if applicable, extra drinks/snacks, resident-specific add-ons and the separate facility food reserve.

WEEK 2 / SHOPPING & PREP | 01 / 04
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Week 2 Walmart Shopping List (2 of 4)$t$, 'level-10-cg-113-week-2-walmart-shopping-list-2-of-4',
  $md$*Food Service*

Produce & frozen vegetables | WEEK 2 WITH CANNED BEANS: $313.72

Tap an item to open Walmart. Use the exact pack size listed or adjust the count before ordering.

ITEM / WALMART | PACK | BUY | UNIT PRICE | LINE TOTAL | SHOPPING NOTE

Bananas | each | 8 | $0.20 | $1.60 | Count; Walmart may charge by weight.

Apples | 3 lb bag | 2 | $3.26 | $6.52 | 11 apples; aim for at least 6 per bag.

Navel oranges | each | 8 | $0.88 | $7.04 | Count; choose loose or equivalent bag.

Pears | 3 lb bag | 1 | $5.32 | $5.32 | Count at pickup: at least 4 pears.

Frozen berries, unsweetened | 16 oz | 3 | $3.72 | $11.16 | 7 cups; defrost for oatmeal and yogurt.

Strawberries | 1 lb | 2 | $4.34 | $8.68 | 3½ cups sliced; buy 2 lb or portion a larger pack.

Cantaloupe | each | 1 | $1.85 | $1.85 | 3½ cups chopped; pick a medium melon.

Seedless grapes | ~2.25 lb bag | 1 | $4.21 | $4.21 | Allow 3½ cups; final price by weight.

Yukon Gold / gold potatoes | 5 lb bag | 2 | $6.74 | $13.48 | Need 7 lb; choose equivalent packs.

Sweet potatoes | 3 lb bag | 2 | $3.68 | $7.36 | Need 3¼ lb; use loose if cheaper.

Whole carrots | 2 lb bag | 2 | $2.26 | $4.52 | Allow trim loss; includes soup and sides.

Yellow onions | 3 lb bag | 1 | $3.46 | $3.46 | Use ¾ lb reserved plus new onions.

Celery | 1 bunch | 1 | $2.87 | $2.87 | Backup soup included.

Slicing cucumbers | each | 3 | $0.76 | $2.28

Green cabbage | per head | 1 | $2.68 | $2.68 | One small head plus 4 cups in Week 1.

Bell peppers | each | 3 | $0.49 | $1.47

Baby spinach | 10 oz | 1 | $2.00 | $2.00 | Allow ~9 chopped or packed cups.

Romaine hearts | 3 hearts | 1 | $3.63 | $3.63 | 2 cups shredded.

Lemons | each | 3 | $0.68 | $2.04 | Includes juice; optional garnish not priced.

Limes | each | 1 | $0.22 | $0.22

Fresh garlic | 1 bulb | 1 | $0.64 | $0.64 | 6 cloves W1; 9 W2.

Fresh parsley | 1 bunch | 1 | $1.07 | $1.07 | 2 tbsp chopped for pita.

Frozen green beans | 12 oz | 2 | $0.98 | $1.96 | Use 2 oz reserved plus new bags.

Frozen mixed vegetables | 12 oz | 2 | $0.98 | $1.96 | Use 3 oz reserved plus new bags.

Frozen broccoli florets | 12 oz | 2 | $1.16 | $2.32 | No sauce or added salt.

Frozen peas | 12 oz | 3 | $0.98 | $2.94 | 5 cups; split between fish and lunch soup.

SECTION SUBTOTAL $103.28

Buy by count or weight as listed. Rinse and prep for the cards; weigh produce with trim loss in mind. Walmart may adjust variable-weight prices.

WEEK 2 / SHOPPING & PREP | 02 / 04
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Week 2 Walmart Shopping List (3 of 4)$t$, 'level-10-cg-114-week-2-walmart-shopping-list-3-of-4',
  $md$*Food Service*

Cans, broth & grains | WEEK 2 WITH CANNED BEANS: $313.72

Tap an item to open Walmart. Use the exact pack size listed or adjust the count before ordering.

ITEM / WALMART | PACK | BUY | UNIT PRICE | LINE TOTAL | SHOPPING NOTE

Use Week 1 stock; top up only if short. 7 cups

Old-fashioned rolled oats | 42 oz | Use W1 | $4.18 | $0.00 | per week; about 2.8 oz/cup.

Use Week 1 stock; top up only if short. 2 cups

Dry brown rice | 32 oz | Use W1 | $1.37 | $0.00 | W1; 1¾ cups W2.

Check Week 1 stock before ordering. 3½ cups

Dry long-grain white rice | 32 oz | 1 | $1.82 | $1.82 | W1; 2½ cups W2.

Dry pearled barley | 11 oz | 1 | $2.74 | $2.74 | Pearled quick barley: cook per package timing.

Dry penne | 16 oz | 1 | $1.24 | $1.24

Marketplace price; ZIP availability and shipping

White beans, no salt added / low sodium | 15 oz can | 6 | $5.49 | M | $32.94 | unconfirmed.

Black beans, no salt added | 15 oz | 3 | $0.92 | $2.76

Pinto beans, no salt added | 15.5 oz | 2 | $0.92 | $1.84

Chickpeas, no salt added / low sodium | 15 oz | 3 | $1.98 | $5.94

Diced tomatoes, no salt added | 14.5 oz | 3 | $0.96 | $2.88

Crushed tomatoes | 28 oz can | 1 | $2.17 | $2.17

Lower sodium jar is ½ oz short. Use full jar;

Lower-sodium marinara / pasta sauce | 23.5 oz | 1 | $2.53 | $2.53 | adjust sauce if needed.

W1 uses vegetable broth for both cards that say

Vegetable broth, low sodium | 32 fl oz | 5 | $3.47 | $17.35 | low-sodium broth.

Cook or freeze per instructions; no opened stock

Chicken broth, low sodium | 32 fl oz | 2 | $1.54 | $3.08 | assumed.

SECTION SUBTOTAL $77.29

Each week includes the backup soup. Match low/no-salt labels where listed; confirm substitutions against each resident’s instructions.

If you bought dry beans in Week 1 and still have enough for 9 cups cooked and drained, skip the canned beans: Week 2 becomes $280.78.

If the carryover is missing, expired or improperly stored, buy the full amount before service. Never rely on assumed household inventory.

WEEK 2 / SHOPPING & PREP | 03 / 04
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Food Service: Week 2 Walmart Shopping List (4 of 4)$t$, 'level-10-cg-115-week-2-walmart-shopping-list-4-of-4',
  $md$*Food Service*

Pantry check first | WEEK 2 WITH CANNED BEANS: $313.72

Tap an item to open Walmart. Use the exact pack size listed or adjust the count before ordering.

ITEM / WALMART | PACK | BUY | UNIT PRICE | LINE TOTAL | SHOPPING NOTE

Use Week 1 stock; top up only if short. Approx.

Olive oil | 17 fl oz | Use W1 | $6.12 | $0.00 | tbsp needed includes individual recipes calling

Use Week 1 stock; top up only if short. Spices

Neutral oil (canola) | 48 fl oz | Use W1 | $3.97 | $0.00 | and oil may already be in the kitchen.

Use Week 1 stock; top up only if short. ¼ cup

Pure maple syrup | 8 fl oz | Use W1 | $5.48 | $0.00 | each week; refrigerate opened per label.

Plain breadcrumbs | 15 oz | Use W1 | $1.27 | $0.00 | Use Week 1 stock; top up only if short.

Tomato paste | 6 oz | 1 | $0.86 | $0.86 | 1 tbsp needed; freeze extra in small portions.

All-purpose flour | 2 lb | 1 | $1.47 | $1.47 | 1 tbsp; buy only if absent.

Use Week 1 stock; top up only if short. Week 2

Garlic powder | 3.4 oz | Use W1 | $1.08 | $0.00 | uses 3 tsp; jar bought in Week 1 covers both.

Black pepper | 3 oz | Use W1 | $3.58 | $0.00 | Use Week 1 stock; top up only if short.

Italian seasoning | 0.95 oz | Use W1 | $1.08 | $0.00 | Use Week 1 stock; top up only if short.

Dried oregano | 0.87 oz | Use W1 | $1.08 | $0.00 | Use Week 1 stock; top up only if short.

Ground cumin | 2.5 oz | Use W1 | $1.48 | $0.00 | Use Week 1 stock; top up only if short.

Mild chili powder | 3 oz | Use W1 | $1.08 | $0.00 | Use Week 1 stock; top up only if short.

Dried parsley | 0.4 oz | Use W1 | $1.08 | $0.00 | Use Week 1 stock; top up only if short.

Dried thyme | 0.75 oz | Use W1 | $2.12 | $0.00 | Use Week 1 stock; top up only if short.

Dried basil | 0.8 oz | 1 | $1.08 | $1.08

Sweet paprika | 2.12 oz | 1 | $2.62 | $2.62 | Use sweet/regular paprika, not hot or smoked.

SECTION SUBTOTAL $6.03

Check unopened or usable supplies before purchasing. Label, date and rotate leftovers; follow the home’s storage and food-safety procedures.

WEEK 2 / SHOPPING & PREP | 04 / 04
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Oral Care & Mealtime Safety: Oral Care & Mealtime Safety$t$, 'level-10-cg-118-oral-care-mealtime-safety',
  $md$*Oral Care & Mealtime Safety*

01 / QUICK GUIDE

Help residents eat and care for their mouths with dignity. Confirm individual directions instead of relying on memory.

Check the plan before serving Verify the resident, current prescribed food texture and separate drink thickness, allergies, care instructions and any equipment or supervision needed. If something does not match, pause and get it clarified.

Support independence and choice Ask what the resident prefers, explain the assistance you can offer and honor refusal. Offer choices that meet the verified instructions; do not substitute a texture or beverage that has not been approved.

Follow the trained assistance plan Use resident-specific positioning, equipment, pacing and supervision only as trained and directed. Observe changes while the resident eats or drinks. Do not improvise swallowing techniques.

Act promptly on a concern Stop offering food or drink if a swallowing concern arises, stay with the resident, notify the lead promptly and follow the approved plan. For suspected severe choking or imminent danger, call 911 immediately and follow first-aid training and dispatcher directions.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Oral Care & Mealtime Safety: Food and drink are separate$t$, 'level-10-cg-119-food-and-drink-are-separate',
  $md$*Oral Care & Mealtime Safety*

02 / DIET VERIFICATION

Use the current authorized instruction for each. These food names are examples from the IDDSI framework, not resident-specific orders or preparation instructions.

Food / Verify the exact prescribed texture IDDSI examples: Level 6 Soft & Bite-Sized, Level 5 Minced & Moist, and Level 4 Pureed. They are distinct. Do not replace one with another or assume regular food cut smaller will meet the prescribed texture.

Drinks / Verify thickness separately IDDSI drinks range from Level 0 Thin to Level 4 Extremely Thick. A Level 4 food order does not automatically mean Level 4 drinks. Verify what applies to beverages, as well as anything used with meals or oral care if relevant.

“Mechanical soft” is not an exact match If the order only says “mechanical soft,” or the order, meal ticket or care plan conflicts, do not infer an IDDSI level. Pause the unresolved item and involve the designated lead promptly to obtain authorized clarification rather than delaying needed care without a plan.

Know which standard applies California RCFE rules require medically necessary diets prescribed by the resident’s physician. IDDSI gives standardized vocabulary; it does not tell you which texture a resident needs.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Oral Care & Mealtime Safety: Assist safely and respectfully$t$, 'level-10-cg-120-assist-safely-and-respectfully',
  $md$*Oral Care & Mealtime Safety*

03 / MEALTIME

The resident’s current care plan governs support. Complete any required training and verify details with the designated lead before helping.

Check before the first bite or sip Confirm the tray matches the resident and plan, including sides, sauces, beverages and mixed textures. If anything is uncertain, pause that item. Obtain a verified alternative through the lead; do not water down, thicken, blend or swap on your own.

Give only the assistance identified Encourage independent participation as able. Use the trained care plan for posture, pace, tools and supervision; do not rush or offer more than the resident is ready to accept. Do not introduce a new straw, feeding technique or swallowing exercise on your own.

Observe a change from baseline Examples include repeated coughing, throat clearing, wet or gurgly voice, food remaining in the mouth, new chewing difficulty, or painful swallowing. Stop offering intake and seek prompt guidance. These signs do not diagnose a swallowing condition and absence of signs does not rule one out.

Severe choking is an emergency An individual who cannot breathe, speak or cough effectively may be severely choking. Call 911 and follow your first-aid training, facility emergency procedure and dispatcher guidance. Do not wait for supervisor approval.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Oral Care & Mealtime Safety: Oral care with dignity$t$, 'level-10-cg-121-oral-care-with-dignity',
  $md$*Oral Care & Mealtime Safety*

04 / MOUTH CARE

Oral care is part of daily support. Ask first, explain what you will do, and preserve privacy and independence.

Support brushing and mouth care Use the resident’s current oral-care plan, approved supplies and infection-control procedure. Let the resident do what they can. Assist only as trained and authorized. Do not assume everyone can safely rinse, spit or use mouthwash.

Give dentures individual care With permission, support removal, cleaning and storage per the resident’s plan and dental instructions. Identify supplies to the resident, handle carefully, and report any loose, broken or missing denture. Do not force insertion or change the wearing routine on your own.

If the resident declines Do not force or shame. Ask what would make care more comfortable and offer appropriate choices. Record the actual outcome and follow the resident’s plan for offers, notifications and follow-up.

Notice and report changes Report new pain, mouth sores, bleeding, swelling, uncomfortable fit or new trouble chewing or swallowing through the approved process. Document facts, when it began if known, and who will follow up.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Oral Care & Mealtime Safety: Resolve it before the next meal$t$, 'level-10-cg-122-resolve-it-before-the-next-meal',
  $md$*Oral Care & Mealtime Safety*

05 / FOLLOW-THROUGH

Separate the observation from the instruction. Incoming staff must know what is verified, what is not and who will close the gap.

Write down what actually happened Record what was served or paused, the time, the observed or reported change, your action, and when and whom you notified. Avoid clinical labels you did not verify.

Route different kinds of questions appropriately The designated lead coordinates oral health questions with the dental team and food or drink directions with the authorized clinician and swallowing specialist as appropriate. A staff relay, unverified note or old menu is not authority to change care.

Check the approved record Confirm any authorized changes are reflected in the resident’s care instructions and kitchen/service records. Hand off the current verified plan, unresolved items, owner, next step and due time.

Worked note “During lunch at 12:15 p.m., resident coughed repeatedly while drinking. I stopped offering the drink and notified the designated lead at 12:17. Lead will confirm current drink instructions before further assistance and update the next shift.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Oral Care & Mealtime Safety: Four situations to rehearse$t$, 'level-10-cg-123-four-situations-to-rehearse',
  $md$*Oral Care & Mealtime Safety*

06 / PRACTICE

Role-play with fictional records and no food, drink or equipment in anyone’s mouth. Explain the first safe action and the handoff.

01 / Ticket says “mechanical soft” Do not map the phrase to an IDDSI level. Pause the unresolved item and contact the designated lead for authorized clarification. Verify the drinks separately.

02 / Pureed meal, unverified drink A pureed food order does not set drink thickness. Check the current drink instruction and verify what was prepared; do not serve the unresolved beverage.

03 / Denture hurts Give the resident privacy and respect refusal. Report the pain and fit concern, document the facts, and follow verified directions. Do not force the denture or independently change diet.

04 / New coughing or severe choking For a swallowing concern, pause intake and seek prompt guidance. If the resident cannot breathe, speak or cough effectively, use emergency action now. Demonstrate how you would call for help, not how to do first aid.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Oral Care & Mealtime Safety: Coach a safe meal$t$, 'level-10-cg-124-coach-a-safe-meal',
  $md$*Oral Care & Mealtime Safety*

07 / COACH SHEET

Review this guide alongside the home’s current policies, resident-specific directions and hands-on training. It does not replace clinical assessment or certified first aid.

Observable coaching checks Caregiver verifies current separate food and beverage directions; catches an ambiguous order; demonstrates consent, dignity and scope; recognizes when to escalate or call 911; and identifies how to close the handoff.

Mission & vision Serving God by Serving Others. Matthew 25:35-40. Revolutionize the industry with self-sustaining Level 10 care homes, Level 10 caregivers, and Level 10 service.

References California Title 22: §87555 food service, §87464 basic services, §87465 dental care and emergencies. IDDSI Framework · NIA oral care · ASHA swallowing concerns · Red Cross choking.

- Coach notes
- Caregiver / coach / date
- Skill to revisit / follow-up date

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Infection Prevention & Hygiene: Clean hands. Safer care.$t$, 'level-10-cg-125-clean-hands-safer-care',
  $md$*Infection Prevention & Hygiene*

A quick reference for every shift. Standard precautions are for everyone, not just people who look sick. Use your home’s approved Infection Control Plan alongside this guide.

**1. Clean your hands at the right moments**  
Before care and clean tasks; after care, body fluids, gloves, or touching the resident’s surroundings. Wash with soap and water after toileting, before handling food, when visibly dirty, and after care when norovirus is suspected.

**2. Change PPE between tasks and people**  
Choose personal protective equipment (PPE) for the task and follow the home plan. Keep used gloves, gowns and dirty equipment out of clean spaces. Clean hands again after removing PPE.

**3. Reset the space for the next person**  
Clean and disinfect shared equipment before it goes to another resident. Follow the equipment maker and product label, including wet contact time. Keep clean and used items separate.

**4. Notice changes and speak up promptly**  
Tell the administrator or on-call lead promptly about illness or a change from baseline. Call 911 immediately for an emergency. Do not wait for a manager to respond before calling.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others We show care in the small things people count on: clean hands, a fresh space, a drink they can safely enjoy, and a calm response when something changes. Our vision: “To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Infection Prevention & Hygiene: Break the chain between tasks$t$, 'level-10-cg-126-break-the-chain-between-tasks',
  $md$*Infection Prevention & Hygiene*

Protect the next resident, the clean supplies and yourself. Gloves never replace clean hands.

WHEN SOAP AND WATER MATTERS

Wash with soap and running water Scrub palms, backs of hands, thumbs, fingertips and between fingers for at least 20 seconds. Rinse and dry. Use soap and water when hands are visibly dirty, after using the toilet, before preparing food, and after care/contact when norovirus is suspected.

ON THE MOVE

Use approved alcohol-based hand rub when appropriate If hands are not visibly soiled and soap and water is not specifically needed, use the approved product. Cover all surfaces and rub until dry. Model hand hygiene and offer residents help before meals and after toileting.

GLOVES

GOWN

MASK

EYE PROTECTION

Choose PPE for the exposure Wear gloves when contact with blood, body fluids, mucous membranes, broken skin or contaminated items is likely. Use a gown for anticipated clothing or skin contamination and appropriate mask and eye protection (or face shield as appropriate) for splash risk. Follow the home plan for disease-specific PPE. Remove used PPE in the designated area, then clean your hands.

Example: after brief care, before clean care Remove used gloves, clean hands, and put on new gloves only if the next task requires them. Never handle the clean cart, phone or another resident’s supplies with used gloves.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Infection Prevention & Hygiene: Leave it clean for the next person$t$, 'level-10-cg-127-leave-it-clean-for-the-next-person',
  $md$*Infection Prevention & Hygiene*

A visibly clean surface is not necessarily disinfected. Use the right product, the right order and the full time on the label.

**1. Separate used from ready**  
Put used equipment in the designated area, not on the clean cart. Do not share single-use items. Where the plan calls for it, dedicate reusable equipment to one resident.

**2. Clean first, then disinfect**  
Remove visible soil. Follow both the equipment maker’s instructions and the EPA-registered product label: appropriate use, dilution if applicable and wet contact time. Never mix chemicals. If instructions conflict or a product is missing, stop and ask the lead.

**3. Reset the room and high-touch items**  
Clean frequently touched surfaces on the home’s schedule and when soiled: doorknobs, rails, faucets, commode handles and switches. Disinfect reusable medical equipment before care of another resident, including shared cuffs or thermometers as applicable.

**4. Handle soiled linen and spills safely**  
Use task-appropriate PPE. Bag soiled linen at point of use in the designated container, do not shake it, and keep it off the floor and away from clean stock. For blood, vomit or stool spills, keep others clear and follow the home’s spill procedure.

Do not improvise around a missing supply Set the item aside, mark it as not ready, and tell the lead what is missing. The administrator or Infection Control Lead directs enhanced cleaning and PPE when illness or an outbreak calls for it.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Infection Prevention & Hygiene: Toileting, hygiene and hydration$t$, 'level-10-cg-128-toileting-hygiene-and-hydration',
  $md$*Infection Prevention & Hygiene*

Keep care private and offer choices. Follow the resident’s current care plan, clinician orders and swallowing instructions.

DIGNITY FIRST

Offer timely, private toileting and clean care Respond to requests promptly and offer help according to preference and care plan. Use fresh supplies, wipe front to back when applicable, and replace wet or soiled briefs or clothing promptly. Help with hand hygiene.

INDIVIDUAL HYDRATION & SWALLOWING PLAN

Offer fluids the resident can safely drink Offer preferred, permitted drinks at routine opportunities and keep them accessible as the plan allows. Follow ordered fluid limits and prescribed liquid consistency, positioning, equipment and assistance. No blanket fluid restriction, universal intake target or withholding drinks to avoid toileting. Never force a drink.

COMPARE WITH BASELINE

Notice changes and report facts Report repeated refusals, much less intake or urine than usual, pain or burning with urination, blood in urine, new urgency, fever, or new confusion. If coughing, choking or a wet voice develops with drinking, pause the offer and escalate for guidance; call 911 if emergency signs are present.

Confusion alone does not diagnose a UTI Report new confusion promptly as a change from baseline. Describe what changed and when. Staff do not diagnose, request antibiotics as a default or change the fluid or swallowing plan themselves.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Infection Prevention & Hygiene: Act early and report facts$t$, 'level-10-cg-129-act-early-and-report-facts',
  $md$*Infection Prevention & Hygiene*

Start with immediate safety. Protect privacy and keep routine care, hydration, comfort and supervision going as directed.

**1. Call 911 for a medical emergency**  
Examples include severe trouble breathing, sudden stroke signs or unresponsiveness. Do not wait for a callback. Then inform the administrator and follow dispatcher instructions and the home’s emergency plan.

**2. Report resident illness promptly**  
Tell the administrator or on-call lead about new fever, respiratory symptoms, vomiting, diarrhea or a meaningful change from baseline. Report onset, observed symptoms, known exposures, who else is ill, and actions already taken. Document facts in the approved private record.

**3. Notify the lead if you become ill**  
Before shift, contact your supervisor and follow the sick-work policy before reporting for duty. If symptoms start during shift, stop tasks that could expose others, notify the lead promptly and arrange a safe handoff. Follow the administrator’s work-exclusion and return instructions.

**4. Follow the home’s plan, not a blanket rule**  
Use directed precautions. The administrator or Infection Control Lead checks clinical and public-health directions and decides appropriate measures. Never lock someone in, announce a diagnosis, or impose a blanket visitor ban or isolation rule on your own.

The administrator handles external reporting Escalate suspected clusters immediately; do not wait for lab confirmation to raise concern. The administrator checks licensing and local public health rules, deadlines and any resident/representative notifications, logs contacts, and communicates instructions to each shift.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Infection Prevention & Hygiene: What would you do first?$t$, 'level-10-cg-130-what-would-you-do-first',
  $md$*Infection Prevention & Hygiene*

Use these at a shift huddle. Ask a caregiver to explain the first move, whom they tell and what the next shift needs to know.

SCENARIO 01

SHARED EQUIPMENT

A shared blood pressure cuff was just used Do not take it straight to the next resident. Put it in the used area, clean and disinfect per device and product directions, observe contact time, and return it to clean storage only when ready. If suitable supplies are missing, tell the lead.

SCENARIO 02

POSSIBLE CLUSTER

Two residents develop vomiting and diarrhea Call the administrator or on-call lead promptly; report onset times, symptoms, shared exposures and actions already taken. Use task-appropriate PPE, wash with soap and water after affected contact, and follow the approved spill and enhanced cleaning plan. Do not call it norovirus unless confirmed.

SCENARIO 03

CHANGE FROM BASELINE

A resident with a swallowing plan is suddenly confused Check immediate safety and report the change promptly. Note when the resident was last at baseline, what you observed, and known intake or urinary symptoms. Do not assume UTI, thin prescribed liquids or force fluids. Call 911 if emergency signs are present.

Handoff close: “Here’s what changed, what I did, who knows, and what still needs to happen.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Infection Prevention & Hygiene: Show the next shift it was done$t$, 'level-10-cg-131-show-the-next-shift-it-was-done',
  $md$*Infection Prevention & Hygiene*

Use for coaching and process verification. Keep individual health details in the approved private record, not on this worksheet.

- HOME: ____________________ DATE: ____________ SHIFT: ____________
- CHECKED BY: ______________________ FOLLOW-UP OWNER: ______________

Hand hygiene and PPE Observe a clean-to-dirty-to-clean task. Look for clean hands before care and after gloves, safe PPE removal and access to supplies.

Shared equipment and surfaces Check clean/used equipment zones and ask for a live label read: right product, compatible surface and wet contact time.

Resident hygiene and fluids Ask staff to locate the current assistance and swallowing instructions privately; observe a respectful offer without pressure.

Illness and escalation Ask who takes the call before shift, after hours, and in an emergency. Verify that report time and handoff are recorded privately.

Fix, owner and recheck Record the correction, who owns it and when you will recheck it. Verify on another shift as appropriate.

This worksheet supports coaching; it is not a substitute for required training or incident records.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Infection Prevention & Hygiene: Coach the habits. Verify the plan.$t$, 'level-10-cg-132-coach-the-habits-verify-the-plan',
  $md$*Infection Prevention & Hygiene*

Use this chapter for training reinforcement. It does not replace the facility’s approved Plan of Operation or medical and public health direction.

ADMINISTRATOR

INFECTION CONTROL LEAD

Keep the home’s Infection Control Plan current Designate and train the Infection Control Lead. Verify §87470 training before independent work with residents, ongoing training, and proper PPE training for staff and volunteers before being around residents and annually thereafter as applicable. Review procedures at least annually, when public health determines an epidemic outbreak occurred, and if licensing requests it.

VERIFY DEADLINES AND DOCUMENT THE CALL

Check current rules when illness spreads Apply the home’s plan and current clinical/public-health direction. §87211(a)(2) requires epidemic outbreaks threatening welfare, safety or health to be reported to licensing within 24 hours by phone or fax and to the local health officer when appropriate; separate disease-specific rules can be faster. Do not wait for the next shift.

OFFICIAL REFERENCES

CLICK TO OPEN

CA Title 22 §87470: Infection control

CDSS LIC 9282: Residential plan

CA Title 22 §87211: Reporting

CDSS provider notices / emergency 911

CDC: Core infection control practices

CDC: Preventing norovirus

NIH/NIDDK: Bladder health and fluids

IDSA: Confusion and bacteriuria

Sources checked November 2026. This guide is for nonmedical RCFE staff within their approved duties.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Medication Assistance & Documentation: Medication Assistance & Documentation$t$, 'level-10-cg-133-medication-assistance-documentation',
  $md$*Medication Assistance & Documentation*

Medication Assistance & Documentation A practical workbook for consistent, accurate and respectful medication assistance in our care homes.

The Level 10 habit Check the approved record. Assist only within your role. Record what actually happened. Speak up immediately when something does not match.

- Our mission
- Serving God by Serving Others. Matthew 25:35-40.

Our vision Revolutionize the industry with self-sustaining Level 10 care homes, Level 10 caregivers, and Level 10 service.

How to use this workbook Review with your trainer. Use only fictional information in practice. Use current resident-specific instructions, approved records and facility policy on shift.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Medication Assistance & Documentation: Assist, do not decide$t$, 'level-10-cg-134-assist-do-not-decide',
  $md$*Medication Assistance & Documentation*

01 / ROLE

Medication assistance is not the same as independently deciding, prescribing or administering treatment. Work only within your approved role.

Before assistance Check the correct resident and compare the current order, approved live MAR and pharmacy label. Confirm that the medication, strength, recorded directions and scheduled time agree. Review any resident-specific instructions through the approved process.

During assistance Explain what you are doing, respect privacy and the resident’s choice, and assist with self-administration only as trained and authorized. If you are unsure whether a task is within your role, stop and ask the designated lead.

If information is unclear Do not choose between conflicting instructions or make up a substitute. Get the assigned lead involved promptly so the discrepancy can be clarified with the appropriate clinician or pharmacy.

Hard stops Do not independently change a dose, schedule, product or route. Do not decide to crush, split or open a medication. Leave medicines in original labeled containers. Lock centrally stored medication with authorized access only and follow special storage instructions. Only the dispensing pharmacist may alter the label.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Medication Assistance & Documentation: One action, the right record$t$, 'level-10-cg-135-one-action-the-right-record',
  $md$*Medication Assistance & Documentation*

02 / RECORDS

The live Medication Assistance Record (MAR) and LIC 622 answer different questions. An entry in one does not replace an entry in the other.

Live MAR: What actually happened? The SSC live MAR tracks each scheduled opportunity and what took place. Initial immediately after you actually provide the assistance. Never initial ahead of time or for another caregiver. Record the actual outcome using the home’s approved method.

LIC 622: What was received and tracked? LIC 622 is the Centrally Stored Medication and Destruction Record, used to document centrally stored medication and related receipt/record details, and destruction when applicable. The authorized person completes the applicable fields. It does not confirm any given dose was assisted.

When the outcome was not routine A refusal, omission, unavailable supply or uncertain prior entry is not a completed assistance. Record what you observed, use the approved exception notation and escalate as required. Use the approved correction or late-entry process; do not erase, backdate or silently replace a record.

Worked example At 2:15 p.m., a sealed supply arrived. It belongs in the receiving/central record process. At the scheduled round, record separate actual assistance on the live MAR only after it occurs.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Medication Assistance & Documentation: Make the records match$t$, 'level-10-cg-136-make-the-records-match',
  $md$*Medication Assistance & Documentation*

03 / ORDERS

Reconciliation means comparing what the approved records say and escalating any mismatch; it is not a caregiver making a clinical choice.

When a medication starts or changes Send the new information through the designated process. Confirm that the authorized lead has reconciled the current order, medication list, pharmacy label/supply and live MAR before using the new directions. Do not handwrite a change unless policy specifically authorizes your role to do so.

When a medication is stopped Alert the designated lead promptly so the current order, MAR, medication list and supply can be reconciled. Do not use the old stock based on an outdated MAR; safeguard it through the approved handling process.

When two prescribers give different directions Do not decide which instruction takes priority or assume the newest message controls. State the exact conflict and whether a dose is due. The assigned lead coordinates clarification with the authorized clinician and documents the confirmed instruction and resulting updates.

A closed loop is a verified change A voicemail or message is not resolution. Confirm who owns the follow-up and when they will check back. Hand off an unresolved discrepancy and the next action.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Medication Assistance & Documentation: Return from the hospital$t$, 'level-10-cg-137-return-from-the-hospital',
  $md$*Medication Assistance & Documentation*

04 / TRANSITIONS

A discharge creates a reconciliation checkpoint. Familiar packaging or the previous MAR does not show that the old regimen still applies.

Before the next scheduled assistance Notify the lead promptly upon return. Gather the incoming paperwork and available pharmacy information in the approved record. Point out any missing instructions and any medication due soon.

Compare every reported change Have the authorized lead reconcile the discharge instructions with the pre-hospital record, available pharmacy label and current live MAR. Flag new, stopped, changed, missing or duplicate entries. Do not interpret uncertain directions yourself.

Make the handoff explicit Record the time of return, what came with the resident, what is unresolved, who is handling it, and when to check back. The incoming caregiver should repeat the open action and its owner.

Worked example The discharge sheet says “stop Sample A,” but Sample A still appears on tonight’s MAR. Do not assist based on the old line. Flag it now for the assigned lead; document the mismatch and verify the update through the approved process.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Medication Assistance & Documentation: Refusals, omissions & refills$t$, 'level-10-cg-138-refusals-omissions-refills',
  $md$*Medication Assistance & Documentation*

05 / EXCEPTIONS

A blank field does not tell the next shift what happened. Chart what you know, flag what you do not, and assign a next action.

Refusal Respect the resident’s choice. Ask why without pressure and listen; never force or hide medication. In the live MAR, record not taken using the approved code and factual notes, including any reason offered. Route notification to the prescribing clinician through the approved process, following the care plan and documented instructions; escalate promptly if timely guidance is needed. Record instructions received and hand them off. Do not automatically retry or double a dose.

Omission or unclear entry Check the approved records and alert the designated lead promptly. Do not give an extra or catch-up dose on your own. Document the actual outcome, notification and assigned follow-up. If a resident may be in immediate danger, follow the emergency procedure without delay.

Supply running low Use the approved refill process. Historical SSC practice: check Mondays, call the pharmacy with 7 days left if refills remain, or start 10 days early with pharmacy and prescriber if none remain. These are not state deadlines; confirm current practice with the administrator. Act sooner if supply may not last. Assign follow-up, verify receipt and use LIC 622A as applicable.

Say what someone else can act on “Scheduled assistance not completed. Resident declined at 6:05 p.m.; designated lead notified at 6:12 p.m. Incoming shift to verify follow-up through the approved process.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Medication Assistance & Documentation: PRN: Check before assisting$t$, 'level-10-cg-139-prn-check-before-assisting',
  $md$*Medication Assistance & Documentation*

06 / AS-NEEDED

PRN means as needed. Do not infer resident eligibility, symptoms or the next dose from memory. Use the current written instructions and approved process.

Required for assisted PRN: Verify the current order Section 87465(e) requires a signed and dated physician order on a prescription blank in the file. The order and label must specify the symptoms, exact dose, minimum hours between doses and maximum doses in 24 hours.

Resident can determine and clearly communicate need If documented by the physician, staff may assist with PRN prescription or over-the-counter (OTC) medication under section 87465(b).

Resident cannot determine need, but clearly describes symptoms Section 87465(c) is an OTC pathway only. Designated staff follow the physician’s written instructions, including when to stop and seek re-evaluation, and record the date, time, dose and response. Do not extend this OTC pathway to prescription medication.

Resident cannot determine need or clearly report symptoms When the resident can do neither, section 87465(d) requires physician direction before each dose of prescription or OTC PRN. Record the contact date/time, directions and each dose, date/time and response.

If anything is unclear, get help now Contact the designated lead. Never choose a PRN, change directions or improvise assistance. In an emergency, follow the home’s emergency procedure immediately.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Medication Assistance & Documentation: Practice with a partner$t$, 'level-10-cg-140-practice-with-a-partner',
  $md$*Medication Assistance & Documentation*

07 / PRACTICE

Use these fictional examples in a supervised role-play. Identify the first safe action, what to chart and who owns follow-up.

01 / Receipt versus assistance A refill is delivered at 3:10 p.m. The medication is scheduled for 7 p.m. Where does receiving get recorded, and when should the live MAR be initialed?

02 / Conflicting sources The new label differs from the current live MAR. A dose is coming due. What do you say to the lead, and what do you avoid doing?

03 / Unclear or incomplete pass The prior box is blank and the resident says they already took the medication. What information do you record, and how do you prevent a duplicate?

- Write one clear handoff
- What I saw / what I did
- Owner / next action / check-back time

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Medication Assistance & Documentation: Show the Level 10 habit$t$, 'level-10-cg-141-show-the-level-10-habit',
  $md$*Medication Assistance & Documentation*

08 / TRAINER CHECK

Trainer: ask the caregiver to demonstrate the response on real blank training materials; do not use resident information or actual medications in role-play.

Answer key 1. Use the receipt/central record process; initial the live MAR only immediately after actual assistance. 2. Do not guess; promptly report the exact mismatch and that a dose is due, then verify the clarified record. 3. Do not record as given or repeat the dose on your own; verify with the approved record and lead, document the actual facts and name a next action.

Observed demonstration Caregiver distinguished LIC 622 from the live MAR; found a mismatch; charted actual assistance without precharting; handled a refusal or uncertain entry; stated the owner, action and check-back time.

Trainer reference California CDSS RCFE Regulations, Title 22, section 87465 CDSS LIC 622: Centrally Stored Medication and Destruction Record CDSS RCFE Medication Guide | LIC 622A refill record This workbook does not replace required training, hands-on instruction, competency testing or annual training. Follow approved SSC policy and resident-specific directions.

- Training follow-up
- Caregiver / Trainer / Date
- Skill to revisit / follow-up date

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Mobility & Fall Prevention: Before You Help a Resident Move$t$, 'level-10-cg-142-before-you-help-a-resident-move',
  $md$*Mobility & Fall Prevention*

Support the resident’s independence without asking them to do more than is safe today. Use their current plan and your approved training.

**1. Know what help is planned**  
Check the current plan for the level of help, approved equipment, and any staff or training needed for the task. If the plan is unclear, get direction before attempting assistance.

**2. Ask permission and give the person time**  
Explain the help you are offering and ask what they want to do themselves. Let them set the pace. Protect privacy and let them decline routine help without shaming or pressure.

**3. Check the route, equipment and footwear**  
Make sure there is enough light and that the route is clear and dry. Confirm planned equipment is available and suitable, and offer proper footwear consistent with the person’s plan and preferences.

**4. Pause if something is different or not available**  
Do not improvise a lift, substitute equipment or ask the person to prove what they can do. Keep them supported, request qualified help and promptly report a new concern through the approved procedure.

Immediate danger or medical emergency? Call 911. If someone has fallen, use the Level 10 Resident Safety & Incident Response chapter and the home’s approved procedure.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Jesus identifies with those we serve, including those who are sick. Protect dignity and choice while making the care people rely on safe and dependable.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Mobility & Fall Prevention: Set the person up to succeed$t$, 'level-10-cg-143-set-the-person-up-to-succeed',
  $md$*Mobility & Fall Prevention*

Look at the route as the resident uses it, not just from the doorway. Maintain access to approved supports without turning safety into unnecessary restriction.

- Bedroom and path to the bathroom
- Check that the lighting works and the route is clear. With
- permission, put the approved call method, fitted footwear and
- usual mobility aid where the resident can reach them safely as
- planned. Ask before moving belongings.

- Bathroom and common routes
- Notice wet floors, loose mats, clutter, unstable furniture or an
- obstructed path. Protect people from an immediate hazard and
- report what needs a lasting fix. Verify the whole route
- afterward.

Use equipment as assigned Offer the mobility aid specified by the plan. Report missing, damaged or poorly fitting equipment and seek qualified direction. Do not adjust or substitute equipment on your own.

Illustrations do not show actual SSC rooms or substitute for checking the physical space.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Mobility & Fall Prevention: Two ordinary moments$t$, 'level-10-cg-144-two-ordinary-moments',
  $md$*Mobility & Fall Prevention*

Use real words and the resident’s plan. An invitation and a small setup can protect independence better than a rushed instruction.

WALKER OUT OF REACH

The walker is across the room Avoid: “Just stand up; I’ll pull you.” Try: “Would you like me to bring your walker, or would you rather wait a moment?” Then: Use the resident’s assigned aid and planned level of help. If the walker is missing or unsafe, get direction before assisting rather than using someone else’s.

NIGHTTIME BATHROOM

A resident asks to use the bathroom at night Avoid: “Go ahead, it’s just a few steps.” Try: “Would you like the light on? Let me make sure the way is clear and get the help you usually use.” Then: Check the route, approved aid, footwear and assigned assistance. Give privacy, respond without rushing, and make sure the agreed way to ask for help stays accessible.

If the resident declines your offer Find out what they prefer, respect their response and follow their plan. If the situation cannot safely wait, contact the designated lead through the approved procedure; an urgent emergency goes to 911.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Mobility & Fall Prevention: New unsteadiness or a fall$t$, 'level-10-cg-145-new-unsteadiness-or-a-fall',
  $md$*Mobility & Fall Prevention*

A change in mobility is information to act on. Do not diagnose, test balance on your own or keep attempting the usual move when it no longer looks safe.

NEW OR DIFFERENT NEEDS

The usual level of help is no longer enough Notice: The resident says, “I feel much less steady than yesterday,” and asks for more help. Pause the planned movement and support the person without an unapproved move. Get help promptly through the home’s procedure and give the facts. For a medical emergency, call 911.

ACT FIRST

DO NOT GUESS WHAT HAPPENED

You find someone on the floor Use the home’s approved fall response and the Level 10 Resident Safety & Incident Response chapter (page 3, “Fall or choking”). If there is an emergency or immediate danger, call 911 and follow dispatch. Do not lift or move the person without direction unless immediate danger makes staying there unsafe.

EXAMPLE

OBJECTIVE NOTE AND HANDOFF

“At 7:20 p.m., the resident said they felt unsteady and asked for more help than they usually use. I stopped the planned move and notified the designated lead at 7:22. The lead will confirm the approved next step before the next attempt.”

Record what changed, when, actions taken and whom you notified. Name the next owner and due time; the incoming caregiver confirms.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Mobility & Fall Prevention: Keep the plan usable across shifts$t$, 'level-10-cg-146-keep-the-plan-usable-across-shifts',
  $md$*Mobility & Fall Prevention*

The practice can fail if directions are unclear, equipment is missing or too few trained staff are available. Check the system before blaming the caregiver or resident.

**1. Demonstrate a safe setup, not a generic transfer**  
Show how to check lighting, the path, the approved aid and help method. Practice the words for asking permission, giving time and reporting a change.

**2. Verify staff know their own limits**  
Ask: “What would make you pause? Who would you ask for help?” If approved assistance requires specific training, equipment or additional staff, arrange them through the approved process.

**3. Escalate a mismatch; update through the proper role**  
The administrator coordinates qualified input, approved plan updates and supervision if needs change. Share the current instructions privately with each affected shift instead of relying on a verbal workaround.

**4. Observe a normal shift and recheck after coaching**  
Verify the person gets the right support and room to do what they can. Check the night routine as well as a daytime one when relevant. Record the observation and verify any correction.

OUR VISION

PRACTICE THAT HOLDS ACROSS SHIFTS

“To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.” People should not lose their independence or the help they need when a different caregiver comes on duty.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Mobility & Fall Prevention: Check, practice, recheck$t$, 'level-10-cg-147-check-practice-recheck',
  $md$*Mobility & Fall Prevention*

Use for staff practice or an approved readiness check. Keep resident identifiers and private details in the approved care record, not on this sheet.

QUICK CHECKS

Current plan and staff role verified

Permission and preferred help offered

Lighting, clear path and footwear checked

Assigned aid and help method accessible

- Home / shift / date / staff role
- Note whether this was practice or an ordinary check.

What was observed or practiced Use specific facts. Was the resident’s planned level of help understood?

One correction or coaching point What should be different next time? Record any immediate safety action in the proper record.

Next action / named owner / agreed recheck Recheck on the shift where the concern was seen or another relevant shift, including nights.

What the recheck verified Record who verified the result and when. Keep unresolved or worsening concerns open and escalate.

A checked box is not proof that a hazard or staffing gap was resolved.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Mobility & Fall Prevention: Connect the care plan to real needs$t$, 'level-10-cg-148-connect-the-care-plan-to-real-needs',
  $md$*Mobility & Fall Prevention*

The administrator uses the current rules, the resident’s preferences and qualified input to make the plan usable. This guide does not teach transfers or replace hands-on training. PHYSICAL SAFETY AND RESIDENT RIGHTS

Keep routes clear and supports usable §87307(d)(6) addresses unobstructed passageways and stairways. Check the actual route with the resident’s usual equipment in mind. Keep supports accessible without confining a person or adding restrictions or restraints on your own.

CARE CHANGES AND APPROVED FOLLOW-THROUGH

Observe, report and reappraise as required §87466 calls for observation, help with unmet needs, documentation of changes, and alerting the resident’s physician and responsible person through the appropriate process. §87463 requires a written reappraisal when there is a significant change or at least every 12 months, whichever comes first. Refer clinical exercise, equipment or medication changes to qualified professionals.

OFFICIAL REFERENCES

CLICK TO OPEN

CDSS: Fall Awareness and Prevention training CDC: Fall prevention resources for caregivers CDC STEADI: Patient and caregiver resources Title 22 §87307: Personal accommodations and services Title 22 §87466: Observation of the resident Title 22 §87463: Reappraisals CDSS: current Title 22 RCFE regulations index Companion chapter: Level 10 Resident Safety & Incident Response, page 3, “Fall or choking.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Nighttime Care & Overnight Routines: Nighttime Care & Overnight Routines$t$, 'level-10-cg-149-nighttime-care-overnight-routines',
  $md$*Nighttime Care & Overnight Routines*

01 / QUICK GUIDE · REVISED

Nighttime Care & Overnight Routines Support sleep without making assistance harder to reach. The overnight plan must match the home and the people who live there.

Start with the approved staffing plan Confirm who is assigned, who must stay awake, who is on call, how to reach backup and which resident-specific rounds or assistance are due. Do not assume a sleeping arrangement is permitted because it is familiar.

Show residents how to get help Point out the bell, chime or other approved way to request help. Check that the resident can reach and use it; confirm it works. Explain what to do if it does not work.

Respond promptly and calmly Acknowledge the call, go to the resident as needed, and help within the current care plan and your training. Escalate new or urgent needs; do not defer required care until morning. For bedtime, overnight and morning continence support, see page 5.

Make the morning handoff specific Document observations, assistance and notifications. Tell the next shift what changed and what is open, and confirm the owner, next action and time.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Nighttime Care & Overnight Routines: Know the overnight plan$t$, 'level-10-cg-150-know-the-overnight-plan',
  $md$*Nighttime Care & Overnight Routines*

02 / STAFFING

Do not copy another home’s staffing setup. The administrator verifies the correct arrangement and communicates assignments and backup before shift start.

10 p.m. to 6 a.m. / Fewer than 16 residents Under §87415, the baseline is a qualified person on call on the premises. This minimum does not grant permission to sleep; individual needs and other applicable requirements may call for awake staff.

10 p.m. to 6 a.m. / 16 to 100 residents Under §87415, at least one qualified employee must be on duty, awake and on the premises, plus another employee on call and capable of responding within 10 minutes.

Dementia-related awake coverage Under §87705(c)(2), in a home with fewer than 16 residents, if any resident with diagnosed dementia is determined to require awake nighttime supervision, at least one employee must be on duty and awake.

Check the home, not just the minimum Administrator confirms the applicable staffing, needs and approved plans, and any specific license or fire-clearance conditions. If your assignment, required staff or backup is unclear or absent, notify leadership immediately; do not silently accept a gap.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Nighttime Care & Overnight Routines: Show how to ask for help$t$, 'level-10-cg-151-show-how-to-ask-for-help',
  $md$*Nighttime Care & Overnight Routines*

03 / START OF SHIFT

Every resident should have a practical way to request help at night. A device is useful only if it can be reached, understood and heard or noticed by assigned staff.

Orient, invite, and test Show the resident the approved bell, chime or alternate signal. Invite them to try it with you and explain who will respond. With permission, confirm the equipment is within easy reach from their usual position and test it according to the home’s procedure.

Confirm the backup Check how the alert gets to assigned staff. If a device fails or a resident cannot use it, tell the designated lead immediately and arrange the approved alternative. Confirm it stays in place until resolved; never substitute a device for required supervision. Where a regulatory signal system is required, respond immediately from the assigned location. A visual-only signal requires an awake responder.

Support sleep around required care Offer preferences for lights, noise and routine help. Keep voices and light low when appropriate, explain before assisting, and protect dignity. Do each required check, scheduled task and response even if the resident is sleeping.

Use a plain-language introduction “If you need help tonight, here is how to reach me. Would you like to try it together? If it doesn’t work, follow this backup we’ve agreed on.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Nighttime Care & Overnight Routines: Respond without delay$t$, 'level-10-cg-152-respond-without-delay',
  $md$*Nighttime Care & Overnight Routines*

04 / IN THE MOMENT

Distinguish routine assistance from a change that needs prompt review or emergency action. Use the care plan and approved emergency procedure.

Routine help Acknowledge the signal and respond promptly. Ask what the resident needs. For toileting, repositioning or other routine help, assist only as trained and according to the resident’s plan. Protect privacy and make sure the call device is reachable again.

New or changing needs Stay attentive to what differs from baseline: repeated calls, new distress, increased help needed or a change in behavior. Record objective facts and alert the designated lead promptly; seek direction instead of changing care yourself.

Emergency For imminent danger or an apparent life-threatening medical crisis, follow the approved emergency procedure and call 911 immediately, subject to applicable documented end-of-life directives under the approved protocol. Call for backup in parallel if available; do not wait for internal permission.

When calls overlap Call for available backup using the approved process if one person cannot safely manage. Report coverage gaps. Do not silence alarms, skip required checks or claim a task was done when it was not.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Nighttime Care & Overnight Routines: Bedtime, overnight & morning$t$, 'level-10-cg-153-bedtime-overnight-morning',
  $md$*Nighttime Care & Overnight Routines*

05 / CONTINENCE

Keep the resident comfortable, clean and dry. Follow the resident’s own care plan, preferences and consent.

At bedtime and again in the morning Offer toileting and ask permission to check privately whether a brief, clothing or linens need changing. Explain the help you will provide and protect dignity. If the resident declines, respect their choice, offer alternatives, and document or escalate per the plan.

Overnight: Respond when needed Follow individualized checks and assistance intervals and respond to calls or observed need. There is no blanket midnight round. When you find a wet or soiled brief or linens, offer prompt help to clean and dry the resident and replace affected items. Use approved supplies and trained procedures; do not defer to morning.

Provide hydration as directed Do not impose a blanket evening fluid cutoff. Offer hydration consistent with clinician instructions and the resident’s fluid or swallowing plan. Ask the designated lead if directions are unclear.

Report changes and hand off Record the help offered and given, any refusal, and what you observed. Promptly report new pain, redness, irritation, skin breakdown or a change from baseline. At morning handoff, state what remains open, who owns it and when to check back.

Practice references National Institute on Aging: urinary incontinence | MedlinePlus: skin care and incontinence California Title 22 §87625(b)(2), (9): Check residents during periods when they are known to be incontinent, including at night. Do not withhold fluids to control incontinence.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Nighttime Care & Overnight Routines: Keep one clear record$t$, 'level-10-cg-154-keep-one-clear-record',
  $md$*Nighttime Care & Overnight Routines*

06 / MORNING HANDOFF

Keep resident information in approved records and channels. Share only what the incoming team needs to continue care safely.

Record what you observed and did Include time, what changed, the resident’s words when useful, observed signs or needs, assistance given, notifications and response. Do not use vague labels such as “difficult” or mark a check completed if you did not do it.

Hand off the open item Say what still needs action, who owns it and when it will be checked. Confirm the incoming caregiver repeats the open item and knows any interim plan or escalation path.

Verify closure The owner checks the result and records what resolved the issue. A text, voicemail or unconfirmed plan is not closure.

Worked example “At 2:10 a.m. the bell did not sound during a test. I alerted the overnight lead and used the approved interim support plan. Day lead will verify repair and successful retest before closing.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Nighttime Care & Overnight Routines: Three overnight decisions$t$, 'level-10-cg-155-three-overnight-decisions',
  $md$*Nighttime Care & Overnight Routines*

07 / PRACTICE

Practice with fictional resident information only. Explain what you would do, when you would escalate and how you would close the loop.

01 / A chime cannot be reached A resident cannot reach the call device from bed. Ask and involve the resident. Use the approved temporary alternative, alert the lead, and verify it is accessible and works.

02 / A routine call becomes a new need A resident asks for toileting help but suddenly needs more support than their plan describes. Keep them safe, use your approved backup/escalation path, and do not improvise a transfer.

03 / Awake coverage is uncertain The assignment is unclear and a staff member says “we always sleep here.” Check the administrator-approved plan and escalate the gap now. Prior informal practice does not establish what is permitted.

- Write one morning handoff
- What changed / what I did
- Owner / next action / check-back time

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Nighttime Care & Overnight Routines: Coach a reliable night shift$t$, 'level-10-cg-156-coach-a-reliable-night-shift',
  $md$*Nighttime Care & Overnight Routines*

08 / COACH SHEET

Practice the device check, a routine call, an escalation and a morning handoff. Use the actual home’s approved procedure in staff orientation.

Observable coaching checks Caregiver confirms staffing and backup; shows the resident how to call; tests and fixes access or escalates; preserves quiet and dignity without missing care; uses the emergency pathway promptly; and verifies an open-action handoff.

Mission & vision Serving God by Serving Others. Matthew 25:35-40. Revolutionize the industry with self-sustaining Level 10 care homes, Level 10 caregivers, and Level 10 service.

California references §87415 night supervision · §87303(i) signal systems · §87411 staffing · §87705 dementia · §87466 observation · §87465(g) emergency response. The regulatory signal-system requirement applies to homes licensed for 16 or more and homes with separate floors or buildings; a home’s routine bell or chime is not automatically that system. §87625(b)(2), (9) managed incontinence and hydration (see page 5)

- Coach notes
- Caregiver / coach / date
- Skill to revisit / follow-up date

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: When Something Goes Wrong$t$, 'level-10-cg-157-when-something-goes-wrong',
  $md$*Resident Safety & Incident Response*

Quick shift reference. Protect the person, get the right help, and make sure the next shift knows what still needs to happen.

Emergency or immediate danger? Call 911 now. Do not wait for the administrator, family, a chart check or shift change. Follow the dispatcher’s instructions and your current training.

**1. Stay with the person if safe; get help**  
Protect others and maintain supervision. If another caregiver is available, ask them by name to call or help and confirm they heard you.

**2. Notify the designated administrator or on-call lead**  
Once emergency help is activated, or in parallel if staffed, report what happened, what is changing and what you have done. For non-emergencies, use the resident’s plan and approved escalation procedure promptly.

**3. Document facts and hand off what is still open**  
Record who did what and when. Use only approved private records. Give incoming staff a next action, named owner and due time; confirm they understand.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Jesus identifies with those we serve, including the sick. Act quickly, explain what you are doing, and protect the person’s privacy and dignity. Our vision: “To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.”

This training guide supports, but does not replace, the resident’s plan, the home’s approved procedures, emergency dispatch or hands-on certification.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: What to say on the 911 call$t$, 'level-10-cg-158-what-to-say-on-the-911-call',
  $md$*Resident Safety & Incident Response*

Give the location first. Use a calm voice and say what you can observe. Answer questions and stay on the line until told to hang up.

FIRST WORDS

PRACTICE SCRIPT

“I’m at [street address, city, room or entrance], a residential care home. My callback number is [number]. An adult resident [what you saw or heard]. They are [what you observe now]. This started or was first noticed at [time, if known]. Tell me what to do while help is coming.”

**1. Take instructions from dispatch**  
Report changes as they happen. If you do not know, say so. Do not pause to look up records while dispatch is asking questions.

**2. If help is available, assign tasks by name**  
Have someone meet responders and someone maintain supervision of other residents, as staffing permits and the home plan directs. Retrieve relevant emergency documents only if this does not delay care.

**3. Pass essential information, privately**  
Give responders the facts, time, actions already taken and relevant care documents if available. Then follow the designated notification route for the administrator and verified, authorized contacts.

Dignity under pressure Tell the resident simply what is happening: “I’m here. I’ve called for help.” Reduce the audience, reassure other residents and do not give updates in a public space.

References for calling 911 and safety examples are on page 11.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: Fall or choking$t$, 'level-10-cg-159-fall-or-choking',
  $md$*Resident Safety & Incident Response*

Do not use a practice page as a first-aid protocol. Use dispatch instructions, current training and the home’s approved response.

FOUND ON THE FLOOR

A caregiver finds a resident on the floor Act: Stay with the resident if safe and call for help. If they are unresponsive, seriously hurt or there is immediate danger, call 911 now. Do not attempt to lift them or move them without direction, unless remaining where they are puts them in immediate danger. If there is no apparent emergency, promptly follow the home’s fall procedure and get direction. Say and record: “At 7:12 a.m., I found the resident on the bedroom floor. I did not see a fall. They said, ‘My hip hurts.’” Record what was done and who was notified.

SUSPECTED CHOKING

At lunch, a resident suddenly cannot speak or breathe Act: Call 911 immediately or direct an available person to call while you respond according to dispatch instructions and current first-aid training. Do not delay for an administrator call. Say and record: “At 12:18 p.m., the resident stopped speaking during lunch and appeared unable to breathe.” Tell responders what you saw and what staff did, including timing.

After immediate help Report and document the event even if the situation appears to resolve. Follow qualified direction and the resident’s plan for any further observation or changes.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: Sudden or unusual changes$t$, 'level-10-cg-160-sudden-or-unusual-changes',
  $md$*Resident Safety & Incident Response*

Know what is usual for the resident. A caregiver reports the change, not a diagnosis, and uses the right escalation route.

SUDDEN CHANGE

CALL 911

A resident suddenly has trouble speaking Act: Sudden speech trouble or one-sided weakness is an emergency: call 911 immediately, even if it improves. Report when symptoms first appeared or when the person was last known to be as usual, if known. Say: “At 2:05 p.m., the resident’s words became hard to understand. They spoke as usual at 1:45.” Do not delay to perform your own test.

URINARY SYMPTOMS

REPORT, DO NOT DIAGNOSE

A resident says it hurts to urinate Notice: They report burning and ask for the bathroom more than usual. Record the words, times and observed changes. Do not label it a UTI or assume confusion means a UTI. Act: Notify the designated lead promptly using the resident’s plan and approved procedure so a qualified clinician can guide evaluation. Report any worsening. If it becomes an emergency, call 911. Do not: Start treatment, give leftover medication or wait for the next shift to raise the concern.

Keep it objective: “The resident asked to use the restroom three times between 9 and 10 a.m. and said, ‘It burns.’” Include the action taken and any follow-up someone accepted.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: A medication concern$t$, 'level-10-cg-161-a-medication-concern',
  $md$*Resident Safety & Incident Response*

Treat uncertainty as something to report promptly. Do not guess, make up a dose or silently fix a chart entry.

EXAMPLE

OBSERVE BEFORE ASSUMING

You see that the scheduled entry is blank and the resident says, “I already took it.” That does not prove a dose was given or missed. Secure the medication as directed and notify the designated lead through the approved procedure.

**1. Emergency signs? Call 911 first.**  
If the resident is unresponsive, has serious symptoms or is in immediate danger, call 911. Follow dispatch directions and provide the medication details you actually know.

**2. Get direction before another dose or a change**  
Follow the home’s approved medication procedure and obtain qualified direction through the designated route. Do not give an extra dose, skip or change a prescribed dose on your own, or borrow anyone else’s medication.

**3. Record the discrepancy and keep the handoff open**  
Document what the record showed, what the resident said, whom you contacted, the time and the instructions received. Never backfill a dose you cannot verify. Incoming staff confirm who will follow up and when.

Avoid “They definitely missed it.” Say: “At 8:04 a.m., I found no entry for the scheduled dose. The resident said, ‘I already took it.’ I notified the lead and am awaiting direction.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: A resident is not accounted for$t$, 'level-10-cg-162-a-resident-is-not-accounted-for',
  $md$*Resident Safety & Incident Response*

Use the home’s approved missing-person response. Do not set an improvised waiting period or leave other residents without supervision.

Act immediately if the person may be in danger. Call 911 for immediate danger or an emergency. Promptly notify law enforcement as the approved missing-person procedure directs; do not delay needed calls to complete a search.

**1. Use the approved plan and confirm the last known facts**  
Tell the designated lead right away. Report last known time and place, clothing, direction if known and immediate risks. Assign staff coverage before any check of nearby areas under the plan.

**2. Keep responders updated**  
Share factual details directly with authorized responders. Do not broadcast identifying information on social media or personal group chats. Keep a timeline of calls and actions.

**3. When the person is found, update the response**  
Notify responders and the administrator promptly. Arrange follow-up according to the plan and qualified direction. Record where and when the resident was located, observations and next steps.

EXAMPLE

LAST KNOWN FACTS

“At 4:10 p.m. I could not account for the resident. I last saw them near the living room at 3:50 p.m., wearing a blue sweater. The approved response was started and staff coverage for other residents was maintained.”

Do not change or add a restriction on a resident’s movement on your own.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: Carry the facts across settings$t$, 'level-10-cg-163-carry-the-facts-across-settings',
  $md$*Resident Safety & Incident Response*

A transfer is not the end of the incident. Keep the outgoing and return information connected so staff do not have to reconstruct it.

TRANSFER OUT

When the resident leaves with responders Give responders what happened, what the resident was like before the event, actions taken and relevant records available under the home’s procedure. Do not delay urgent transport to collect paperwork. Record departure time, destination if known and who received the information.

RETURN TO THE HOME

When the resident returns Get discharge instructions through the approved route. The designated administrator or lead coordinates clarification of unclear instructions and any care-plan or medication changes with qualified personnel. Do not interpret or implement changes outside your role. Confirm what the next shift is expected to do.

FOLLOW THE DESIGNATED NOTIFICATION ROUTE

Give an authorized family update Use the approved private channel and verified contact. Share confirmed facts, where to get an update if appropriate, and the next step. If more information is pending, name the callback owner and agree on a time. Do not disclose another resident’s details.

Example handoff: “Discharge instructions received. Administrator is confirming the unclear item with the care team. Incoming caregiver will check for the approved update before using any changed instruction.” Observation of the resident (§87466): Observe regularly, assist with unmet needs within your role, document changes and use the home’s process to alert the physician and responsible person.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: Identify the reporting lane$t$, 'level-10-cg-164-identify-the-reporting-lane',
  $md$*Resident Safety & Incident Response*

Caregivers act and notify promptly. The administrator or licensee checks current requirements, starts each applicable clock and documents where reports went.

EVENTS COVERED BY §87211(a)(1)

Written incident report: within 7 days Title 22 §87211(a)(1): from occurrence, written report to CCLD and the person responsible for the resident for any resident death regardless of location, attending-physician-determined serious injury under facility supervision, AED use, or an incident threatening resident health, safety or welfare (including unexplained absence).

CDSS FORM INSTRUCTIONS

NOT A WAITING PERIOD

Initial notification and resident-file copy Follow applicable LIC 624 or death report LIC 624A instructions for next-working-day notification, including licensing, responsible person and placement agency if any. Keep the report copy in the resident record. Earlier or separate requirements still apply.

§87211(a)(2)–(3)

DISTINCT CLOCKS

Outbreaks, major accidents, fires or explosions Covered outbreaks, poisonings, catastrophes or major accidents: phone or fax licensing within 24 hours and the local health officer when appropriate. Fire/explosion: immediately notify local fire authority; if none, State Fire Marshal within 24 hours. Notify licensing by next working day.

§87705(c)(6)

HSC §1569.317

Elopement: separate notification requirement For every elopement covered by §87705(c)(6), notify the resident’s representative, if applicable, immediately upon awareness and CCLD’s Officer of the Day by the next working day; if phoned in, follow §87211 written reporting. Follow the individualized absentee-notification plan in the resident’s record and do not delay emergency help.

Facility incident reports do not replace personal mandated reporting (next page).

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: Abuse reporting and care changes$t$, 'level-10-cg-165-abuse-reporting-and-care-changes',
  $md$*Resident Safety & Incident Response*

An abuse report and a facility incident report can both be required. Protect the resident first; never wait for a manager’s permission to make a mandated report.

KNOWN, SUSPECTED OR ALLEGED ABUSE

WIC §15630 & PIN 26-05-ASC

Most LTC cases: The individual mandated reporter verbally reports to local law enforcement as soon as practicable, no later than 2 hours, and sends written SOC 341 to local law enforcement, the local Long-Term Care Ombudsman and state licensing within 24 hours. Count from observation, learning of the abuse or reasonable suspicion. Narrow exception: If another resident diagnosed with dementia by a licensed physician allegedly caused the abuse and there is no serious bodily injury, send a written report to local law enforcement and the local Long-Term Care Ombudsman within 24 hours. If the exception is not established, do not rely on it. Call 911 for imminent danger.

ADMINISTRATOR

SCREEN EVERY HOSPITAL RETURN

Reappraise when the resident’s needs change §87463: complete written reappraisal at significant change or at least every 12 months, whichever comes first. Confer with the resident, representative as applicable and appropriate staff. For a significant change, notify the appropriate licensed medical professional, applicable specialized provider, resident and representative as applicable immediately or as soon as reasonably possible. Share clinician recommendations as required and document. Align care, supervision and staffing.

Screen for changes on return. Escalate any mismatch in safe staffing, care needs or authorized scope before resuming the old routine. A hospital trip alone does not decide the resident’s return or discharge. LIC 625 is a courtesy tool, not a blanket same-day refiling requirement.

Specialized emergency directions require approved procedures A DNR alone is not a no-911 instruction. Train on applicable hospice or POLST situations using current law and the home’s approved policy.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: Practice, record and verify$t$, 'level-10-cg-166-practice-record-and-verify',
  $md$*Resident Safety & Incident Response*

Role-play away from residents. Practice the call, the objective note, and who owns follow-up; use no identifying details in practice.

TWO-MINUTE OVERSEER DRILL

“You find a resident on the floor. You did not witness a fall.” Ask: What do you do first? What would trigger 911? What will you say without guessing? Who keeps other residents supervised and who checks the handoff? Coach one improvement and recheck it on a later shift.

FIELDS TO COPY INTO THE APPROVED PRIVATE RECORD

Date, time and location / first observed or last known usual

Facts you saw or heard / resident’s words if useful

Action taken / who was notified and when

Instructions received and what remains open

Named owner, due time and incoming confirmation

Verified outcome / who checked and when

Not a substitute for a required form, medication record, resident record or mandated report.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Resident Safety & Incident Response: Verify and keep current$t$, 'level-10-cg-167-verify-and-keep-current',
  $md$*Resident Safety & Incident Response*

Administrators should check applicable forms and current requirements before adopting this guide. The official sources below are clickable. California CDSS: current RCFE regulations index Read Title 22 §§87211, 87463, 87465–87467, 87469, 87506 and 87705 in the current manual parts.

CDSS LIC 624: Unusual Incident/Injury Report Official form instructions; check the official CDSS forms catalog for the current LIC 624A and LIC 625.

CDSS PIN 26-05-ASC: mandated reporting Current elder and dependent adult abuse reporting guidance; see also WIC §15630 and SOC 341.

California Legislature: WIC §15630 Mandated reporting law, including long-term care reporting recipients and timing.

CDSS PIN 24-09-ASC: dementia care changes See §87705 elopement reporting and individualized absentee-notification plan information.

CDSS PIN 25-06-ASC: calling 911 in RCFEs Refer to current §§87465 and 87469 and approved policy for specialized emergency direction.

National 911 Program: calling 911 Location, callback number, emergency details and following dispatcher instructions.

American Red Cross: first-aid steps Use this as a training reference; follow your certification and emergency dispatcher during an event.

- CDC: stroke signs and symptoms
- Sudden speech difficulty or one-sided weakness: call 911 right away.

CDC: about urinary tract infections Symptoms are not a staff diagnosis; a qualified clinician directs evaluation and treatment.

Source check: November 2026. Program-specific duties and facility procedures may also apply.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Protecting Residents from Abuse & Neglect: Protect, report, support$t$, 'level-10-cg-168-protect-report-support',
  $md$*Protecting Residents from Abuse & Neglect*

Quick reference for California RCFE caregivers. You do not need proof to report known or reasonably suspected abuse or neglect.

Immediate danger or a medical emergency? Call 911. Get appropriate help now. Ask another caregiver for support if available. Do not delay emergency help to call a supervisor, complete a form or collect evidence.

**1. Protect the resident and meet immediate needs**  
Ensure approved supervision and support. Move to a private, safer place if safe, appropriate and within your role. Ask whom they want for support; keep the home’s authorized safety process moving.

**2. Make your mandated report promptly**  
If the duty applies, report directly to the required agencies. Do not investigate, confront the person accused, wait for another shift or seek supervisor permission. See exact reporting lanes on page 5.

**3. Notify leadership and document the facts**  
Use the approved internal route as soon as you can without delaying external reporting. Record what was seen or said, times, what you did and which required reports were made.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Jesus identifies with the people we serve. Taking a concern seriously, protecting privacy and acting promptly are ways we honor the person who needs help. Our vision: “To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Protecting Residents from Abuse & Neglect: Make it safe to tell you$t$, 'level-10-cg-169-make-it-safe-to-tell-you',
  $md$*Protecting Residents from Abuse & Neglect*

Speak directly to the resident, in their preferred language and with approved supports. Move the conversation away from an audience when it is safe to do so.

SUPPORTIVE WORDS

Say you are taking it seriously “Thank you for telling me. I take this seriously. What do you need right now to feel safer?” Let them speak in their own words. Ask only what is needed for immediate safety and reporting; avoid leading questions or repeated retelling.

CHOICE AND PRIVACY

Be honest about privacy and reporting “I will share this only with people who need it to help and report it.” Do not promise secrecy. Respect preferences about support and participation; do not withhold a required report because someone asks you to keep it private.

RECOGNIZE THE CONCERN

Watch for more than visible injuries Rough handling, threats or humiliation, sexual abuse, financial exploitation, isolation, neglect, or missed necessary care can require action. An injury, admission or witness is not required for reasonable suspicion. Continue ordinary respectful care and avoid gossip or retaliation.

If the immediate concern involves someone in your usual chain of command, do not wait for them. Make required external reports and use the approved alternate internal route.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Protecting Residents from Abuse & Neglect: Rough handling and missed care$t$, 'level-10-cg-170-rough-handling-and-missed-care',
  $md$*Protecting Residents from Abuse & Neglect*

These examples teach what to do, not how to decide whether a person is guilty. Report based on the facts and reasonable suspicion, not certainty.

POSSIBLE PHYSICAL ABUSE

A resident says someone grabbed them roughly Resident: “They grabbed my arm when I didn’t move fast enough.” Say: “Thank you for telling me. Are you safe right now? I’ll get help.” Do: Protect them from further harm, arrange approved care or emergency help if needed and make the required report promptly. Record the resident’s exact words and visible facts without inspecting, photographing or asking them to demonstrate.

POSSIBLE NEGLECT

Necessary care may have been repeatedly missed Notice: A resident asks for help and says it did not come during two earlier requests. The approved record does not verify the care occurred. Do: Meet the immediate need within your role, notify the designated lead and report when the facts give reasonable suspicion of neglect. Do not mark care complete unless it happened, or wait for a staffing review before reporting.

A report is not an accusation of guilt Describe what you observed or learned and whom you contacted. Let authorized agencies investigate; do not confront, interview witnesses or try to prove a case.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Protecting Residents from Abuse & Neglect: Two cases that are easy to misread$t$, 'level-10-cg-171-two-cases-that-are-easy-to-misread',
  $md$*Protecting Residents from Abuse & Neglect*

Keep protective care, individual reporting and facility documentation moving. Do not use a label, dollar amount or diagnosis to dismiss a concern.

POSSIBLE FINANCIAL ABUSE

“Money is missing from my drawer.” Say: “I’ll take this seriously. Let’s make sure your belongings are safe and get help.” A missing item alone is not proof of theft. Record the resident’s statement and what you know, follow the home’s property process, and make a mandated report if you reasonably suspect financial abuse. Do not wait for an internal review or use a dollar threshold for that report.

NARROW DEMENTIA EXCEPTION

“Another resident hurt me.” Attend to both residents safely and get appropriate help. Only use the narrow written-only reporting lane if the person alleged to have caused the abuse is another resident with dementia diagnosed by a licensed physician and there was no serious bodily injury. A staff guess, “seems fine” or a dementia label alone is not enough. If unclear, use the standard lane. See page 5.

ADMINISTRATOR

SEPARATE THEFT AND LOSS DUTIES

HSC §1569.153 and Title 22 §87218: document lost or stolen resident property valued at $25 or more within 72 hours of discovery. Report to local law enforcement within 36 hours when the administrator has reason to believe property with a current value of $100 or more was stolen. These duties and LIC 9060 do not replace any earlier mandated abuse report.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Protecting Residents from Abuse & Neglect: Know the reporting lanes$t$, 'level-10-cg-172-know-the-reporting-lanes',
  $md$*Protecting Residents from Abuse & Neglect*

Welfare and Institutions Code §15630(b)(1)(A). The clock starts when a mandated reporter observes, learns of or reasonably suspects the abuse or neglect.

STANDARD LANE

ALL OTHER INSTANCES

Call local law enforcement immediately If not immediately possible, call as soon as practicable, no later than 2 hours. For an emergency use 911; otherwise use the verified local law enforcement reporting route. Within 24 hours: Send written SOC 341 to local law enforcement, the local Long-Term Care Ombudsman and the state licensing agency for the RCFE (CCLD).

NARROW EXCEPTION

BOTH CONDITIONS REQUIRED

Written SOC 341 within 24 hours Only when the alleged abuser is another facility resident with dementia diagnosed by a licensed physician and there is no serious bodily injury: submit the written report to local law enforcement and the local Long-Term Care Ombudsman. Do not use this lane if either condition is unclear. Emergency help still comes first.

PERSONAL DUTY

PRESERVE THE TIMELINE

Make sure the report went to each required agency An internal notice is not a mandated report. Do not wait for permission or assume someone else handled it. Use current local agency contact routes and the official confidential form. Record actual call and submission times, agency or recipient and any confirmation.

For a facility incident report or required family notification, see the separate lane on page 6.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Protecting Residents from Abuse & Neglect: A report is not a handoff$t$, 'level-10-cg-173-a-report-is-not-a-handoff',
  $md$*Protecting Residents from Abuse & Neglect*

Do both when they apply. Keep mandated reporting, facility incident reporting and continuing resident care distinct.

WIC §15630

DO NOT DELAY

SOC 341 is the mandated reporter’s report Record the triggering facts, immediate safety needs and direct statements, and send the confidential report to the applicable agencies. Record actual submission details. Use approved routes; do not send through personal email, group chat or a public board.

FACILITY INCIDENT REPORTING

SEPARATE CLOCK AND RECIPIENTS

LIC 624 is a separate facility report The licensee or designated administrator follows Title 22 §87211(a)(1)(D) for covered events threatening resident welfare, safety or health: written report to CCLD and the person responsible for the resident within seven days of occurrence. LIC 624 also gives next-working-day initial notification instructions, including the placement agency if applicable, and retention of a resident-file copy. Other earlier duties still apply.

Continue care and confirm who owns the next step Use the approved private handoff. Record immediate protections, who accepted follow-up, and when to check again. Coordinate authorized notifications using the appropriate route; do not contact an alleged abuser yourself.

Preserve original records using approved procedures. Do not backdate, quietly edit or move records to personal storage.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Protecting Residents from Abuse & Neglect: Write the facts and the timeline$t$, 'level-10-cg-174-write-the-facts-and-the-timeline',
  $md$*Protecting Residents from Abuse & Neglect*

Copy into approved private documentation or use for fictional practice. This is not SOC 341, LIC 624 or another official reporting form.

FICTIONAL EXAMPLE

SEPARATE QUOTE FROM OBSERVATION

“At 10:13 a.m., in a private conversation, the resident said, ‘They grabbed my arm.’ I did not witness the event. I stayed with the resident, requested appropriate support and made the required report.” Record actual notification and submission times separately.

When concern was observed, learned of or reasonably suspected Record the date, time, location and what triggered the reporting clock.

- Resident’s statement and the facts you observed
- Quote separately. Note what you did not see or do not know.

What you did immediately to protect or support the resident Include emergency action, assistance offered and relevant preferences.

Actual calls / written reports / person or agency notified For each, record date and time, verified destination and any confirmation.

Open care follow-up / named owner / when to verify Use the approved private record for details; confirm what is still open at handoff.

Do not wait to finish your note before taking action or making the required report.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Protecting Residents from Abuse & Neglect: Practice it before a real report$t$, 'level-10-cg-175-practice-it-before-a-real-report',
  $md$*Protecting Residents from Abuse & Neglect*

Role-play away from residents with fictional information. Confirm that staff can find verified agency contacts and the approved private records without waiting for a supervisor. SHOW, PRACTICE, RECHECK ACROSS SHIFTS

Teach back the first three steps Ask staff to say the first words to the resident, identify when to call 911, and explain who must receive the mandated report and when. Practice a manager-implicated case and an uncertain dementia exception. Verify each option against the current reporting route without dialing live emergency lines in practice.

Supervisor’s role: remove barriers, never gatekeep Keep the official contacts and forms available. Protect residents and staff against retaliation, support required reporting and verify that continuing care and separate facility duties have named owners.

OFFICIAL REFERENCES

CLICK TO OPEN

California WIC §15630: mandated reporting statute CDSS PIN 26-05-ASC and July 2026 regulatory alignment CDSS SOC 341 (2/24): confidential mandated report CDSS current RCFE regulations index (§87211 and §87218) CDSS LIC 624: Unusual Incident/Injury Report California HSC §1569.153: theft and loss duties CDSS LIC 9060: Resident Theft and Loss Record California Department of Aging: local Ombudsman directory Sources checked November 2026. Verify the approved reporting routes and any additional duties.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Emergency Preparedness & Evacuation: Protect people first$t$, 'level-10-cg-176-protect-people-first',
  $md$*Emergency Preparedness & Evacuation*

Quick reference for any shift. Use your home’s approved Emergency and Disaster Plan and take direction from emergency responders.

Immediate danger? Call 911 as soon as it is safe. Give the exact address and the emergency. Report where residents need help or may be unaccounted for. Do not wait for permission or delay a safe exit to make other calls.

**1. Start the home’s plan**  
Alert staff and residents as safely as the plan directs. Use the approved response for this hazard and directions from responders. Take the assigned role; tell others what you need by name.

**2. Help residents and account for them**  
Give clear, reassuring instructions and the assigned assistance. Keep people supervised in the safe area. Report anyone unaccounted for and their last known location to responders immediately.

**3. Notify leadership and hand off open needs**  
Tell the administrator or designated lead promptly after immediate help is underway, or in parallel if staffed. Give facts, locations, what is changing and who owns follow-up.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Jesus identifies with the people we welcome and care for. In an emergency, no resident is just a number: explain what is happening, use the person’s preferred supports and keep their needs visible all the way to safety. Our vision: “To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Emergency Preparedness & Evacuation: Know your home’s plan$t$, 'level-10-cg-177-know-your-home-s-plan',
  $md$*Emergency Preparedness & Evacuation*

Before working a shift, know where to find the current plan and who is responsible for each function. This guide never replaces the home’s routes, assignments or contacts.

HOME-SPECIFIC INFORMATION

Know where to go and how to get help Point to the primary and alternate exits, assembly area, shelter-in-place locations, and who can confirm an approved relocation destination or ride. Know the home address and approved backup communication method.

ACCESSIBILITY AND RESIDENT DIGNITY

Know who needs which support Review approved needs and evacuation assistance: hearing or language cues, mobility or transfer support, powered equipment, and response to changes in routine. Identify where approved aids are kept and tell the lead if the plan no longer matches someone’s needs.

REVIEW ON EVERY SHIFT, INCLUDING NIGHTS

Know your role and the backup The home plan identifies who coordinates, calls for help, supports movement, counts and supervises residents, arranges transport and makes authorized notifications. If resourcing is short, say so promptly; do not assume someone else has the task.

Know where current emergency materials, authorized keys, lighting and private resident information are kept. Do not post resident names, access codes or private care details on an open reference sheet.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Emergency Preparedness & Evacuation: Smoke or fire at night$t$, 'level-10-cg-178-smoke-or-fire-at-night',
  $md$*Emergency Preparedness & Evacuation*

An alarm sounds and a caregiver notices smoke. Do not assume someone else has called. Keep the response focused on safe exit and immediate help.

Activate the fire response; call 911 from safety. Follow the home’s fire plan. If safe to do so, call as soon as possible or direct someone by name to call while safe evacuation begins. Do not delay evacuation to collect supplies.

**1. Use the safe route the plan and responders direct**  
Use the assigned safe exit or approved alternative if the first is blocked. Support each person as provided in the plan. Do not enter a smoke-filled area or improvise a lift or rescue method.

**2. Report blocked routes or anyone who cannot get out**  
Tell dispatch or firefighters the exact last known location and the help the person may need. If you cannot exit safely, call 911 and tell them where you are. Follow responder directions.

**3. Account for people and stay out**  
Use the safe meeting point in the plan or as directed. Count and verify each person from the current roster. Keep residents supervised and do not return until emergency authorities say it is safe.

PRACTICE

SAY THE LOCATION FIRST

“I’m at [address and town], a residential care home. There is smoke. We are using the home evacuation plan. [Number if known] may need help; the last known location is [specific place]. My callback number is [number].”

If conditions change, update responders immediately. Do not guess about who is safe.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Emergency Preparedness & Evacuation: When the power goes out$t$, 'level-10-cg-179-when-the-power-goes-out',
  $md$*Emergency Preparedness & Evacuation*

Do not assume the outage is harmless because the lights are the first thing you notice. Check which supports residents rely on and follow the approved outage plan.

IMMEDIATE SAFETY CHECK

Find out what stopped working Use approved lighting and communications. Check whether resident call systems, powered medical devices, heat or cooling, water or safe medication storage are affected. Put the approved resident-specific backup in place and notify the designated lead.

CALL FOR THE RIGHT HELP

Escalate if a critical need cannot be met If a resident’s immediate safety is threatened, call 911. For other risks, use the plan to contact the qualified clinical or equipment provider and decide with leadership and responders whether the home can safely remain or must relocate. Do not improvise electrical or medical solutions.

CONTINUITY AND DOCUMENTATION

Protect supplies and keep tracking the event Keep food and medication storage secure. Record outage start, impacted supports, actions taken and the next check. Seek approved guidance if safe storage is uncertain; do not guess or rely on appearance alone.

Use approved battery-powered lighting, not candles or open flames. Only trained, designated people use backup power under approved procedures. Never operate a portable generator indoors.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Emergency Preparedness & Evacuation: Evacuate, shelter or relocate$t$, 'level-10-cg-180-evacuate-shelter-or-relocate',
  $md$*Emergency Preparedness & Evacuation*

The hazard, local orders and the home’s ability to meet resident needs determine the safe response. Do not substitute a generic route, address or transport plan.

FIRST GET OUT OF DANGER

Immediate evacuation Leave using the safe route in the plan or as directed by responders. Move to the assembly point or directed safe location and reconcile the roster. If a destination or route changes, communicate it before moving where possible without delaying immediate safety.

AS CONDITIONS CHANGE, REASSESS

Shelter in place only when safe and directed Use the approved safe area and backup resources. Recheck whether you can maintain supervision, communication, food, water, essential care and safe conditions. If that changes, escalate promptly; do not wait until resources are exhausted.

CONFIRM THE PLACE CAN MEET CARE NEEDS

Relocate to an appropriate approved site The designated lead confirms the destination and transportation, including staffing, access and resident needs. Keep residents supervised and account for each person leaving and arriving. Follow responders’ directions if the planned site or route is unavailable.

Do not announce a site publicly or send private resident details through unapproved channels.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Emergency Preparedness & Evacuation: Know where every resident is$t$, 'level-10-cg-181-know-where-every-resident-is',
  $md$*Emergency Preparedness & Evacuation*

A total count is not enough. Verify individuals against the current private roster whenever the group moves or responsibility transfers.

**1. At assembly: match each person to the roster**  
Mark confirmed location and who verified it. If a person is unaccounted for, immediately inform incident leadership and responders and share the last known location. Do not re-enter a dangerous area.

**2. At departure: record where and with whom**  
Use the approved transport and supervision plan. Note departure time, destination or vehicle as appropriate, and the accountable staff member. Keep the necessary resident supports and records with the designated team if safe.

**3. At arrival: confirm the person and handoff**  
Reconcile each arrival with the departure record. Confirm the receiving person, time and next support needed. Report mismatches immediately; do not mark arrival based only on planned transport.

**4. At transfer or reunification: verify authority**  
Use the approved release process. Confirm the receiving site or authorized person and record who accepted responsibility. Keep care instructions and location information private.

FICTIONAL DRILL PROMPT

“We planned for six people in transit, but only five arrivals are verified.” Who checks the roster, whom do you alert, and what last-known information can you share right now?

When possible, tell each resident where they are going, who will stay with them and what comes next.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Emergency Preparedness & Evacuation: Keep care going after the move$t$, 'level-10-cg-182-keep-care-going-after-the-move',
  $md$*Emergency Preparedness & Evacuation*

At the original home or a temporary site, check what each resident needs today. Disruption does not stop daily care or follow-through.

DAILY CARE IN A DIFFERENT SETTING

Food, water and essential supports Use the approved supply and meal plan. Verify diet, texture, hydration and access needs. Keep essential mobility, communication, personal care and clinical supports available. Ask the lead for help if you cannot maintain them.

MATCH SUPPORT TO THE RESIDENT’S PLAN

Medications and clinical needs Keep medication and records secure, use the approved medication process and obtain qualified direction for supply, refrigeration or powered equipment concerns. Coordinate with hospice or other care providers as applicable. Do not invent a substitute, dose or device setup.

RESIDENT AND FAMILY COMMUNICATION

Give timely, authorized updates Explain the emergency communication process to residents and their responsible parties in advance. In an event, follow assigned notification roles and tell verified authorized contacts what is confirmed, the resident’s location when appropriate, and who will give the next update and when. Do not post resident locations or share other residents’ details. Document calls and unresolved needs.

When the emergency ends, do not assume care or records can return to normal until leadership verifies authorization to return, essential services, and that each resident has been accounted for and handed off.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Emergency Preparedness & Evacuation: Practice before you need it$t$, 'level-10-cg-183-practice-before-you-need-it',
  $md$*Emergency Preparedness & Evacuation*

Practice the assigned staff actions safely using the home’s approved plan. Resident participation is voluntary; actual resident evacuation is not required.

DRILL CYCLE

HSC §1569.695

Train each staff member on the plan and their role at hire and annually. Drill at least quarterly for each shift, varying the emergency from quarter to quarter. Record the date, event type and staff names. Practice staff actions on nights too; a paper sign-off alone does not demonstrate readiness.

Home, drill date and shift / emergency type Use a fictional scenario; do not put resident names or care details on this form.

Staff participants and assignments practiced Who called, directed, assisted, counted, supervised, transported or notified?

What worked and what failed Did staff locate the correct route or alternate, verify individual locations, and protect essential supports?

One corrective action / named owner / due date If the actual home plan, training or supplies need an update, route it to the administrator.

Recheck: shift, verifier, result and date Retest the gap in a later drill or shift check and close only when verified.

Follow any additional approved-plan and local fire authority drill duties. This sheet does not replace the home’s signed plan.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Emergency Preparedness & Evacuation: Verify the plan and reporting$t$, 'level-10-cg-184-verify-the-plan-and-reporting',
  $md$*Emergency Preparedness & Evacuation*

Keep the site-specific written plan readily available. This page summarizes key checks; additional incident-specific duties may apply.

WRITTEN PLAN

LIC 610E (12/25) IS A COURTESY FORM

Plan coverage and apply it to this home HSC §1569.695 and Title 22 §87212: identify authority and assignments, fire response, exits and assembly, transport, safe relocation sites, supervision and reporting. Have at least two appropriate shelter sites, one outside the immediate area. Plan for at least 72 hours of self-reliance and alternative supplies if sheltering without a utility. That is a planning minimum, not a reason to stay when unsafe.

§87212, §87303(h), HSC §1569.695

Check equipment, records and annual review Post emergency exiting plans and phone numbers. Maintain accessible battery-powered emergency lighting; no open-flame lights. Verify staff access to evacuation keys every shift, evacuation chairs at stairwells if present, and ready private access to roster with DOB, appraisals, centrally stored medication lists and responsible-party/physician contacts. Review annually, update as needed, and have the licensee or administrator sign/date.

PROMPT FAMILY/REPRESENTATIVE ROUTE AND OFFICIAL NOTICES

Run all applicable notification clocks Emergency relocation: CDSS PIN 17-05 says notify the CCLD Regional Office within 24 hours when even one resident is temporarily relocated due to an emergency; notify the authorized representative, if any. Do not apply that rule to every routine transfer or outage. Fire/explosion on site: §87211(a)(3): local fire authority immediately, or State Fire Marshal within 24 hours if no organized local fire services; licensing by next working day. Threat to resident welfare, safety or health: When §87211(a)(1)(D) applies, written report within seven days of the occurrence to licensing and the person responsible for the resident. Meet all applicable clocks; do not wait for the later one.

Sending a plan copy to the Medical Health Operational Area Coordinator is encouraged, not required.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Emergency Preparedness & Evacuation: Train on the actual home$t$, 'level-10-cg-185-train-on-the-actual-home',
  $md$*Emergency Preparedness & Evacuation*

Use this page in staff orientation with the current approved plan, not as a map or a replacement plan. Do not fill this page with resident details or access codes.

QUICK TEACH-BACK

USE THE HOUSE’S OWN MATERIAL

Ask staff to point, show and explain Point: Show the location of the approved plan, current roster, emergency lighting and approved routes. Show: Identify the assembly location, alternative exit and how to get resident-specific help. Explain: Who calls, who accounts for residents, how to work if the call system is down and who owns a verified handoff?

Check owner / date:

OFFICIAL REFERENCES

One gap we will recheck:

CLICK TO OPEN

- CDSS LIC 610E (12/25): current plan form
- California HSC §1569.695: emergency plan and drills
- Title 22 §87212: emergency disaster plan
- Title 22 §87303: emergency lighting and maintenance
- CDSS PIN 17-05: emergency relocation notifications
- CDSS current Title 22 RCFE regulations index (§87211 reporting)
- U.S. Fire Administration: fire escape planning
- CDC: safety during a power outage

Sources checked November 2026. Verify local directions and applicable facility requirements.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Hospital Transfers & Coming Home: Hospital Transfers & Coming Home$t$, 'level-10-cg-186-hospital-transfers-coming-home',
  $md$*Hospital Transfers & Coming Home*

01 / QUICK GUIDE

A safe transfer tells the receiving team what changed. A safe return tells the home what must change before care resumes.

1 / Call for emergency help when needed For an imminent threat, call 911 immediately under the home’s emergency procedure. Give the address and what you observe, follow dispatcher directions and alert the designated lead in parallel or as soon as possible. Do not delay the call to collect papers or get approval.

2 / Send a clear, factual handoff Use the home’s approved transfer one-sheet if available. Share verified details with authorized people only: what happened and when, the resident’s usual baseline, current medication information, allergies and key care needs. State what is unknown.

3 / Route return information to the administrator Obtain the discharge instructions through approved channels. Flag urgent issues, medication discrepancies, changed mobility or support needs, and items due soon. The administrator coordinates the return review and designated follow-up.

4 / Verify the plan with the next shift Record what was confirmed, what changed and what is still open. Name the owner and next check time. Incoming staff repeat the next action. A message sent is not a resolution.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Hospital Transfers & Coming Home: Help the receiving team$t$, 'level-10-cg-187-help-the-receiving-team',
  $md$*Hospital Transfers & Coming Home*

02 / TRANSFER

Use one truthful timeline. If there is an immediate threat, emergency response comes first; do not hold up EMS for paperwork.

What did you observe? State onset or last known baseline when available, the specific change observed, what you did and when, and whether it improved. Say which details came from your own observation versus another source.

What does the receiving team need? Suggested packet elements, per the home’s procedure: use approved records for allergies, current medication list and most recent documented assistance when relevant, baseline mobility and communication, and immediate care or safety needs. The designated substitute must be trained and able to provide the resident’s medical records to emergency responders. Have appropriate current documents ready using the approved process, without delaying emergency care.

Who else should know? Notify the administrator or designated lead. The lead coordinates required notices and authorized contacts as applicable. Use resident preferences, consent or authority, and approved secure channels; do not send private information to an unverified requester.

Simple handoff script “At [time] I observed [change]. Usual baseline is [fact]. We [action] at [time]. Our record shows [relevant fact]. We do not yet know [gap].”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Hospital Transfers & Coming Home: Keep responsibility clear$t$, 'level-10-cg-188-keep-responsibility-clear',
  $md$*Hospital Transfers & Coming Home*

03 / ROLES

Each shift needs to know who owns the open work. Role titles here do not expand clinical authority or replace local procedures.

Caregiver on scene Observe, act within training, call emergency help when needed, communicate verified facts, document objectively and tell the designated lead what is pending.

Administrator or designated lead Coordinates hospital/discharge communication, verifies authorization, assigns document collection and return review, confirms applicable notices and reporting, and coordinates follow-through with treating professionals.

Clinician, pharmacy and other professionals Treating professionals clarify clinical directions. The pharmacy clarifies dispensing and labels; the care team reconciles records through the approved process. Caregivers do not decide whether to change a dose, invent a transfer method or interpret an ambiguous order.

Incoming staff Repeat back the active issue, owner, action and check time. Use the confirmed updated instructions. Escalate unresolved issues promptly rather than assuming the previous shift completed them.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Hospital Transfers & Coming Home: Before care resumes$t$, 'level-10-cg-189-before-care-resumes',
  $md$*Hospital Transfers & Coming Home*

04 / RETURN

Ask what is different since the transfer. Review at return and before acting on changed instructions; escalate anything urgent immediately.

Get the current instructions Use the approved channel for discharge directions and follow-up instructions. Flag missing pages, unclear orders or supplies not yet available. Note what needs action before the next scheduled assistance or clinical follow-up.

Reconcile medications Have the authorized lead coordinate the current medication orders, discharge list, pharmacy labels, available supply and live MAR. Flag starts, stops, dose/time changes and duplicates. Do not use a conflicting old MAR entry or independently change medication assistance.

Review changed needs and approved scope Identify changes in mobility, transfers or daily support. Administrator coordinates reassessment and updates as needed, including whether the home can safely meet current needs within its approved scope and restrictions. Seek clarification/support rather than improvising care.

Confirm the new plan Identify who updates instructions and communicates changes to authorized parties. Record follow-up, who owns it, and when it will be checked. Confirm the incoming shift can identify the current plan.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Hospital Transfers & Coming Home: Two returns, two decisions$t$, 'level-10-cg-190-two-returns-two-decisions',
  $md$*Hospital Transfers & Coming Home*

05 / FICTIONAL CASES

Discuss these practice examples using fictional records. The safe move is to surface the mismatch, not choose an answer on your own.

Case A / The records disagree The discharge list says “stop Sample A,” but tonight’s live MAR still lists it. Notify the lead promptly, say that assistance is due and describe the mismatch. Do not use the old line or chart assistance that did not occur. Ask how the authorized lead will confirm current directions and update the MAR.

Case B / Mobility instructions are unclear A resident previously transferred with one person. The return paperwork says “assist with transfers” but gives no usable detail. Keep the resident safe, notify the lead promptly and seek clarified instructions from the treating team through approved channels. Do not test a transfer or invent a technique.

What real closure looks like The owner confirms the updated instructions, checks that the approved record reflects them, communicates the change before the next action, and documents what was verified and when.

- Write a handoff for one of these cases
- What changed / what is due
- Owner / next action / check-back time

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Hospital Transfers & Coming Home: Review, report & reassess$t$, 'level-10-cg-191-review-report-reassess',
  $md$*Hospital Transfers & Coming Home*

06 / ADMIN REVIEW

This page is an administrator checklist, not an instruction to make a clinical decision or improvise a discharge.

Observed change and reassessment Document material changes and coordinate appropriate evaluation. Section 87463 requires written reappraisal at least every 12 months, or sooner after significant change. Promptly notify the appropriate clinician or specialized provider and resident or representative as applicable; record contacts, recommendations and actions. Involve the resident in care planning. Checking every return is SSC training practice, not a universal 24- or 48-hour legal deadline.

Determine if a report is triggered Review each underlying event against the applicable incident-reporting rules and other reporting duties. A hospital trip itself is not a blanket reporting trigger; events may independently need immediate action, notice or formal reporting. Internal notice does not replace individual mandated reporting.

No automatic discharge or refusal of return Hospitalization alone is not an automatic discharge or basis to refuse return. If needs may exceed the home’s approved scope, coordinate promptly with the administrator, treating professionals and authorized parties. Apply applicable retention, health-condition, exception and lawful eviction rules; get compliance guidance when unsure.

Record decisions and verify follow-up Document exactly what was confirmed, authorized contact/notification, the owner, check time, and what outcome closed the item. Hand unresolved actions to the next shift verbally and in the approved record.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Hospital Transfers & Coming Home: Practice the handoff$t$, 'level-10-cg-192-practice-the-handoff',
  $md$*Hospital Transfers & Coming Home*

07 / COACH SHEET

Have caregivers role-play the emergency call, hospital handoff and return check-in with fictional information only.

Observable coaching checks Caregiver gives the address and facts for an urgent call, names what changed from baseline, protects information, routes a medication or mobility mismatch, identifies who owns next steps and confirms closure.

Mission & vision Serving God by Serving Others. Matthew 25:35-40. Revolutionize the industry with self-sustaining Level 10 care homes, Level 10 caregivers, and Level 10 service.

California references CDSS RCFE regulations and policies Title 22: §87463 reappraisal, §87466 observation, §87465(g) emergencies, §87211 reporting, §87224 eviction, §87467 care planning, and §87455 retention / §§87615-87616 health conditions. See also §87506 resident records and HSC §1569.618 emergency readiness.

- Coach notes
- Caregiver / coach / date
- Skill to revisit / follow-up date

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Appointments, Outings & Transportation: Appointments, Outings & Safe Transportation$t$, 'level-10-cg-193-appointments-outings-safe-transportation',
  $md$*Appointments, Outings & Transportation*

01 / QUICK GUIDE

Appointments, Outings & Safe Transportation A good outing begins with a confirmed ride and ends with the right information back at the home.

Day before: Confirm the actual plan Verify time and address, who is driving, pickup window, return arrangement, and who is escorting if needed. Ask what the resident wants. Prepare the SSC Doctor’s Report Sheet for a medical visit.

Morning of: Confirm again Verify the actual ride, pickup window, contact method, resident’s preference, escort and home coverage. Make sure the equipment and paperwork are ready. Tell the resident what to expect.

At departure: Keep the handoff private Share only the information the authorized person needs. Check that the resident has prescribed or approved equipment and the escort knows whom to contact. Follow the home’s transport procedures.

On return: Get written answers and close the loop Collect the completed Doctor’s Report Sheet and visit papers as applicable. Route new or unclear instructions to the authorized lead; verify what changed, who owns it and when the next shift will check.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Appointments, Outings & Transportation: Confirm the actual ride$t$, 'level-10-cg-194-confirm-the-actual-ride',
  $md$*Appointments, Outings & Transportation*

02 / PLANNING

“The ride is booked” is not enough. Identify the provider, verify the pickup and return, and plan for delays.

Day before: Write down the usable details Confirm the appointment time and location and whether the ride is by an authorized caregiver, administrator, Modivcare, another provider or an authorized family member. Verify the pickup window, provider contact and who will receive the resident. For plan-arranged rides, confirm eligibility, any authorization and accessibility; do not assume coverage for outings.

Morning of: Recheck what can change Confirm the driver/service and timing. If needed, confirm the actual vehicle can accommodate the approved mobility equipment and that the agreed escort is available. Make sure staff coverage remains safe at the home.

Honor the resident’s preferences Explain the destination, timing and plan. Ask about clothing, grooming and help preferred. Offer dignified grooming support as requested, with privacy and consent; do not require a particular appearance or force someone to go.

If a ride is late or fails Keep the resident safely supported and informed. Contact the confirmed ride provider and designated lead, and let the appointment office know through the approved channel if needed. Verify a safe, authorized replacement or reschedule; do not improvise a vehicle or escort.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Appointments, Outings & Transportation: Use the Doctor’s Report Sheet$t$, 'level-10-cg-195-use-the-doctor-s-report-sheet',
  $md$*Appointments, Outings & Transportation*

03 / VISIT PREP

For a medical visit, use the existing SSC Doctor’s Report Sheet and approved supporting records. If you do not have the current approved blank, ask your administrator. Do not invent a form or put private information in personal messages.

Prepare with the resident and lead Ask the resident what they want the clinician to know. Write concise questions and verified changes from baseline. Include timing and details relevant to the visit; use the care plan and approved medication information as applicable.

Assign one person to carry or send it securely Use the approved method to get the sheet to the treating office through authorized staff or the authorized escort. Do not give clinical paperwork to a driver merely because they are driving. Keep papers secure and ask the office how it will return them.

Ask for written answers Request written answers to each question, follow-up actions, restrictions, and signed orders when appropriate. If the provider gives new verbal directions, route them to the authorized lead for verification through the approved procedure.

Separate logistics from clinical directions An escort can report what they observed and hand over visit papers. A driver’s verbal relay is not authority to change medication, equipment or care.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Appointments, Outings & Transportation: Departure, outing & return$t$, 'level-10-cg-196-departure-outing-return',
  $md$*Appointments, Outings & Transportation*

04 / TRANSPORT

Use the approved vehicle, staffing plan and resident-specific supports. A driver or escort’s presence does not by itself make an arrangement safe.

Verify the support plan Confirm who can provide the needed mobility and boarding assistance, approved equipment, whether an escort is required, how staff can reach the escort, and who will meet the resident on return. Do not improvise transfers or securement.

Leave respectfully Ask permission before providing personal assistance. Confirm the resident is comfortable and has their needed approved supplies. Carry documents privately. Use a verified route and contact chain under the home’s procedures.

If the resident changes their mind Stop, acknowledge the choice and ask whether timing, discomfort or another concern matters. Do not pressure. Notify the designated lead, arrange approved follow-up or rescheduling if needed, and record the resident’s actual choice and outcome.

If there is an emergency Follow the home’s emergency procedure, call 911 for imminent danger and follow dispatcher instructions. Do not wait for a driver, family member or supervisor to call.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Appointments, Outings & Transportation: Bring the instructions home$t$, 'level-10-cg-197-bring-the-instructions-home',
  $md$*Appointments, Outings & Transportation*

05 / FOLLOW-THROUGH

The appointment is not closed when the vehicle returns. Verify what the provider said and make sure the next shift knows what to do.

Collect what came back Collect the completed Doctor’s Report Sheet, after-visit/discharge instructions, written answers and signed orders as applicable. If something is missing, note what, assign someone to request it through approved channels and make a check-back plan.

Reconcile before changing care The designated lead coordinates verified provider instructions with the approved care plan, medication orders, pharmacy information and live MAR as applicable. Do not change medication or other care on the strength of a verbal driver message or unclear note.

Share only what is needed Use approved records and communication methods. Keep resident information private and verify who is authorized to receive it. Record what changed, what is still unclear and who owns follow-up.

Have the next shift confirm back “The lead is checking [specific issue] by [time]. The current approved instruction is [verified fact]. Please repeat the action and owner.” Close only after the update and outcome are confirmed.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Appointments, Outings & Transportation: What would you do?$t$, 'level-10-cg-198-what-would-you-do',
  $md$*Appointments, Outings & Transportation*

06 / PRACTICE

Use fictional information. For each scenario, say the first step, who is authorized to act and how you will verify the outcome.

01 / Ride is late The pickup window has passed. Support and update the resident. Confirm the ride’s status and tell the designated lead; use authorized channels to adjust the visit or confirm a safe alternative.

02 / Resident changes their mind Ask what matters now without pressure. Respect the resident’s choice. Notify the lead and document what the resident said, actual action and assigned follow-up if needed.

03 / Visit paperwork is missing Name the missing document, assign the request and set a check-back time. If next care may depend on it, notify the designated lead promptly rather than waiting for the next shift.

04 / New directions only through the driver The driver says the clinician wants something changed. Record that it was reported, not verified. Route it to the designated lead to obtain and reconcile authorized provider directions before any change.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Appointments, Outings & Transportation: Coach a complete round trip$t$, 'level-10-cg-199-coach-a-complete-round-trip',
  $md$*Appointments, Outings & Transportation*

07 / COACH SHEET

Practice with fictional records. The resident should experience a predictable ride, respectful assistance and reliable follow-through.

Observable coaching checks Caregiver confirms actual provider and time the day before and morning of, checks preferences and escort/return coverage, prepares the Doctor’s Report Sheet, protects privacy, requests written answers, and verifies who owns any open instruction.

Mission & vision Serving God by Serving Others. Matthew 25:35-40. Revolutionize the industry with self-sustaining Level 10 care homes, Level 10 caregivers, and Level 10 service.

Use with the home’s approved tools Existing SSC Doctor’s Report Sheet, transportation procedure, resident-specific care instructions and approved communication and record systems. Companion guides: Hospital Transfers & Coming Home and Medication Assistance & Documentation. Title 22 §87465(a)(2), medical and dental assistance | DHCS Medi-Cal transportation

- Coach notes
- Caregiver / coach / date
- Skill to revisit / follow-up date

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Shift Handoffs & Follow-Through: Shift Handoffs & Follow-Through$t$, 'level-10-cg-200-shift-handoffs-follow-through',
  $md$*Shift Handoffs & Follow-Through*

Reliable care means the next shift knows what changed, what still needs attention and who will act. Keep the same standard on nights and weekends.

Urgent? Escalate now. Follow the home’s existing urgent or emergency procedures promptly. Do not wait for the next shift or rely on a written note alone.

**1. Outgoing caregiver: say what changed**  
State what changed since the last shift, what you already did and what is still open. Share only what the incoming staff need to know in the home’s approved records or channels.

**2. For each open item: name an owner and due time**  
Say the next action, the person who owns it and when it is due. If no one is available or ownership is unclear, ask the overseer or designated lead to resolve it. Do not leave it with “someone.”

**3. Incoming caregiver: confirm it back**  
Repeat the next action, owner and due time to confirm understanding. Explicitly accept items assigned to you. Flag any item you cannot take on so it can be reassigned.

**4. Overseer: follow overdue items and verify closure**  
Check on anything past due. Coordinate the next step using the existing process. Close an item only after the outcome has been checked and recorded, not just when a message was sent.

OUR MISSION

MATTHEW 25:35-40

Serving God by Serving Others Our vision: Revolutionize the industry with self-sustaining Level 10 care homes, Level 10 caregivers, and Level 10 service. A resident should feel the same respect and follow-through no matter who is on shift.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Shift Handoffs & Follow-Through: Shift handoff template$t$, 'level-10-cg-201-shift-handoff-template',
  $md$*Shift Handoffs & Follow-Through*

Use the home’s approved system. Copy these fields into it or use this page only where paper is approved. Record sensitive details only in the appropriate private record.

Home / date / shift

Outgoing caregiver

Incoming caregiver

Use one block per open item. If none, record “No open items” and note any completed changes.

OPEN ITEM

1. What changed / what has already been done?

What is open / next action?

Named owner

OPEN ITEM

Due date and time

2. What changed / what has already been done?

What is open / next action?

Named owner

Due date and time

Incoming confirmation Repeat the action, owner and due time. Confirm your items or note what needs reassignment.

Overseer: record the verified outcome, who checked it and when in the approved record.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Shift Handoffs & Follow-Through: What good handoffs sound like$t$, 'level-10-cg-202-what-good-handoffs-sound-like',
  $md$*Shift Handoffs & Follow-Through*

Use these fictional examples to practice clear ownership. The names and times are examples, not staff assignments, deadlines or new rules.

KEEP THE CHOICE PRIVATE

Resident preference Outgoing: “The quiet-seat preference is in the private care record. Maya, the dinner caregiver, will offer it at seating.” Incoming: “I’m Maya. I’ll read the private note and offer the choice at seating.”

NAME WHO OWNS THE NEXT STEP

Grocery order Outgoing: “The cart is built, not ordered. Jordan, the overseer, will review it by 10 a.m. Saturday.” Incoming: “Jordan owns review by 10 a.m. Saturday. I’ll check status, not place a second order.”

VERIFY THE RESULT, NOT THE MESSAGE

Repair follow-up Outgoing: “The loose closet handle is logged. Sam, the maintenance lead, will check by 3 p.m. today. The overseer verifies before closing.” Incoming: “Sam by 3 p.m. I’ll check the log then and flag it if still open.”

Two-minute coaching prompt Practice one case at shift change: Can the incoming caregiver repeat the action, named owner and due time? Ask what would change if the issue became urgent.

Keep private care details out of public boards, group messages and unapproved records.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Staffing & Call-Out Coverage: How We Keep the Shift Covered$t$, 'level-10-cg-203-how-we-keep-the-shift-covered',
  $md$*Staffing & Call-Out Coverage*

One home team supports its own shifts first. The goal is continuous, safe care with someone qualified who knows the residents and the home.

**1. Caregiver: tell the administrator or admin overseer**  
If you cannot work, will be late or learn relief is not coming, notify one of them promptly using the approved route. Give the home, shift and coverage gap. You report the change; you do not own finding a replacement.

**2. Administrator or admin overseer: own the coverage**  
Start with qualified caregivers associated with and familiar with that home. Verify the assignment fits the home’s coverage needs. The admin overseer may enlist the person who helps with scheduling and hiring; one leader still owns follow-through.

**3. No home-team relief? The administrator covers**  
The administrator must be qualified for the duties. If they cannot cover safely or are unavailable, use the approved emergency escalation promptly. Do not assume cross-home coverage is permitted.

**4. Confirm arrival and handoff before closing**  
A yes or an ETA is not coverage. The named owner checks that the caregiver has actually arrived, and that the handoff is complete. If the backup cancels or does not arrive, reopen and escalate through the approved process.

On duty and relief is late? Report the gap promptly and follow the home’s supervision and escalation procedures. If you cannot continue, say so immediately so the leader can act. Never assume an unconfirmed handoff has happened.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Our vision: “To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Staffing & Call-Out Coverage: Three coverage gaps$t$, 'level-10-cg-204-three-coverage-gaps',
  $md$*Staffing & Call-Out Coverage*

Use these as examples of what to say, not as new notice deadlines or staffing rules. Follow the home’s approved process.

CALL-OUT

A caregiver calls out before the shift Caregiver: “I can’t cover the evening shift at [home]. The shift starts at [time]. Please confirm you received this.” Leader: “I’m the coverage owner. I’ll check qualified home-team staff first. If none can cover, the administrator covers if qualified and available; otherwise we use approved emergency escalation.” Record the opened gap and next check.

LATE RELIEF

Relief has not arrived On-duty caregiver: “Relief hasn’t arrived. I’m at [home], and there is no confirmed handoff. I can cover until [factually state your availability].” Leader: Verify the gap and coordinate supervision. If no qualified home-team caregiver can relieve the shift, the administrator covers if qualified and available; otherwise use approved emergency escalation. Confirm arrival and handoff.

BACKUP CANCELLATION

The backup cancels after accepting New status: Reopen the gap, notify the accountable leader and update on-duty staff; the prior acceptance no longer counts. Leader: Recheck qualified home-team options. If none can cover, the administrator covers if qualified and available. If unable, use approved emergency escalation. Confirm the named owner, arrival and handoff.

Protect privacy. Scheduling updates need only the information required to cover the shift, not the caregiver’s personal reason for being unavailable.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Staffing & Call-Out Coverage: Track it to the handoff$t$, 'level-10-cg-205-track-it-to-the-handoff',
  $md$*Staffing & Call-Out Coverage*

Use the approved scheduling or handoff system. Copy these fields into it, or print where your home approves paper use and storage.

Home, shift and when the gap was reported Note whether the gap is a call-out, delay, cancelled backup or another coverage change.

- Administrator or admin overseer who owns coverage
- Record their name and when they acknowledged the gap.

Qualified home-team options / administrator backup / escalation Record options checked, whether the administrator will cover, or the approved escalation taken.

Replacement acceptance and expected arrival Record who accepted, the expected arrival and who will check again, and when.

Actual arrival Record who verified that the qualified replacement was on site and when.

Handoff complete / closed by Record who confirmed the handoff, the time, and any open care items in the approved private record.

Status: Open → Accepted / awaiting arrival → Arrived / handoff pending → Closed only when both are verified. If the plan falls through, return to Open.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Staffing & Call-Out Coverage: Train for the real gap$t$, 'level-10-cg-206-train-for-the-real-gap',
  $md$*Staffing & Call-Out Coverage*

Use a brief practice drill, then check the process on a real shift. A dependable home does not rely on one person’s memory.

**1. Demonstrate the roles**  
Caregiver reports. Administrator or admin overseer takes ownership. The admin overseer may enlist scheduling or hiring support without handing off accountability by assumption.

**2. Practice a backup cancellation**  
Ask who owns the gap, when the administrator covers, and what approved emergency escalation to use if the administrator cannot cover. Ask what the on-duty caregiver needs to know now.

**3. Coach the moment people stop checking**  
Ask “Did we have an accepted plan, or did a qualified person actually arrive and receive the handoff?” Confirm that the owner follows unresolved and overdue checks.

**4. Verify the next shift can repeat it**  
Check one completed coverage record for named ownership, actual arrival and handoff confirmation. Keep the home-team contact and qualification information current in the approved system.

PRINTABLE COACHING CHECK-IN

- Scenario / shift practiced:
- One change to make:
- Who will recheck, and when:

A self-sustainable Level 10 home protects continuity through a team and a verified process, not informal promises.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Cleanliness & Home Upkeep: What a Ready Home Looks Like$t$, 'level-10-cg-207-what-a-ready-home-looks-like',
  $md$*Cleanliness & Home Upkeep*

A Level 10 home feels warm and cared for, not staged. It is clean, comfortable, welcoming and still unmistakably the residents’ home.

- Entry
- Walkway and doorway are clear. The mat is flat, the handle and
- visible surfaces are clean, and the entrance feels welcoming.

- Living room
- Walking paths and seats are clear and usable. Surfaces and
- floors look cared for. Leave books, photos and meaningful items
- where residents want them.

- Bathrooms
- Sink, toilet and commonly touched surfaces are clean. Floors are
- dry, supplies are stocked, and residents can reach what they
- need safely.

- Bedrooms
- Knock and ask permission before routine entry. Respect how
- each resident wants their space arranged. Check clear access
- and offer help with linens or tidying.

OUR MISSION

MATTHEW 25:35-40

Serving God by Serving Others Our vision: Revolutionize the industry with self-sustaining Level 10 care homes, Level 10 caregivers, and Level 10 service.

Illustrative rooms, not photos of actual SSC homes.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Cleanliness & Home Upkeep: Reset the home each shift$t$, 'level-10-cg-208-reset-the-home-each-shift',
  $md$*Cleanliness & Home Upkeep*

Take care of the small things as they come up. A short walkthrough at the start and end of a shift makes it easier for the next caregiver to keep the standard.

**1. Start: walk, look and prioritize**  
Review the previous handoff. Check the entrance, common rooms and bathrooms. Address hazards first. Plan any bedroom reset around resident preferences, privacy and care needs.

**2. During: reset after use**  
Clear paths, tidy shared spaces and restock as needed. Clean promptly using approved house supplies and procedures. Give residents a choice about when and how you help with their personal space.

**3. End: recheck and hand off**  
Do one last pass. Tell the next caregiver what is ready and what still needs action. For anything open, state the place, issue, what you did, who owns it and when to check again.

EXAMPLE HANDOFF

“Hall bathroom sink is still leaking. I notified the overseer at 2:10 p.m. and told the next shift which approved alternative bathroom to use. The overseer is tracking the repair. Next shift: check the update before reopening the sink.”

Invite by interest. Staff own the work. “You enjoy setting up the sitting room. Would you like to choose where we put the fresh flowers?” Offer a safe, specific choice, accept a no, and finish the work yourself.

Do not discard, move or reorganize a resident’s belongings without permission. Keep private details out of shared handoffs.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Cleanliness & Home Upkeep: Own repairs until verified$t$, 'level-10-cg-209-own-repairs-until-verified',
  $md$*Cleanliness & Home Upkeep*

Caregivers identify and report issues. The overseer assigns next steps and keeps the repair open until someone verifies the result.

1. MAKE IT SAFE

Immediate hazard: act now If there is an active risk, keep residents safely away if you can, follow the home’s emergency process, and notify the overseer or designated on-call lead promptly. Do not improvise a repair.

2. NAME AN OWNER

Routine repair: log and assign Record where it is, what you observed, when you found it and any temporary measure. The overseer names the person responsible, selects a follow-up time and arranges authorized maintenance.

3. KEEP IT VISIBLE

Still open: escalate or follow up If the issue worsens, the deadline is missed or a safe workaround is no longer available, contact the designated lead. Keep the next shift informed until it is resolved.

4. VERIFY THE RESULT

Reported fixed: recheck and close An assigned person checks that the area is ready for use and reports back. The overseer records who verified it and when. If the problem remains, reopen and escalate.

Do not close an issue just because a message was sent or a repair was scheduled. Note the actual result.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Cleanliness & Home Upkeep: Teach the standard in the home$t$, 'level-10-cg-210-teach-the-standard-in-the-home',
  $md$*Cleanliness & Home Upkeep*

Use a real shift and a few observable details. Coach privately and make the improvement easy to repeat.

**1. Demonstrate**  
Walk one room with the caregiver. Show what “ready” looks like and how to offer help in a resident’s own space.

**2. Observe**  
Watch a normal reset and its handoff. Look for a clear walking path, usable surfaces, and respect for resident privacy and choice.

**3. Coach**  
Name one thing done well and one next step. “You checked the path. Next time, ask where they want the chair before moving it.”

**4. Verify**  
Recheck on the next appropriate shift. Confirm the improvement is repeatable and any open repair has an owner and a follow-up time.

PRINTABLE OVERSEER CHECK-IN

- Home / shift / date:
- What the caregiver did well:
- One change to practice:
- Who will recheck, and when:

Coach for the same everyday standard across shifts, not a special cleanup for a visit.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Staff Training & Quality Checks: Can the Next Shift Do It, Too?$t$, 'level-10-cg-211-can-the-next-shift-do-it-too',
  $md$*Staff Training & Quality Checks*

Level 10 is what residents experience every week, including weekends and the shift where a routine is least consistent. Check the practice, not the person’s reputation.

**1. Demonstrate one ordinary moment**  
Explain what the resident should experience. Show the caregiver the exact words and actions, then ask them to show you how they would do it.

**2. Observe normal work, not a staged performance**  
Watch one routine at the usual time and with appropriate resident permission and privacy. Compare what actually happened with the guide, resident preferences and approved plan.

**3. Coach one concrete improvement**  
Name one thing done well and one thing to change. Practice the exact phrase or action, then ask for teach-back: “Show me what you’ll do when this comes up again.”

**4. Recheck on another shift and close the loop**  
Agree on who will observe, what they will look for and when. Check a different time or caregiver, including a weekend when relevant. Close only after staff have repeated the standard in normal work.

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Jesus identifies with those who receive care. We honor that by noticing how a resident is welcomed, helped and heard even when a leader is not watching. Our vision: “To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.”

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Staff Training & Quality Checks: Teach what the resident feels$t$, 'level-10-cg-212-teach-what-the-resident-feels',
  $md$*Staff Training & Quality Checks*

Practice with staff first. During ordinary care, watch whether the resident has time, choice and a specific invitation, not whether the interaction looks perfect.

DINNER SERVICE

Dinner: invitation before the plate Show: Greet the resident by name and offer a real seating or participation choice that fits their plan. The caregiver readies and serves the meal; participation is optional. Watch: Did staff wait for the resident’s answer and follow through? Coach: “You welcomed them warmly. Next time, ask where they’d like to sit before setting down the plate.” Recheck: Observe a normal dinner on a different shift or weekend.

RESIDENT LIFE

Engagement: a role, not a generic invitation Show: Ask a resident who likes music, “Would you like to pick our first song?” Offer pointing, listening or passing. Watch: Did the caregiver offer a role matched to the person and respect their response? Coach: “You made it easy to join. Next time, pause long enough for them to choose.” Recheck: Ask another caregiver to run the same activity from the binder. A respectful decline can still show good practice.

Teach-back: have staff say it out loud “Show me what you will say if the resident wants to watch but not join.” Listen for a warm response that leaves the choice with the resident.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Staff Training & Quality Checks: Keep care steady across shifts$t$, 'level-10-cg-213-keep-care-steady-across-shifts',
  $md$*Staff Training & Quality Checks*

Run these as staff-only practice conversations. Do not use a practice card to change a resident’s plan or the home’s approved procedures.

NO IMPROVISED MEDICAL INSTRUCTIONS

Medication refusal: respect it and report it Show: “I hear you. I won’t pressure you. I need to follow our procedure and let the appropriate person know.” Report or escalate promptly as directed, and record the refusal, what was done, whom you contacted and any qualified instructions. Do not change, repeat, conceal or improvise a dose. Watch: Did staff avoid pressure and use the approved medication, documentation and escalation process? Teach-back: “Show me how you would record this and tell the next shift what remains open.” For an emergency, follow the home’s emergency procedure immediately.

EXAMPLE ONLY

NO NEW ASSIGNMENT

Weekend handoff: name who follows up Show: “The repair is still open. Jordan, the repair owner, will check by 3 p.m. Saturday. The next caregiver confirms the action, owner and due time.” Use the same structure for a care follow-up in the approved private record. Watch: Did the incoming person confirm understanding and accept their part? Was the outcome checked before closure? Recheck: Review a weekend record or observe the next appropriate handoff.

Keep the handoff open until the agreed outcome has been verified, not just a message sent.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Staff Training & Quality Checks: Check the routine fairly$t$, 'level-10-cg-214-check-the-routine-fairly',
  $md$*Staff Training & Quality Checks*

A training check should tell you what residents actually experienced and whether another caregiver can repeat it. It is not a photo opportunity.

RESIDENT VOICE

Ask the resident only if they want to share Ask a low-pressure question such as “Did you have the choice you wanted?” Accept a pass. Do not interrupt personal care, take pictures or collect private stories for a coaching sheet. Do not treat one response as a verdict on the home.

OBJECTIVE EVIDENCE

Describe the behavior you saw Write “Caregiver explained the choice and waited for a response,” not “Great attitude.” Note the work context, what was observed and what remains unverified. Use the approved private record if a resident-specific detail belongs there.

COACH THE PROCESS

Follow the gap rather than blaming a shift If the practice slips, check for unclear instructions, supplies, competing duties or training gaps. Fix what you can through the approved process, practice one change and recheck on a different shift. Use existing escalation for a safety concern.

Ready to close? Verify that the practice was repeated in normal work. If it was not observed or a concern is still open, record the next action, named owner and time to check again.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Staff Training & Quality Checks: Observe, coach and recheck$t$, 'level-10-cg-215-observe-coach-and-recheck',
  $md$*Staff Training & Quality Checks*

Copy into an approved staff-training record, or print for approved use. Keep names, stories and care details about residents out of this coaching sheet.

Home / date / shift / person observing Include the routine or scenario observed. Note whether this was practice or normal work.

What the caregiver demonstrated Write the specific words or action you saw or heard, including one thing that worked.

- One improvement to practice
- Name the behavior to change and the circumstance in which to do it.

- Teach-back
- Write the phrase or action the caregiver repeated or demonstrated.

Recheck plan Name the person who will check, the shift or date, and what will show the practice has stuck.

What was verified / closure Record what happened and who checked it. If still open, name the next step, owner and time.

Practice is not verification. Recheck what happens when the home is running normally.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Home Readiness & Licensing Visits: When Licensing Arrives$t$, 'level-10-cg-216-when-licensing-arrives',
  $md$*Home Readiness & Licensing Visits*

Welcome the Licensing Program Analyst (LPA) calmly. An ordinary shift should show the same care, safety and honesty as any other day.

**1. Welcome and promptly confirm identity and purpose**  
Ask to see official identification and hear the purpose of the visit. If anything is unclear, use the home’s approved verification route promptly. Do not use verification to stall lawful access.

**2. Notify the administrator immediately**  
Use the approved contact route; tell them who arrived and what the analyst requested. Do not make the analyst wait for the administrator to arrive or give permission for lawful access.

**3. Cooperate and keep residents supported**  
Follow lawful requests for access. Arrange coverage so care continues. Give requested records through the authorized process; get prompt help locating them, without blocking the request.

**4. Answer truthfully. Do not guess or coach others.**  
Say what you know firsthand. If you do not know, say so and offer to help find the right record or person. Respect residents’ and staff members’ private interviews.

AT THE DOOR

SAY IT SIMPLY

“Welcome. May I see your identification and ask the purpose of your visit? I’ll notify our administrator now and help with what you need.”

OUR MISSION

MATTHEW 25:35-40

Serving God by serving others Jesus identifies with the people we serve. Welcome visitors without making residents lose their privacy, dignity or the care they depend on.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Home Readiness & Licensing Visits: The tool is not the standard$t$, 'level-10-cg-217-the-tool-is-not-the-standard',
  $md$*Home Readiness & Licensing Visits*

The Daily Detailed Walkthrough helps staff see, correct and follow up. Completion is not the goal; a safe, welcoming home and reliable care are.

**1. Use the current walkthrough for your home**  
Check the physical plant and forms, observe resident care, and arrange checks of resident files, employee files and medication records. Use the Missing/Needs to Be Fixed, Pending Items and Training Opportunities sections. Keep resident care and coverage in place.

**2. Look at the actual condition, not just a checkbox**  
Record the time, location and what you saw. “Hall bath floor is wet at the sink” is useful; “bathroom not ready” is not. If a check could not be done, record that and who will verify later.

**3. Make an immediate hazard safe**  
Correct what is safe and within your role, or protect people from the hazard and follow the approved escalation process. Do not wait to finish the walkthrough. Notify the designated lead and document what you did.

**4. Keep the underlying issue open until verified**  
Cleaning a wet floor may make the spot safe now, but it does not fix a leak. Assign an owner and due date/time, carry it into handoff, and recheck the actual result.

OUR VISION

HOW THE WALKTHROUGH SERVES IT

“To revolutionize the industry, and strive to be the best by creating a self-sustainable Level 10 Care Home, along with a Level 10 Caregiver, and providing a Level 10 service to our seniors.” Learn what residents experience on normal shifts. Use what you find to improve the home, support the caregiver and make follow-through dependable.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Home Readiness & Licensing Visits: Look at the home residents use$t$, 'level-10-cg-218-look-at-the-home-residents-use',
  $md$*Home Readiness & Licensing Visits*

Use these examples with the current home checklist and approved procedures. They are not a substitute for checking safety, upkeep and service in real time.

Entry, halls and routes out Look for a clear, usable route, stable mats, applicable postings and working alert devices. Report a door or safety device that does not work as expected; do not alter it yourself.

Living room and dining Observe walking paths, chairs, comfort and room setup. Notice whether residents can use the space as they prefer, not whether it has been cleared of their belongings.

Kitchen and service areas Check actual temperatures and food stock, compare the stock with the menu, census and dietary needs, and route concerns. The maximums are 40°F for refrigerators and 0°F for freezers (§87555).

Bathrooms Look for dry floors, reachable supplies and clear routes. Authorized staff check actual resident-use outlets, not just the heater dial: 105°F to 120°F where §87303 applies.

Bedrooms and personal space Knock and respect privacy during routine checks. Ask permission and offer a later time where appropriate. Notice clear access and apparent hazards without moving or sorting personal belongings.

Yard and exterior Check usable paths and access points under the approved plan. Check secure storage of hazards and first-aid readiness on the approved checklist; do not add movement restrictions on your own.

Urgent safety concern? Act and escalate under the approved procedure, then record the facts.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Home Readiness & Licensing Visits: Check the practice and the record$t$, 'level-10-cg-219-check-the-practice-and-the-record',
  $md$*Home Readiness & Licensing Visits*

Check only within your role. Use the approved private system, and route missing, inaccurate or inaccessible records to the administrator.

WHAT RESIDENTS EXPERIENCE

Resident routines and care Look at appointments and follow-up, personal care, hydration, activities, meals and family updates. Check how staff honor preferences and use supports. Compare a sample to the approved plan and what actually happened.

WHAT THE ADMINISTRATOR VERIFIES

Current and retrievable records Verify applicable resident and employee files, forms, and medication records. Sample a current record against actual actions and the approved plan: MAR, PRN entries, medication list and LIC 622 as applicable. Know who can promptly retrieve secure records.

ACCURACY AND CANDOR

If a document cannot be found State what is missing or not yet verified. Note the location checked and who will retrieve it. If a correction is needed, make it truthfully through the approved dated correction process. Do not backdate, silently change or hide records.

Keep resident details off public boards and generic trackers. Do not copy or photograph files for coaching.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Home Readiness & Licensing Visits: Close the issue, not the checkbox$t$, 'level-10-cg-220-close-the-issue-not-the-checkbox',
  $md$*Home Readiness & Licensing Visits*

Document the immediate safety action and the lasting correction separately. A repair request or a photograph alone does not always show that the condition is resolved.

**1. Observe and make safe**  
Identify the specific risk and location. Take any immediate measure within your role, notify the appropriate lead when necessary, and protect residents while it is open.

**2. Assign an owner and realistic due date**  
The administrator or designated lead confirms the name and the approved next action. Record the due date and time when relevant. Route overdue or worsening items through the existing escalation process.

**3. Verify in normal use**  
Recheck the condition in the home. Record the result, who verified it and when. Reopen it if the problem returns or the fix does not hold.

FICTIONAL TRACKER ENTRY

HALL BATHROOM

Observed: Water on the floor under the hall sink at 8:10 a.m. Immediate action: Protected the area and notified the administrator; followed approved alternative access. Open: Administrator owns repair follow-up and will recheck by 3 p.m. that day. Verified: No leak found during normal use on recheck; reviewer and time recorded.

An internal tracker does not replace a report, a work order or a licensing Plan of Correction.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Home Readiness & Licensing Visits: Record one issue clearly$t$, 'level-10-cg-221-record-one-issue-clearly',
  $md$*Home Readiness & Licensing Visits*

Copy these fields into the approved home system, or print for approved use. Keep resident identifiers and private record details out of this sheet.

Home / date and time / area checked Use a precise location. Note if an item was not observed or could not be checked.

- What I saw or verified
- Facts only; state what is known and what is uncertain.

- Immediate safety step / who was notified
- Record what was done, when, and what still needs protection.

- Lasting correction / named owner / due date
- State the fix, who accepted it and when it is due.

- Next shift handoff or approved escalation
- Who confirmed understanding? What is open or overdue?

Recheck result / verified by / closed or reopened Record date, time and evidence of the outcome. Name the next step if not closed.

Track licensing report deadlines and submissions separately using the administrator’s approved process.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Home Readiness & Licensing Visits: Cooperate without staging$t$, 'level-10-cg-222-cooperate-without-staging',
  $md$*Home Readiness & Licensing Visits*

Treat the visit like a normal day of care. Be accurate about what you see and do; a calm, specific answer is more useful than a perfect-sounding one.

REQUEST FOR A RECORD

“Who can show me that record?” “I can contact the person who can retrieve it. I’ll tell you what I know and what I’m still checking.” Notify the administrator and help promptly. Do not require an administrator’s presence or delay lawful review.

PRIVATE INTERVIEWS

“I need to speak with this resident privately.” Give appropriate private space and normal supports. Let the analyst and resident speak without staff prompting or listening in. Do not tell residents or workers what to say, or ask them to change their account.

HONEST ANSWERS

“When did this get corrected?” “I saw [fact] at [time]. I took [action]. I don’t know whether the underlying issue was resolved. I can help find the record.” Share what you know, avoid guessing and do not claim an open item is closed.

Direct media, visitors and other non-regulatory requests through the home’s ordinary approved process. Do not discuss private information in common areas.

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Home Readiness & Licensing Visits: Look past “it seems fine”$t$, 'level-10-cg-223-look-past-it-seems-fine',
  $md$*Home Readiness & Licensing Visits*

These deidentified examples summarize actual CDSS citation findings. The coaching checks are training suggestions, not claims that any corrections were made.

TYPE A

TITLE 22 §87303(e)(2)

Hot water was above 120°F Finding: Resident-use outlets exceeded the upper limit. Practice: Use the home’s approved measuring procedure at the actual outlet, not the heater dial. For resident-use outlets covered by the rule, verify 105°F to 120°F. Protect residents and report a reading outside the range.

TYPE B

TITLE 22 §87307(d)(6)

Furniture narrowed the exit route Finding: A wheelchair could not pass easily. Practice: Protect use of the route, clear the obstruction within your role and recheck the whole route against the home’s approved access and safety plan. A clear doorway does not prove the full path is usable.

TYPE B

TITLE 22 §87555(a)

Perishable food did not match the menu Finding: Perishable stock was inadequate; fresh vegetables on menus were not available. Practice: Compare what is actually on hand to the resident count, upcoming meals and diet orders. Assign and verify any needed restock.

Check the tool itself: An older internal walkthrough used 45°F for the refrigerator; the current resident food-service rule calls for a maximum of 40°F. An old checkbox does not establish actual temperature, and this guide does not change the source worksheet.

§87303: maintenance

SACRAMENTO SENIOR CARE

§87307: accommodations

§87555: food service
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$Home Readiness & Licensing Visits: Be ready before and after the visit$t$, 'level-10-cg-224-be-ready-before-and-after-the-visit',
  $md$*Home Readiness & Licensing Visits*

Check the actual requests and what applies to the home. These starting points are not comprehensive or a promise of compliance.

LIC 9242 ENTRANCE CHECKLIST

FOLLOW ACTUAL REQUESTS

Know what to retrieve quickly Early: current register or census and applicable nonambulatory, bedridden and hospice information; LIC 500 staffing, LIC 610E and applicable quarterly drill documentation. During: posted materials, activity and menu records, centrally stored medications as applicable. After tour: requested plans, insurance and administrative, staff, resident and medication records, as applicable.

ADMINISTRATOR FOLLOW-THROUGH

Review written findings and verify any correction Review the written findings and deadlines. For citations, carry out and document the required Plan of Correction using the specified channel; verify the fix and keep proof. An internal check is not agency clearance. Recheck the practice on a normal shift.

Inspection authority: With proper identification and stated purpose, authorized licensing staff may inspect the entire premises at any time, announced or unannounced. Arrange private interviews and support lawful inspection, audit or copying of records on demand in normal business hours, consistent with applicable rules (§87755). OFFICIAL REFERENCES

CLICK TO OPEN

- Title 22 §87755: Licensing inspection authority
- CDSS LIC 9242: Entrance checklist for RCFEs
- CDSS CARE Tools: RCFE inspection resources
- CDSS LIC 9098: Proof of corrections
- CDSS current Title 22 RCFE regulations index

SACRAMENTO SENIOR CARE
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;
