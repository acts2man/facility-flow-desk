# Overseer resident pages: contract v1 (Dec 1)

Shared by builders B (frame + view tabs) and C (edit tabs). The integrator owns migrations, git and the database.
Builders: edit ONLY the files listed as yours. Never touch supabase/, git, or the database. Never save data.

## Who and what
- Role: primary functional role `home_overseer` (see src/lib/overseerAccess.js). Homes: `allowedFacilityIds` from user_facility_access (use the existing hook/pattern LimitedResidentView uses).
- A resident is reachable only if limitedResidentAccess(...) says ok (resident is active in one of her homes). Anything else shows the existing denied text.
- No dollar amounts anywhere. No Billing tab. No Income tab. No Communications tab.

## Tabs for the overseer (order): notes, mar, assessments, compliance, documents, contacts, alerts, tasks, insurance, transportation, history
- notes: CARE notes only (note_type "care"), and she may add a care note. No other type is listed or creatable.
- mar: view and edit. Every edit calls the same entity writes as today (the database records who/when; do not fake it in the client).
- assessments, alerts, tasks: view only.
- compliance: view; plus Renew, Upload and Update Date for LIC 602, 603, 625 only (Builder C).
- documents: view and upload (Builder C). Hide every PIN-locked type and also "Rate Justification Letter", "POI / Charity Letter" and "SSA application".
- contacts: view and edit (Builder C). transportation (PCP & Transportation): view and edit (Builder C).
- insurance: view only. Show: policy name, start, expiration, primary flag, status, policy number, case number, mailing address. SSN (TKT-01083, owner answers 2026-12-16): the LAST FOUR only ("●●●-●●-1234"); on a policy with no number saved she may type one 9-digit SSN, saved by `overseer_add_resident_ssn()` (migration 20270103060500; her homes only, refused once a number exists, returns the last four only, logged in `ssn_access_log` as `overseer_add`). NEVER show ssn_encrypted, the reveal control or a PIN box; she cannot view, change or delete a saved number. No dollar fields exist (verified).
- history (Assignment History): view only. Columns: room, bed, start, end, status. No rates.

## Overview card (above the tabs)
Shows everything including DOB and Medi-Cal CIN. She may edit: responsible party, MasterCare Care Navigator, Case Worker, health flags. CIN and Billing Flags are VIEW ONLY. No dollar amounts.

## Hidden buttons for the overseer: Transfer, Discharge, Mark Vacating, Edit status. No manager override on Mark Returned. Billing tab/trigger/deep links hidden.
Place on Hold / Update Hold / Mark Returned / hospital or SNF discharge paperwork upload are Slice 3 (NOT now): do not add them.

## Face Sheet button: shown (verified: no dollar or billing fields). Route must also require the home check.

## Files
Builder B owns: src/lib/overseerResident.js (new), src/components/residents/LimitedResidentView.jsx, src/pages/ResidentDetail.jsx (only the branch that chooses the view), src/components/residents/ResidentStickyHeader.jsx (hide buttons), src/components/residents/ResidentOverviewCard.jsx (only add an `overseer` mode), the residents LIST page scoping (src/pages/Residents.jsx: list only her homes' residents when role is home_overseer), src/pages/ResidentFaceSheet.jsx (access check only), tests src/lib/__tests__/overseerResident*.test.js, src/lib/permissions.js (only overseer route access for /residents, /residents/:id, /residents/:id/facesheet; run src/lib/__tests__/existingRolesAccessBaseline.test.js and keep it passing).
Builder C owns: src/components/overseer/resident/OverseerComplianceTab.jsx, OverseerDocumentsTab.jsx, OverseerContactsTab.jsx, OverseerTransportTab.jsx (each `export default function X({ resident })`), src/lib/overseerDocumentRules.js, tests src/lib/__tests__/overseerResidentEdits*.test.js. You may import existing components; if an existing component needs a prop (e.g. readOnly), do NOT edit it: wrap or copy it into your own file.
Builder A owns: home page allow-list and the walkthrough draft rules (see its brief).
Run: npx vitest run <your tests> and npm run build. Report exactly what you changed and what you could not verify.
