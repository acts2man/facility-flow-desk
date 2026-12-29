-- Team Hub: the 40-Hour Initial Training Manual for caregivers (owner upload 2026-12-29), one article per module,
-- inside the Level 10 Caregiver Playbook box. Visibility = the box: overseers, Team Leads, Home Directors, executives.
-- Content only (kb rows), text copied from the owner's PDF. Idempotent (on conflict do nothing).

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: start here (modules and hours)$t$, 'training-manual-40hr-000-start-here',
  $md$# 40-Hour Initial Training Manual: start here

RCFE Caregiver Training Manual (40-Hour Initial Training Program), Mission and Vision Based, Level 10 Caregiver Standard. Each module is its own short article in this box. The overseer records the hours each caregiver completes in the caregiver's staff profile (Onboarding and Training tab).

## Modules and hours

1. WELCOME, MISSION, VISION & ORIENTATION (1 hour)
2. RESIDENT & STAFF RIGHTS (3 hours)
3. EMERGENCY PROCEDURES & FIRST AID (6 hours)
4. DOCUMENTATION & STATE FORMS (6 hours)
5. DEMENTIA CARE (3 hours)
6. PERSONAL CARE TECHNIQUES (5 hours)
7. POSTURAL SUPPORTS & TRANSFERS (3 hours)
8. RESTRICTED CONDITIONS (4 hours)
9. HOSPICE CARE (2 hours)
10. ALZHEIMER’S, PSYCHOSOCIAL CARE & SPECIAL NEEDS (3 hours)

This manual is the one used for care homes with fewer than 15 beds.

The module hours printed in the manual add up to 36. The initial program is 40 hours, so the remaining 4 hours are not assigned to a module in this document.

The trainer must be a certified administrator. In a bind, a LIC 308 with a formal introduction by email can make another person an authorized representative under the certified administrator; that is not standard protocol.

$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: Module 1 - Welcome, Mission, Vision & Orientation$t$, 'training-manual-40hr-001-module-1',
  $md$# Module 1: Welcome, Mission, Vision & Orientation (1 hour)

### Course Introduction

This module establishes the spiritual, cultural, and professional foundation of the facility. Caregivers learn that their work is a sacred form of service aligned with the company’s mission: “To serve God by serving others.” They understand expectations, professionalism, Level 10 standards, and chain of command.

### Company Mission

“To serve God by serving others.” Derived from Matthew 25:35–40.

We believe that by serving our beloved seniors and community, we are serving our God.

What the Mission LOOKS Like

- Feeding a resident patiently
- Speaking kindly even when stressed
- Respecting dignity at all times
- Making residents feel safe and valued

What the Mission SOUNDS Like

- “You matter, and I’m here to care for you.”
- “I will help you feel comfortable and safe.”
- “Take your time—I’m here with you.”

### Company Vision

“To revolutionize the industry and strive to be the best by creating a self-sustainable Level 10 care home, along with a Level 10 caregiver, providing Level 10 services to our seniors.” (#X30)

What a Level 10 Caregiver LOOKS Like

- Calm, confident, consistent
- Clean uniform, professional demeanor
- Organized, proactive, and efficient

What a Level 10 Caregiver SOUNDS Like

- “Let me check the care plan so I do this correctly.”
- “I’ve notified the administrator already.”
- “I want to ensure this is done safely and accurately.”

CAREGIVER ROLE (Aligned to Mission & Vision)

- Serve with compassion, dignity, and respect
- Follow all procedures with excellence
- Communicate clearly and professionally
- Maintain a safe and clean home
- Document everything accurately

### Chain Of Command

Caregiver → Administrator

Examples of Proper Use

- “Admin, Ms. K showed new bruising. I documented it and
wanted to notify you.”
- “Admin, medications are low. I’ve documented and need
restock.”

What NOT to do

- Do not report to another caregiver.
- Do not guess care procedures.
- Do not delay reporting changes.

### Expectations After Module

Caregivers must:
- Demonstrate Level 10 professionalism
- Communicate respectfully
- Know the mission and vision
- Follow chain of command
- Represent the facility with excellence

### Training Materials

Best Practices

- Knock before entering rooms
- Explain care step-by-step
- Document immediately
- Notify admin of any change in condition

Scenarios + Answers

1. Resident withdrawn → Notify admin, document
immediately.

2. Family asks medical info → Refer to administrator.

3. Supplies low → Notify admin and document.

Comprehension Questions + Answers

1. Mission? → Serve God by serving others.

2. Level 10 care looks like? → Calm, consistent,
compassionate.

3. Report to? → Administrator.

4. Dignity includes? → Privacy, respect, and covering
residents.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: Module 2 - Resident & Staff Rights$t$, 'training-manual-40hr-002-module-2',
  $md$# Module 2: Resident & Staff Rights (3 hours)

### Course Introduction

This module teaches caregivers to uphold legally mandated resident rights, maintain dignity, protect privacy, and understand staff rights under Title 22.

### Expectations After Module

Caregivers must:
- Protect resident privacy
- Respect all refusals
- Maintain confidentiality
- Prevent humiliation and neglect
- Report rights violations immediately

### Training Materials

Best Practices (Title 22: 87468.1)

- Knock before entering
- Respect choices
- Never force care

- Speak respectfully always
- Maintain confidentiality

Scenarios + Answers

1. Refuses shower → Respect refusal, document, notify
admin.

2. Accused theft → Stay calm, validate, notify admin.

3. I want to skip breakfast → Respect choice, document.

Comprehension

1. Two rights?

2. What to do when a resident refuses?

3. Why does confidentiality matter?

Answers

1. Dignity, privacy, refusal.

2. Respect, document, notify admin.

3. Legally required & protects residents.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: Module 3 - Emergency Procedures & First Aid$t$, 'training-manual-40hr-003-module-3',
  $md$# Module 3: Emergency Procedures & First Aid (6 hours)

### Course Introduction

Caregivers are often the first responders in a 6-bed home. This module equips them to handle fires, medical emergencies, elopements, and crisis situations safely.

### Expectations

Caregivers must:
- Follow the emergency plan
- Evacuate calmly
- Call 911 when appropriate
- Document accurately
- Notify admin immediately

Best Practices

- Never leave residents alone in emergencies
- Keep exits clear
- Follow evacuation routes
- Document after incident

Scenarios + Answers

1. Resident collapses → Check, call 911, perform CPR if
trained.

2. Kitchen smoke → Turn off stove, evacuate if needed,
call 911.

3. Elopement → Call 911 immediately, notify admin,
document.

Comprehension

1. First step in fire?
2. When to call 911?
3. Why is documentation important?

Answers

1. Stay calm and evacuate.
2. Any life-threatening condition.
3. Title 22 requirement + continuity of care.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: Module 4 - Documentation & State Forms$t$, 'training-manual-40hr-004-module-4',
  $md$# Module 4: Documentation & State Forms (6 hours)

### Course Introduction

This module emphasizes accurate, timely, factual documentation—required for legal compliance and safe care.

### Expectations

Caregivers must:
- Document immediately
- Never leave blanks
- Use one-line correction method
- Report refusals, incidents, and changes instantly

Best Practices

- Write facts only
- Never guess
- Review MAR before administering meds
Scenarios + Answers

1. Medication spill → Document unavailable, notify
admin.
2. Verbal diet change → Cannot accept; refer to admin.
3. Fall no injury → Document and notify admin.

Comprehension

1. How to correct errors? → One line, initial.
2. Why document? → Legal requirement.
3. Document refusals? → Yes, including who was notified.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: Module 5 - Dementia Care$t$, 'training-manual-40hr-005-module-5',
  $md$# Module 5: Dementia Care (3 hours)

### Course Introduction

Caregivers learn how dementia affects behavior and how to respond with empathy, patience, and redirection.

### Expectations

Caregivers must:
- Use validation
- Avoid arguing
- Maintain calm tone
- Recognize triggers
- Maintain routines

Best Practices

- Redirect gently
- Validate emotions
- Offer choices
- Reduce noise
Scenarios + Answers

1. “I want to go home.” → Validate + redirect.
2. Agitation during bath → Pause, return later.

3. Refuses sleep → Provide quiet activity.

Comprehension

1. Why redirect? → Reduce agitation.
2. Avoid what? → Arguing.
3. Why routines? → Predictability reduces anxiety.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: Module 6 - Personal Care Techniques$t$, 'training-manual-40hr-006-module-6',
  $md$# Module 6: Personal Care Techniques (5 hours)

### Course Introduction

Teaches high-quality hands-on care: bathing, dressing, hygiene, infection control, and dignity preservation.

### Expectations
Caregivers must:
- Maintain dignity
- Explain each step

- Check skin daily
- Promote resident independence

Best Practices

- Prepare supplies first
- Cover resident
- Check water temperature
- Infection control always

Scenarios + Answers

1. Bowel accident → Protect dignity, clean, reassure.

2. Refuses hygiene → Respect, retry later, document.
3. Redness found → Notify admin immediately.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: Module 7 - Postural Supports & Transfers$t$, 'training-manual-40hr-007-module-7',
  $md$# Module 7: Postural Supports & Transfers (3 hours)

### Course Introduction

This module ensures safe transfers and proper equipment usage to prevent injury.

### Expectations

Caregivers must:
- Use care plan as guide
- Inspect equipment
- Move slowly
- Stop if unsafe

Best Practices

- Lock wheels
- Check sling
- Communicate throughout transfer

Scenarios + Answers

1. Unsure about Hoyer? → Check the plan, ask the admin.
2. Sliding resident → Lower safely, notify admin.

3. Low battery → Do not use it.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: Module 8 - Restricted Conditions$t$, 'training-manual-40hr-008-module-8',
  $md$# Module 8: Restricted Conditions (4 hours)

### Course Introduction

Covers safe handling of oxygen, catheters, ostomies, and skin integrity.

### Expectations

Caregivers must:
- Monitor equipment
- Report leaks, redness, changes
- Maintain cleanliness
- Never adjust oxygen liters independently

Best Practices

- Catheter bag below bladder
- Keep tubing untangled
- Monitor skin daily

Scenarios + Answers

1. Kinked catheter → Straighten, monitor.
2. Oxygen disconnect → Reconnect, notify admin.
3. Ostomy leak → Clean, report, document.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: Module 9 - Hospice Care$t$, 'training-manual-40hr-009-module-9',
  $md$# Module 9: Hospice Care (2 hours)

### Course Introduction

Focuses on comfort-based end-of-life care and partnering with hospice teams.

### Expectations

Caregivers must:
- Prioritize comfort

- Report pain cues
- Support families
- Follow hospice instructions

### Scenario Questions & Best Practices

Scenario 1 — Hospice / Change in Condition

A hospice resident becomes increasingly restless, is moaning, and refuses food. The caregiver believes this is “normal at the end of life” and considers waiting until the next shift to report it. Best Practice Response:

●Recognize non-verbal pain and distress cues immediately.

●Notify the hospice nurse and administrator without delay.

●Provide comfort measures within scope (repositioning, calm environment).

●Document observations and actions taken the same shift.

●Do not assume hospice will “handle it later.”

Why this matters: Failure to report changes is a common citation under CCR §87211 and §87465.

Scenario 2 — Hospice / Family Boundary

A family member asks the caregiver to “give more pain medication” because the resident looks uncomfortable.

Best Practice Response:

●Politely explain that caregivers cannot change medications.

●Reassure the family that you will notify hospice immediately.

●Contact hospice and the administrator.

●Document the request and actions taken.

●Continue comfort-focused care within scope.

Why this matters: Medication changes outside scope violate Title 22 and create serious liability.

Scenario 3 — Dementia / Behavioral Escalation

A resident with Alzheimer’s becomes agitated during bathing and starts yelling that staff are “hurting” them.

Best Practice Response:

●Stop the task immediately.

●Use a calm tone and validate feelings (“You’re safe. I’m here to help.”).

●Redirect or attempt care later.

●Identify possible triggers (temperature, time of day, fear).

●Document the behavior and report to the administrator.

Why this matters: Arguing or forcing care violates CCR §87468.1 (Personal Rights).

### Comprehension Test

(1 point per question — Total: 5 points) Question 1

What is the primary goal of hospice care in an RCFE setting?

Answer: To provide comfort, dignity, and quality of life rather than curative treatment.

Question 2

Name one non-verbal sign that may indicate pain or distress in a hospice resident.

Answer: Moaning, grimacing, restlessness, or changes in breathing (any one acceptable).

Question 3

When a dementia resident becomes agitated during care, what is the caregiver’s FIRST action?

Answer: Stop the task and use calm, reassuring, therapeutic communication.

Question 4

True or False: Caregivers may adjust medications if a family member requests it.

Answer: False.

Question 5

Why is documentation of behavioral or condition changes required?

Answer: To ensure continuity of care, resident safety, regulatory compliance, and proper follow-up
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;

insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select c.id, $t$40-Hour Initial Training Manual: Module 10 - Alzheimer’S, Psychosocial Care & Special Needs$t$, 'training-manual-40hr-010-module-10',
  $md$# Module 10: Alzheimer’S, Psychosocial Care & Special Needs (3 hours)

### Course Introduction

Addresses emotional, behavioral, and psychosocial needs of residents.

### Expectations

Caregivers must:
- Use therapeutic communication

- Document behavioral changes
- Support emotional wellbeing

### Scenario Questions & Best-Practice Responses

(Common citation-risk situations in RCFE homes)

Scenario 1 — Reality Confusion & Redirection

A resident with Alzheimer’s insists they must leave immediately to go to work and becomes anxious when told they cannot leave. Best Practice Response:

●Do not argue or correct the resident’s reality.

●Validate emotions: “It sounds like work is important to you.”

●Redirect to a calming activity (snack, music, folding towels).

●Maintain a calm tone and non-threatening body language.

●Document repeated behaviors if ongoing.

Why this matters: Arguing escalates behaviors and violates CCR §87468.1 (Personal Rights).

Scenario 2 — Resistance to Personal Care

A resident becomes verbally aggressive and refuses assistance during bathing. Best Practice Response:

●Stop the task immediately.

●Reassure the resident and give space.

●Attempt care later or request assistance if appropriate.

●Identify possible triggers (fear, cold water, time of day, pain).

●Document the behavior and report to the administrator.

Why this matters: Forcing care is a frequent citation under Personal Rights and Basic Services.

Scenario 3 — Emotional Withdrawal

A normally social resident becomes withdrawn, cries frequently, and eats less, but no incident occurs. Best Practice Response:

●Recognize this as a behavioral and psychosocial change.

●Document observations promptly.

●Notify the administrator.

●Monitor for continued changes.

●Follow updated care plan instructions if provided.

Why this matters: Failure to document and report changes violates CCR §87211.

### Comprehension Test

(1 point per question — Total: 5 points)

Question 1

What is the primary goal of therapeutic communication?

Answer: To reduce distress, promote trust, and support emotional wellbeing.

Question 2

True or False: Caregivers should correct residents when they state something that is not true.

Answer: False.

Question 3

Name one common trigger for dementia-related behaviors.

Answer: Change in routine, fear, pain, overstimulation, or fatigue (any one acceptable).

Question 4

What must a caregiver do when new behavioral changes are observed?

Answer: Document the behavior and report it to the administrator.

Question 5

Why is maintaining routine important for residents with Alzheimer’s disease?

Answer: It provides predictability, reduces anxiety, and supports emotional stability.
$md$,
  array['home_overseer','compliance_manager','home_director','executive_director','app_manager'], false, false, 'published'
from public.kb_category c
where c.slug = 'level-10-playbook'
on conflict (slug) do nothing;
