import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { suggestCaseContact, applyContactSuggestion, notesWithContactDetails } from "../collectionsContact.js";
import { editablePromise } from "../ptpStatus.js";
import { isAttemptEffort, OUTCOME_LABELS } from "../collectorReport.js";
import { isNoteEffort, hasQualifyingRecoveryEffort } from "../collectionsReview.js";

const MIGRATION = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261216222000_collections_notes_in_history.sql"), "utf8");

describe("Billing - Collections notes in collections history", () => {
  it("a note effort is history, not an attempt (client twin of collection_effort_is_attempt)", () => {
    expect(isAttemptEffort({ outcome: "note", contact_method: "other" })).toBe(false);
    expect(isAttemptEffort({ outcome: "no_answer", contact_method: "phone" })).toBe(true);
    expect(MIGRATION).toMatch(/coalesce\(p_outcome,''\) <> 'note'/);
    expect(OUTCOME_LABELS.note).toBe("Collections note");
  });
  it("the follow-up trigger returns before touching the case for a note", () => {
    expect(MIGRATION).toMatch(/or coalesce\(new\.outcome, ''\) = 'note' then\s+return new;/);
  });
  it("the history copy runs only for billing_collections notes and never blocks the note", () => {
    expect(MIGRATION).toMatch(/new\.note_type is distinct from 'billing_collections'/);
    expect(MIGRATION).toMatch(/exception when others then\s+raise warning/);
    expect(MIGRATION).toMatch(/revoke all on function public\.resident_note_to_collections_history\(\) from public, anon, authenticated/);
  });
  it("a note never counts as a recovery effort", () => {
    const e = [{ outcome: "note", contact_date: "2026-12-10" }];
    expect(isNoteEffort(e[0])).toBe(true);
    expect(hasQualifyingRecoveryEffort(e, "2026-12-12", "2026-11-12")).toBe(false);
    expect(hasQualifyingRecoveryEffort([{ outcome: "no_answer", contact_date: "2026-12-10" }], "2026-12-12", "2026-11-12")).toBe(true);
  });
});

describe("promise history", () => {
  it("only a pending promise may be overwritten", () => {
    expect(editablePromise([{ id: 1, status: "broken" }, { id: 2, status: "kept" }])).toBeNull();
    expect(editablePromise([{ id: 1, status: "broken" }, { id: 2, status: "pending" }])?.id).toBe(2);
    expect(editablePromise([{ id: 3, status: "recorded" }])).toBeNull();
    expect(editablePromise(undefined)).toBeNull();
  });
});

describe("Log Contact prefill", () => {
  const PP = "pp", MC = "mc";
  it("uses the active billing profile for this payer first", () => {
    const s = suggestCaseContact({
      payerAliasId: PP,
      profiles: [
        { payer_alias_id: MC, status: "active", billing_contact_name: "MasterCare billing" },
        { payer_alias_id: PP, status: "ended", billing_contact_name: "Old" },
        { payer_alias_id: PP, status: "active", billing_contact_name: " Daughter ", billing_contact_phone: "916-555-0100" },
      ],
      resident: { responsible_party_name: "RP" },
    });
    expect(s).toEqual({ name: "Daughter", phone: "916-555-0100", email: "", source: "billing_profile" });
  });
  it("falls back to payer name/email, then the responsible party", () => {
    expect(suggestCaseContact({ payerAliasId: PP, profiles: [{ payer_alias_id: PP, status: "active", payer_name: "Son", payer_email: "s@x.test" }] }))
      .toMatchObject({ name: "Son", email: "s@x.test" });
    expect(suggestCaseContact({ payerAliasId: PP, profiles: [], resident: { responsible_party_name: "RP", responsible_party_phone: "1" } }))
      .toMatchObject({ name: "RP", phone: "1", source: "responsible_party" });
    expect(suggestCaseContact({ payerAliasId: PP, profiles: [{ payer_alias_id: PP, status: "active", is_soft_deleted: true, billing_contact_name: "X" }] })).toBeNull();
  });
  it("fills only empty boxes", () => {
    const f = applyContactSuggestion({ contact_name: "Typed", contact_phone: "", contact_email: "" }, { name: "N", phone: "P", email: "E" });
    expect(f).toMatchObject({ contact_name: "Typed", contact_phone: "P", contact_email: "E" });
    expect(applyContactSuggestion({ a: 1 }, null)).toEqual({ a: 1 });
  });
  it("keeps the phone and email in the notes", () => {
    expect(notesWithContactDetails("Will pay Friday", { relationship: "Daughter", phone: "916", email: "" }))
      .toBe("Will pay Friday\nContact: Daughter · 916");
    expect(notesWithContactDetails("", { relationship: "Billing Contact", phone: "", email: "" })).toBe("");
    expect(notesWithContactDetails("", { phone: "", email: "a@b.test" })).toBe("Contact: a@b.test");
  });
});
