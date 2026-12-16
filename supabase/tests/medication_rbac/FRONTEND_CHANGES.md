# Front-end change list for the medication RBAC migration (PR C). NOT APPLIED.

Re-read against `origin/main` cb6c5d84 (2026-12-09). Owner rule (2026-12-02): no change to `src/lib/permissions.js`, either `MARTab.jsx` or `src/pages/ResidentDetail.jsx` until the owner says so; this is the list to apply then, as its own PR, after the migration (stamp `20261212124800`) has merged and applied. Line numbers are from `main` today; re-check them right before the PR.

What the database does, in screen terms (decisions 2026-12-02 / 2026-12-03):

| Seat (primary role unless noted) | Reads | Add / edit a medication | Log a dose (insert) | Delete a medication or log |
|---|---|---|---|---|
| executive_director, app_manager, home_director, compliance_manager (Team Lead), resident_services_coordinator, office_manager; a platform admin with no functional role; any of the six as an ADDITIONAL role | yes | yes | yes | yes (a medication with logs: no, stop it instead) |
| home_admin, own home only | yes | yes (option B) | yes | no |
| caregiver, own home only, not for a resident who has left | yes | no | yes | no |
| home_overseer, own homes only | yes | yes (flag-gated on screen) | yes (never offered on screen in phase 1) | no |
| home_admin / caregiver held only as an ADDITIONAL role | yes (view) | no | no | no |
| placement_agent, accounting_manager alone, it_department, no functional role, legacy care_home_* tokens | no | no | no | no |

A log can only be inserted for an ACTIVE medication (status `active` or NULL). Reads are not limited by home.

## DO NOT TOUCH `canManageSensitiveResidentData` (permissions.js L1654)
`PharmacyCard.jsx` (#1448) gates the pharmacy picker on it, and `src/lib/__tests__/pharmacyGateDrift.test.js` pins it to the SQL function `public.can_manage_sensitive_resident_data()` (migration 20261209044500). That rule includes `it_department` and `home_admin`; the medication rule does not. So the MAR tab must stop using it for medications and keep using it for the pharmacy card. Add NEW predicates beside it; do not edit it.

## 1. `src/lib/permissions.js` (new predicates after `canManageSensitiveResidentData`, ~L1666)
Add, with a drift test (item 6) that reads the migration:
```js
/** SQL twin: public.medication_access_level() = 'edit' (primary OR additional role) - and a platform admin with no functional role. */
export const MAR_EDIT_ROLES = ["executive_director", "app_manager", "home_director", "compliance_manager", "resident_services_coordinator", "office_manager"];
export function canEditMarData(functionalRole, platformRole, additionalRoles = []) { /* any of MAR_EDIT_ROLES held, or (!functionalRole && platformRole === "admin") */ }
export const canDeleteMarRecords = canEditMarData;                       // the same six seats delete
/** Add / edit a medication: the six, plus home_admin (PRIMARY role; own home is decided by the database). */
export function canEditMedications(functionalRole, platformRole, additionalRoles = []) { return canEditMarData(...) || functionalRole === "home_admin"; }
/** Insert a dose log: the six, plus home_admin and caregiver as PRIMARY role. */
export function canLogMar(functionalRole, platformRole, additionalRoles = []) { return canEditMarData(...) || functionalRole === "home_admin" || functionalRole === "caregiver"; }
/** See the MAR tab at all: the six, home_admin / caregiver held in ANY way, home_overseer. Everyone else: the tab is hidden (decision 3, 2026-12-02). */
export function canViewMarTab(functionalRole, platformRole, additionalRoles = []) { /* ... */ }
```
Use the REAL identity (`actualFunctionalRole`, `actualUser?.role`, `actualAdditionalRoles`), as `MARTab.jsx` does today. Legacy tokens are NOT normalised here, but `AuthContext.jsx` (L17-21) folds `care_home_staff` into `caregiver` and `care_home_admin` into `home_admin`, so a legacy login WOULD see the buttons while the database refuses it. An earlier read found no active login holding one (REPORTED); the planned read-only count will re-check it. Decide before shipping whether to normalise the legacy tokens OUT in the predicates.

## 2. `src/components/care/MARTab.jsx` (desktop)
- L5: import the new predicates; keep `canManageSensitiveResidentData` only if still used (it is not, in this file, once the changes below are in; `PharmacyCard` imports it itself).
- L335-341: `canManage` is used for DELETE today and includes `it_department` and `home_admin`. Replace with:
  `const { actualUser, actualFunctionalRole, actualAdditionalRoles } = useAuth();`
  `const canDelete = canDeleteMarRecords(...)`; `const canEditMed = canEditMedications(...) || (isOverseer && canOverseerEditMar())`;
  `const canAddMed = canEditMedications(...) || (isOverseer && canOverseerEditMar())` (today `canAddMed = !isOverseer || ...` (L341) shows "Add medication" to caregivers; the database now refuses it); `const canLog = canLogMar(...)`.
- L202 (`MedicationRow` signature) and L393 / L406 (its two call sites): the prop `canManage` becomes `canDelete` (+ `canLog`). L262-270 (Delete medication) and L304-312 (Delete log) render only when `canDelete`.
- L324-326: the edit dialog is mounted with `{canManage && (<MedicationEditDialog .../>)}`; mount it for `canEditMed` (home_admin edits under option B).
- L252: `MAR_LOG_BUTTONS_ENABLED && canLog && (med.status || "active") === "active"` (NULL counts as active, as in the database and the mobile tab).
- L371-372: `const active = medications.filter(m => (m.status || "active") === "active");` (a NULL-status medication is invisible in both lists today); `discontinued` unchanged.
- L376: `<PharmacyCard residentId={residentId} />` stays as is (its own gate).
- Delete errors: nothing to change. The database raises a plain message (42501, or 23001 when the medication has logs) and `err.message` already reaches the toast (`onError` of both delete mutations, L215-232).

## 3. `src/components/mobile/residents/tabs/MARTab.jsx`
- L161: `MAR_LOG_BUTTONS_ENABLED && !isOverseer` becomes `MAR_LOG_BUTTONS_ENABLED && !isOverseer && canLogMar(...)`; add the import (L9).
- L50 already treats a NULL status as active. The mobile tab has no add, edit or delete. `PharmacyCard` (L10, L91) unchanged.

## 4. Tab visibility (decision 3, 2026-12-02: hide the MAR tab for roles with no access)
- `src/pages/ResidentDetail.jsx` L523 (`<TabsTrigger value="mar">`) and L542-543 (`<TabsContent value="mar">`): render only when `canViewMarTab(...)`; make a `?tab=mar` deep link fall back to the first visible tab (same pattern as the Billing tab: `canSeeBilling`, L118-143).
- `src/pages/MobileResidentDetail.jsx` L32 (tab list), L157-161 (quick "MAR" button) and L202: same predicate.
- `LimitedResidentView.jsx` L123 and `OverseerResidentView.jsx` L233: no change (those seats already have access).

## 5. What stays OFF
`MAR_LOG_BUTTONS_ENABLED` and `OVERSEER_MAR_EDIT_ENABLED` in `src/lib/marPhase.js` stay `false`. The database now ALLOWS the writes behind them; turning the buttons on is the owner's separate decision.

## 6. Tests
- New `src/lib/__tests__/marPermissions.test.js`: the six lists in `permissions.js` equal the arrays in the medication migration (same drift pattern as `medicationRbac.test.js`, which already pins the SQL side and the delete-message labels).
- Update `src/lib/__tests__/marPhase.dom.test.jsx` for the new `canLog` / `canDelete` props.
- A render test per seat for the tab: Delete shown only to the six; Add / Edit shown to the six and home_admin; no Add for caregiver; no MAR tab for placement_agent / accountant / it_department.
- `pharmacyGateDrift.test.js` and `pharmacyCard.dom.test.jsx` must still pass unchanged (they prove `canManageSensitiveResidentData` was not touched).

## 7. Clashes (read 2026-12-09)
- **#1448 (pharmacy, merged):** already in `main`'s `MARTab.jsx` (desktop and mobile). The line numbers above include it. No clash once the list is applied on top of `main`.
- **#1443 / #1446 (Guided visit, merged):** [VERIFIED from the PR file lists] they touch only `src/components/overseer/**`, `src/hooks/useOverseerRules.js`, `src/lib/visitApi.js`, `visitLogic.js`, `overseerOverReason.js`, their tests and `docs/GUIDED_VISIT.md`. None of `MARTab.jsx`, `ResidentDetail.jsx`, `MobileResidentDetail.jsx`, `permissions.js` or `marPhase.js`. No clash.
- **#1362 (draft, medication pharmacy fields):** [VERIFIED] edits `MARTab.jsx` in six hunks (the `emptyMed` default L15, `MedicationFormFields` ~L120, `MedicationEditDialog` ~L154 and ~L169, `MedicationRow` ~L282, and the main component ~L344-350) and `ResidentDetail.jsx` in three (import L52, ~L174, ~L509). Its branch is 2,629 commits behind `main` and was cut before #1448, so it needs a rebase of its own, and the `MedicationRow` and gate hunks overlap the changes in section 2. [INFERRED] Whichever of the two lands second resolves those hunks by hand: apply section 2 AFTER #1362 has rebased, or have #1362 rebase onto this list.
