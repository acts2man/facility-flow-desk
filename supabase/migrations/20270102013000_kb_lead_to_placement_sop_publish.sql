-- Team Hub: publish the updated SOP "From new lead to placement" (new lead through the end of the Activation wizard).
-- Content only: updates the one existing kb_article row (body, published, General category). Idempotent; no-op if the article is missing.
-- The article was created hidden (draft) by 20261231070000 / 072000 / 074000; this makes it visible to its target roles.
update public.kb_article a
   set body_markdown = $md$
# From new lead to placement: step by step
Updated Dec 30, 2026. Covers a new lead all the way to the end of the Activation wizard. This replaces the Dec 18 version.

## Ground rules
- Do every step in the CRM. Do not email paperwork from outside the CRM.
- Tasks for placement go to both placement agents until Jan 1, 2027. From Jan 1 they go to the agent assigned to the lead.
- A lead cannot skip steps. If you try, the CRM says which step to go back and finish.
- The timer chip on the lead resets every time you work the lead. Amber at two-thirds of the time, red at the limit.
- To practice a MasterCare email, tick **Test send**. It goes only to your own login email.
- If something is stuck: submit a help ticket, then send a Teams message to Leadership marked Important.

## Step 1. Add the lead (Placement agent)
1. Go to **Pipeline** and press **Add lead**.
2. Fill in name, date of birth, contact, **Source**, **Primary Payer** and the home the person will move into.
3. The payer decides the path. **MasterCare Long-Term** adds the MasterCare steps (Step 6). Every other payer skips Step 6.
4. If the CRM says this person may already exist: if they lived with us before, use the returning-resident choice. Do not create a second record.
5. Timer: touch the lead within 24 hours.

## Step 2. Pre-Screen (Placement agent)
1. Open the lead and open the **Pre-Assessment** (the Pre-Screen window). Fill in the person's details and tick every health condition that applies. Press **Save**.
2. The lead moves to **Full Assessment** by itself. The label under it tells you what the ticks mean:
   - **No flag:** nothing extra.
   - **Restricted condition: needs approval** (for example oxygen, bedridden, or other restricted items): you can keep going, but a Home Director or Executive Director must approve before the lead can be placed (Step 5).
   - **Prohibited condition: rate and approval needed:** the lead is **not** put on hold. Keep going. You must enter a proposed monthly rate in the Full Assessment, and it goes for approval with the rate (Steps 3 and 5). A state exception may also be needed; note it.
3. Timer: 48 hours.

## Step 3. Full Assessment (Placement agent, close to move-in)
1. Open the lead and start the **Full Assessment**. Do it close to the move-in date, because the person is checked again just before they move in.
2. You can save steps as drafts on your device. To finish, these must be answered: **Weight, Fall history, Elopement risk, Ambulatory status, Oxygen**. For oxygen choose **No oxygen** or enter the flow rate. If a prohibited condition was ticked, also enter the **Proposed monthly rate** on the Sign-off step.
3. Press **Complete assessment**. The lead moves to **Decision** by itself.
4. The CRM flags (but does not stop) a person **under 60** and a **Stage 3 or 4 wound**. Each flag also creates a **Review lead flag** task for the Home Director (or Executive Director), who decides if the placement can go ahead.
5. If the assessment shows bedridden, hospice or wounds, a banner on the lead says the rate needs to go up, and the Home Director and executives are notified once. The CRM never changes a rate by itself; the placement agent proposes the rate.
6. Timer: 72 hours.
7. If you tick or change a prohibited condition or the proposed rate after approval, the lead needs approval again.

## Step 4. Tentative hold and facility tour (Placement agent)
1. On the lead, set the tentative hold: room, bed (or room only) and expected move-in date. It is only a note. It does not assign a bed.
2. The **Facility Tour** stage is optional.
3. The expected move-in date is needed before the admission packet can be made. Make it from **Documents > Document Generators**, or from the lead card. For the rate form, use the **Rate form** dialog and answer each question.

## Step 5. Approval (Placement agent asks, Home Director or Executive Director decides)
1. At **Decision**, open the **Placement review** card and press **Submit for approval**. Do this for every lead, not only restricted ones.
2. The Home Director gets an **Approve placement** task and an alert. If nobody holds the Home Director role, the Executive Director gets them. The task appears in Tasks and the lead shows **Pending approval**.
3. The approver opens the lead, reads the screening label (and the rate, for a prohibited condition) and presses **Approve** or **Deny**. A denial needs a written reason. The approver can also use **Pending Approvals** (Pending Placement Approvals list). On the **Approve placement** task in Tasks the approver can also press **Ask a question**. Asking does not close the request.
4. After a decision the task closes by itself.
5. **The lead cannot be moved to Placed until it is approved.** This is enforced on the screen and in the database. It also applies to "Skip to Placed" and to placing at an outside facility. A denied lead stays where it is until Leadership decides.
6. Timer: 48 hours.
7. Every restricted or prohibited condition goes to approval. The approver decides each case.
8. **A prohibited condition needs more than a normal approval.** The approval is for the proposed monthly rate together with the condition. It does not replace a state exception, when one is needed. The CRM does not check for the state exception and does not block the placement for it. Note it in a Working Update on the lead and confirm it with Leadership before move-in.

## Step 6. MasterCare Long-Term only
Stages in order: **Verify Anthem Eligibility, Submit Referral Packet, Submit Wrap Packet, Approved.** All of it is on the MasterCare card on the lead.
1. **Start MasterCare Long-Term track** (Placement agent). It starts once the Pre-Assessment is done.
2. **Verify Anthem Eligibility.** Check the person in Availity. Upload a screenshot (use **Upload Availity screenshot**, or click the paste box and press Ctrl+V). If you added a wrong one, press the delete icon beside it and confirm. Then press **Active** or **Not active**.
   - **Active:** the lead can move to Submit Referral Packet. The Verify Anthem eligibility task closes and placement gets a task to send the referral packet.
   - **Not active:** the lead stays at this stage and cannot move on. After a new check, press **Active** to change it.
   - The Resident Services Coordinator gets a **Verify Anthem eligibility** task that shows the person's full name.
3. **Referral packet.** Upload the referral document, press **Preview and send**, check To, CC, Reply-To, subject and attachment, then send. Replies go to the senioradvisors mailbox. Every send is logged. A real send only works once Leadership switches live sending on; until then use **Test send**.
4. **Wrap packet.** Required: LIC 602A Physician's Report, Rate Justification letter, Proof of income or charity letter. Optional: Discharge paperwork, Medications list, Other. Send the same way.
5. **MasterCare Score.** It is filled in online from MasterCare's emailed link and cannot be emailed. When it is done, press **Mark MasterCare Score completed**. If it is still not checked off 72 hours after a real Wrap packet send, placement gets a reminder task.
6. **Navigator.** Enter the MasterCare Navigator (name, phone, email) when known. Wrap approval will not save without one.
7. Press **Referral accepted** and **Wrap approved** when MasterCare confirms. The placement agent or the Resident Services Coordinator may do this; the log shows who and when.
8. Upload the **approved SBA** on the card. **The lead cannot be placed until Wrap is approved and the approved SBA is uploaded.**
9. Follow-up tasks go to placement agents; the Resident Services Coordinator gets a chase copy. Leadership is alerted after 2 business days and again after 5.

## Step 7. Placed and Convert to Resident (Placement agent or Resident Services Coordinator)
Placement agents may convert and may run the Activation wizard. Tasks and reminders for placement show the person's full name.
1. When approval (and, for MasterCare, Wrap and the SBA) is done, move the lead to **Placed**. **Convert to Resident** opens.
2. Choose the home, room and bed and finish. The lead's notes, documents, Navigator and health flags carry over to the resident.
3. The resident now shows on **Pending Activations**. The lead's outside-placement fee (if any) is handled in Placement > Outside Placements and Placement Payouts; open Placement Payouts after activation so the placement fee is priced.

## Step 8. Activation wizard (Placement agent or Resident Services Coordinator)
Open the resident from **Pending Activations**. The numbers across the top show where you are. Use **Next** and **Previous**. **Back to Pipeline** saves your progress. A resident on a MasterCare Recuperative payer sees one extra step (see the end of this step).
1. **Confirm Placement Details.** Check home, room, bed and move-in date. If the placement is missing, the wizard offers to convert.
2. **Billing Setup.** Choose the payer(s) and enter the rate(s). It fills from the lead card. Check every amount. Rules the wizard enforces:
   - MasterCare payers need the **Medi-Cal / CIN number**.
   - Payers that authorize a fixed period need the authorization dates.
   - For MasterCare Long-Term enter the SBA start date; an SBA has no end date, and two billing profiles are needed.
   - If a second payer pays the resident's portion, enter that amount.
3. **Billing Contact & Responsible Party.** Pick **Self** or **Another Person** (name required, phone and email if known). Say whether the billing contact is the same person. For MasterCare payers a separate billing contact is optional.
4. **Move-In Documents.** Upload what the payer needs. Examples: private pay and most other payers need the **Admissions Agreement + Addendum + House Rules**; Kaiser and Sutter need the **LOA** and a ticked **transition plan approved** box; MasterCare Long-Term needs the **existing SBA** (updated POI optional). Then answer both of these, because **Next** will not move on without them:
   - **Payee Service / AutoPay Setup:** choose CEPS, AutoPay (ACH), AutoPay (Card) or **Not at this time**. If you choose one of the first three, upload the form.
   - **PCP:** choose Cheema, existing PCP, Bypass (needs a category) or the Medicare option. Fill in what it asks.
   - **Private pay only:** a **Collect the first month's rent** box. Tick that you understand it must be collected. You may add how it was paid (card, check with number, other). Leaving how it was paid blank does not block you.
5. **Activation Summary.** Check everything, then press **Activate Resident**. Billing starts from the move-in date.
After you activate, the CRM tells Accounting to **verify the billing setup** (profile, first invoice, recurring billing on) and the Resident Services Coordinator to **verify the resident setup** (assignment, insurance, LIC 602, PCP). These are alerts, not emails.
- If activation shows a red message, go back to the step it names. Do not press Activate Resident twice.

### The wizard's two MasterCare sends, as they work today
- **Send Wrap Packet to MasterCare** (Summary step, MasterCare payers only). The button is greyed out until all the required wrap documents are uploaded in the wizard. It is hidden for some roles. It opens a box where you confirm the recipient and press send. **A MasterCare Long-Term lead already sent its wrap packet from the lead card (Step 6).** Then the Summary says **Wrap packet already submitted**. Do not send it a second time.
- **MasterCare Notification** (its own step, MasterCare Recuperative payer only). You upload the discharge paperwork, preview the email, and send it to the payer's move-in notification address, with a copy to the billing mailbox. Long-Term residents never see this step.
- The Activation wizard does **not** send anything for private pay or any other payer. Use these two sends only when your payer is MasterCare and a step above tells you to.

## After activation
- Check that the resident shows in the right home and bed, and that the billing profile and first invoice exist.
- Recuperative care is a separate process run by Sacramento Senior Care directly with Anthem, not through MasterCare. It is not part of this SOP.

## Timers
| Stage | Limit |
|---|---|
| Lead | 24 hours |
| Pre-Assessment | 48 hours |
| Full Assessment | 72 hours |
| Facility Tour (optional) | 48 hours |
| Decision | 48 hours |
$md$,
       status = 'published',
       category_id = c.id
  from public.kb_category c
 where c.slug = 'general'
   and a.slug = 'from-new-lead-to-placement';
