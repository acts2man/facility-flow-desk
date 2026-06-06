# RSC First-30-Days Checklist (Spec)

**Purpose:** This is the spec for the RSC Verification panel — a per-resident checklist the Resident Services Coordinator must complete within the first 30 days after activation. Mirrors the existing accounting verification panel pattern, but per-payer with new-vs-existing-import bypass rules.

**Status:** Spec only. The full per-payer checklist UI panel is not yet built. Some individual items (wrap packet, PCP, LIC expirations, billing contact, insurance) already exist as code in scattered places. This document is the consolidated source of truth for what the panel should encode.

**Design principles:**
- Base + payer-specific additions, not one monolithic list.
- New residents = strict requirements. Existing-resident imports = bypass-able with a "no record on file" path where the prior management's documentation is genuinely unrecoverable.
- Configurable, not hardcoded: as payer aliases and processes evolve (recoup is sunsetting; pre-resident wrap is coming), checklist items should be data, not code rewrites.
- Every "required" item must have an honest clearing path. Bypass options must record WHY (e.g. "no record on file", "transportation arranged outside CRM").

## ALWAYS — every resident, every payer
1. **Admissions Agreement + Addendum + House Rules** — RSC uploads. New = required. Existing import = upload if available, else bypass with "no record on file."
2. **Insurance entered** — required for everyone, even if partial data.
3. **Medi-Cal / CIN number** — required for MC payers; optional for existing-resident imports (already wired in the activation wizard).
4. **SSN on file** — attempt; reminder to obtain, but NOT blocking. Not always available, especially for legacy residents.
5. **Billing contact verified** — RSC confirms with placement: self-responsible? has income/CEPS? etc.
6. **Billing / program onboarding conversation** — explain to resident/RP how their billing works.
7. **Payee service / autopay** — if not set in wizard, RSC discusses CEPS/payee options or autopay.
8. **LIC 602 expiration date documented** — plus LIC 603 + LIC 625 if available.

## NEW residents only
9. **PCP / first appointment scheduled + transportation arranged** — existing system alert. Must allow bypass: mark complete without an appointment date if it can't be scheduled, or if transportation is handled by family/outside service.
10. **CEPS check** — confirm payee service exists; if not, attempt to convert to CEPS payee service. Can be done during the onboarding conversation (#6).

## RECUPERATIVE adds
11. **Onboarding / Stay-Leave conversation** within week 1 — explain day-91 private-pay (90% of income) kicks in; decide stay vs. leave.
12. **If Stay → negotiate MC LT rate** if they cannot pay full; document deviation in the system.
13. **If Leave → issue 30-day notice** so they're ready to move out at end of recuperative.
14. **Wrap packet submitted to MasterCare** — within 5 days of move-in. New recup = required. Existing recup = upload recently-submitted docs.

## MC LONG-TERM adds
15. **Authorization dates entered** — when the approved SBA is received after wrapping.
16. **Wrap packet** — existing imports may not have the old one; bypass via "Mark Resolved — No Record on File."

## KAISER / SUTTER adds
17. **Verify transition plan + follow up on wrap/conversion** to a long-term program (ILS or MC LT). Tracked by kaiser_sutter_conversion_overdue alert (Day-30/60/90/120/150/180 escalation, resolves when resident lands on any billable alias except Charity / lone Private Pay Resident's Portion).

## Out of scope for RSC
- **In-person assessment** — owned by PLACEMENT, completed during the lead phase BEFORE the resident becomes a resident. Not an RSC task. Listed here only so it's not forgotten when placement goes live and the pipeline gate is enforced.

## Bypass rules (cross-cutting)
- "New resident" = required, no bypass.
- "Existing-resident import" = upload if available; if genuinely no record, mark resolved with a truthful audit trail (resolved_by + resolved_at + reason tag). Do NOT use "submitted" as a bypass — that falsifies the compliance record.
- Bypass should be honest: distinguish "submitted" (real action) from "no record on file" (acknowledged unavailability). Both clear the alert; only one claims a submission.

## Related existing code (reference for the panel build)
- Activation score: base44/_shared/computeActivationScore.ts (current 4-component score: billing 35, auth 25, wrap packet 25, billing contact 15)
- Wrap packet UI: src/components/billing/WrapPacketSection.jsx (three clearing buttons: Submit, external-ack, no-record)
- Wrap packet alerts: syncSystemHealthAlerts.ts (Recup 3-day/5-day move-in countdown; MC LT presence flag mc_lt_wrap_packet_missing)
- Conversion tracker: runBillingAlertSweep.ts (sba_conversion_overdue for Recup→MC LT; kaiser_sutter_conversion_overdue for Kaiser/Sutter→billable)
- Existing accounting verification panel pattern: see RSC Verification Required alert (accountant_verify_new_resident_billing / rsc_verify_new_resident_setup)
- Payer canonical constants: src/lib/payerCanonical.js
- Wrap-packet applicability: src/lib/wrapPacket.js (isMCWrapPacketResident)

## Future configurability note
The intent is that checklist items become DATA, not code. Each item should eventually have attributes like:
- applies_to_payers (list of payer canonical strings, or "all")
- required_for_new (bool)
- bypass_allowed_for_existing (bool)
- owning_role (rsc / placement / accounting)
- clearing_paths (e.g. ["submit", "external_ack", "no_record"])

When this evolves into a configurable engine, adding a new payer alias or task becomes data entry rather than a code deploy.
