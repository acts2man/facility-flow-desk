import React, { useEffect, useMemo, useRef } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { todayLA } from "@/lib/dateLA";
import { formatFacilityDisplayName } from "@/lib/facilityNames";
import { codeStatusLabel } from "@/lib/codeStatus";
import { logFaceSheetGenerated } from "@/lib/faceSheetAudit";
import { formatPlainDate, calcAgePlain, policyDisplayName, faceSheetContactRows } from "@/lib/faceSheetFormat";
import { getResidentStatus } from "@/lib/residentStatus";
import { useAuth } from "@/lib/AuthContext";
import { useFacilityAccess } from "@/lib/facilityAccess";
import { isOverseerResidentViewer, OVERSEER_DENIED_TEXT } from "@/lib/overseerResident";
import { limitedResidentAccess } from "@/lib/limitedResidentView";
import SignedImage from "@/components/ui/SignedImage";

/**
 * Resident Face Sheet — one-page printable PHI summary used for internal
 * placement referrals and insurance submissions.
 *
 * Read-only. Nothing on this page writes to a resident, billing, or insurance
 * record; the ONLY write is the append-only `face_sheet_generated` audit row.
 *
 * ── Rendering contract (this document leaves the building) ──────────────────
 *  • Every empty field prints the literal "Not on file" in muted grey. A blank
 *    space would let a receiving facility mistake "skipped" for "no data".
 *  • ALLERGIES is the one exception: empty prints "NOT DOCUMENTED" in the
 *    warning color. Never "None", never "Not on file" — an unpopulated column
 *    must never read as "this resident has no allergies".
 *  • Facility name is the CLEAN name. The "#NN" home-number prefix is an
 *    internal UI label and must never reach an insurer (CLAUDE.md §3.8).
 *  • Dates are `date` columns — plain calendar dates. They are formatted from
 *    their literal Y-M-D parts and deliberately never run through a timezone
 *    conversion or an endsWith("Z")/includes("+") normalizer.
 */

/**
 * Humanise a snake_case enum for print ("in_house" → "In House"). Raw enum
 * values are internal jargon; this document is read by outside facilities and
 * insurers. Only used for free-form display fields (gender, placement type,
 * relationship) — resident status goes through the canonical RESIDENT_STATUSES
 * labels, and code_status through codeStatusLabel().
 */
function humanize(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  return raw.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

/** Timestamp of generation, rendered in Pacific time for the footer. */
function generatedStampPT() {
  return `${new Date().toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })} PT`;
}

const Missing = () => <span className="fs-missing">Not on file</span>;

function Field({ label, value, className = "" }) {
  const hasValue = value !== null && value !== undefined && String(value).trim() !== "";
  return (
    <div className={`fs-field ${className}`}>
      <p className="fs-label">{label}</p>
      <p className="fs-value">{hasValue ? value : <Missing />}</p>
    </div>
  );
}

function Section({ number, title, children, className = "" }) {
  return (
    <section className={`fs-section ${className}`}>
      <h2 className="fs-section-title">
        <span className="fs-section-num">{number}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

export default function ResidentFaceSheet() {
  const { residentId } = useParams();
  const generatedOn = todayLA();

  const { data: resident, isLoading, isError } = useQuery({
    queryKey: ["face-sheet", "resident", residentId],
    queryFn: () => base44.entities.Resident.filter({ id: residentId }).then(r => r[0] || null),
    enabled: !!residentId,
  });

  // Placement chain. Assignment is the source of truth for a resident's bed /
  // room / facility (CLAUDE.md §3.1) — the denormalized resident.assigned_*
  // columns are a convenience copy and are used ONLY as a fallback when there
  // is no active assignment (e.g. a resident not yet placed). Getting this
  // backwards would print a stale facility on a document sent to an insurer.
  const { data: placement } = useQuery({
    queryKey: ["face-sheet", "placement", residentId],
    enabled: !!resident,
    queryFn: async () => {
      const assignments = await base44.entities.Assignment
        .filter({ resident_id: residentId })
        .catch(() => []);
      const active = (assignments || []).find(a => a.status === "active") || null;

      const bedId = active?.bed_id || resident.assigned_bed_id || null;
      const bed = bedId
        ? (await base44.entities.Bed.filter({ id: bedId }).catch(() => []))[0] || null
        : null;

      const roomId = bed?.room_id || resident.assigned_room_id || null;
      const room = roomId
        ? (await base44.entities.Room.filter({ id: roomId }).catch(() => []))[0] || null
        : null;

      const facilityId = room?.facility_id || resident.assigned_facility_id || null;
      const facility = facilityId
        ? (await base44.entities.Facility.filter({ id: facilityId }).catch(() => []))[0] || null
        : null;

      // LLC joins on the canonical LLC.llc_id code carried by the facility —
      // never on Resident.llc_id (a denormalized copy, CLAUDE.md §3.3).
      const llc = facility?.llc_id
        ? (await base44.entities.LLC.filter({ llc_id: facility.llc_id }).catch(() => []))[0] || null
        : null;

      return { assignment: active, bed, room, facility, llc };
    },
  });

  const { data: healthFlags = [] } = useQuery({
    queryKey: ["face-sheet", "health-flags", residentId],
    queryFn: () => base44.entities.ResidentHealthFlag.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const { data: allPolicies = [] } = useQuery({
    queryKey: ["face-sheet", "insurance", residentId],
    queryFn: () => base44.entities.InsurancePolicy.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const { data: residentContacts = [] } = useQuery({
    queryKey: ["face-sheet", "contacts", residentId],
    queryFn: () => base44.entities.ResidentContact.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  // Printed fields only — contact notes are never put on the face sheet.
  const contactRows = useMemo(() => faceSheetContactRows(residentContacts), [residentContacts]);

  // Drop inactive coverage, primary first. Nothing here reads ssn_encrypted.
  const policies = useMemo(
    () => (allPolicies || [])
      .filter(p => p?.status !== "inactive")
      .sort((a, b) => (b?.is_primary === true ? 1 : 0) - (a?.is_primary === true ? 1 : 0)),
    [allPolicies],
  );

  // Administrator Overseer: the face sheet opens only for a resident active in one of her own homes. Every other seat is
  // unaffected (overseerPending / overseerDenied are false for them).
  const { functionalRole } = useAuth();
  const { allowedFacilityIds, isReady: facilityAccessReady } = useFacilityAccess();
  const isOverseer = isOverseerResidentViewer(functionalRole);
  const overseerPending = isOverseer && (!facilityAccessReady || !placement);
  const overseerAccess = isOverseer && !overseerPending
    ? limitedResidentAccess({
        functionalRole: "home_overseer",
        resident,
        homeId: placement?.assignment ? placement?.facility?.id || null : null,
        allowedFacilityIds,
      })
    : { ok: true };
  const overseerDenied = isOverseer && !overseerPending && !overseerAccess.ok;

  // One audit row per generation. The ref keeps a re-render (or a background
  // refetch) from logging the same view twice.
  const audited = useRef(null);
  useEffect(() => {
    if (!resident?.id) return;
    if (overseerPending || overseerDenied) return;
    if (audited.current === resident.id) return;
    audited.current = resident.id;
    logFaceSheetGenerated({ residentId: resident.id });
  }, [resident?.id, overseerPending, overseerDenied]);

  if (isLoading) {
    return <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }
  if (isError || !resident) {
    return <div className="text-center py-16 text-muted-foreground">Resident not found.</div>;
  }

  if (overseerPending) {
    return <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }
  if (overseerDenied) {
    return <div className="text-center py-16 text-muted-foreground">{OVERSEER_DENIED_TEXT[overseerAccess.reason]}</div>;
  }

  const facility = placement?.facility || null;
  const room = placement?.room || null;
  const bed = placement?.bed || null;
  const llc = placement?.llc || null;

  const facilityName = formatFacilityDisplayName(facility?.display_name || facility?.name) || null;
  const facilityPhone = facility?.phone || facility?.facility_phone || null;
  const fullName = [resident.first_name, resident.middle_name, resident.last_name]
    .filter(Boolean).join(" ").trim() || null;
  const age = calcAgePlain(resident.date_of_birth, generatedOn);
  // "other" is a placeholder value, not a relationship — the free-text
  // description column carries the real answer.
  const relationship = resident.responsible_party_relationship === "other"
    ? resident.responsible_party_relationship_other
    : humanize(resident.responsible_party_relationship);
  const allergies = (resident.allergies || "").trim();

  return (
    <>
      <style>{`
        /* ── Screen ──────────────────────────────────────────────────────── */
        #face-sheet-root {
          background: #fff;
          color: #111;
          max-width: 8.5in;
          margin: 0 auto;
          padding: 0.35in;
          border: 1px solid #e5e7eb;
          font-size: 11px;
          line-height: 1.35;
        }
        #face-sheet-root .fs-header {
          display: flex; justify-content: space-between; align-items: flex-start;
          gap: 16px; border-bottom: 2px solid #111; padding-bottom: 8px;
        }
        #face-sheet-root .fs-org { font-size: 15px; font-weight: 800; letter-spacing: .01em; }
        #face-sheet-root .fs-org-line { color: #374151; }
        #face-sheet-root .fs-doc-title { font-size: 17px; font-weight: 800; letter-spacing: .08em; text-align: right; }
        #face-sheet-root .fs-section { margin-top: 9px; break-inside: avoid; }
        #face-sheet-root .fs-section-title {
          display: flex; align-items: center; gap: 6px;
          font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: .09em;
          color: #111; border-bottom: 1px solid #9ca3af; padding-bottom: 2px; margin-bottom: 5px;
        }
        #face-sheet-root .fs-section-num {
          display: inline-flex; align-items: center; justify-content: center;
          width: 13px; height: 13px; border-radius: 999px;
          background: #111; color: #fff; font-size: 8px; font-weight: 700;
        }
        #face-sheet-root .fs-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px 14px; }
        #face-sheet-root .fs-grid-2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 5px 14px; }
        #face-sheet-root .fs-span-2 { grid-column: span 2; }
        #face-sheet-root .fs-span-4 { grid-column: 1 / -1; }
        @media screen and (max-width: 767px) {
          #face-sheet-root .fs-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          #face-sheet-root .fs-grid-2 { grid-template-columns: minmax(0, 1fr); }
          #face-sheet-root .fs-span-2 { grid-column: 1 / -1; }
          #face-sheet-root .fs-value { overflow-wrap: anywhere; }
        }
        #face-sheet-root .fs-label {
          font-size: 8px; text-transform: uppercase; letter-spacing: .06em;
          color: #6b7280; font-weight: 700;
        }
        #face-sheet-root .fs-value { font-size: 11px; font-weight: 600; color: #111; white-space: pre-wrap; }
        #face-sheet-root .fs-missing { color: #9ca3af; font-weight: 400; font-style: italic; }
        #face-sheet-root .fs-photo {
          width: 74px; height: 74px; object-fit: cover;
          border: 1px solid #d1d5db; border-radius: 4px;
        }
        #face-sheet-root .fs-allergy-box {
          border: 2px solid #b45309; background: #fef3c7; border-radius: 4px;
          padding: 5px 8px; margin: 5px 0;
        }
        #face-sheet-root .fs-allergy-label {
          font-size: 9px; font-weight: 800; letter-spacing: .1em;
          text-transform: uppercase; color: #92400e;
        }
        #face-sheet-root .fs-allergy-value {
          font-size: 13px; font-weight: 800; color: #7c2d12; white-space: pre-wrap;
        }
        #face-sheet-root .fs-allergy-none { font-size: 13px; font-weight: 800; color: #b45309; letter-spacing: .05em; }
        #face-sheet-root .fs-pill {
          display: inline-block; border: 1px solid #b45309; background: #fef3c7; color: #7c2d12;
          border-radius: 999px; padding: 0 7px; font-size: 9px; font-weight: 700; margin: 0 4px 3px 0;
        }
        #face-sheet-root table.fs-table { width: 100%; border-collapse: collapse; margin-top: 2px; }
        #face-sheet-root table.fs-table th {
          text-align: left; font-size: 8px; text-transform: uppercase; letter-spacing: .05em;
          color: #374151; border-bottom: 1px solid #9ca3af; padding: 2px 4px;
        }
        #face-sheet-root table.fs-table td {
          font-size: 10px; padding: 2px 4px; border-bottom: 1px solid #e5e7eb; vertical-align: top;
        }
        #face-sheet-root .fs-footer {
          margin-top: 10px; border-top: 2px solid #111; padding-top: 6px;
          display: flex; justify-content: space-between; align-items: flex-end; gap: 16px;
        }
        #face-sheet-root .fs-confidential {
          font-size: 9px; font-weight: 700; color: #7f1d1d; text-transform: uppercase; letter-spacing: .03em;
        }

        /* ── Print: US Letter, single page, no app chrome ────────────────── */
        @page { size: letter portrait; margin: 0.4in; }
        @media print {
          html, body { background: #fff !important; }
          body * { visibility: hidden !important; }
          #face-sheet-root, #face-sheet-root * { visibility: visible !important; }
          #face-sheet-root {
            position: absolute; left: 0; top: 0;
            width: 100%; max-width: none;
            margin: 0; padding: 0; border: 0;
            font-size: 9.5px; line-height: 1.25;
            -webkit-print-color-adjust: exact; print-color-adjust: exact;
          }
          /* Buttons, nav, sidebar and every other control are hidden by the
             visibility rule above; .fs-no-print also removes them from flow. */
          .fs-no-print { display: none !important; }
          #face-sheet-root .fs-section { margin-top: 7px; }
          #face-sheet-root .fs-value { font-size: 9.5px; }
          #face-sheet-root table.fs-table td { font-size: 9px; }
        }
      `}</style>

      <div className="fs-no-print mb-4 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-foreground">Resident Face Sheet</h1>
          <p className="text-xs text-muted-foreground">
            Printable one-page summary. Contains protected health information.
          </p>
        </div>
        <Button size="sm" onClick={() => window.print()}>
          <Printer className="w-3.5 h-3.5 mr-1.5" />Print / Save as PDF
        </Button>
      </div>

      <div id="face-sheet-root">
        {/* ── Header ─────────────────────────────────────────────────────── */}
        <div className="fs-header">
          <div>
            {/* Clean facility name only — the "#NN" prefix is internal and must
                never appear on a document sent to an insurer. */}
            <p className="fs-org">{facilityName || <Missing />}</p>
            <p className="fs-org-line">{facility?.address || <Missing />}</p>
            <p className="fs-org-line">
              Phone: {facilityPhone || <Missing />}
              {"  ·  "}
              RCFE License #: {facility?.care_home_license_number || <Missing />}
            </p>
            <p className="fs-org-line">Operating LLC: {llc?.name || <Missing />}</p>
          </div>
          <div>
            <p className="fs-doc-title">FACE SHEET</p>
            <p className="fs-org-line" style={{ textAlign: "right" }}>
              Generated {formatPlainDate(generatedOn)}
            </p>
          </div>
        </div>

        {/* ── 1. Resident ────────────────────────────────────────────────── */}
        <Section number="1" title="Resident">
          <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
            {resident.profile_image_url && (
              <SignedImage src={resident.profile_image_url} alt="" className="fs-photo" />
            )}
            <div className="fs-grid" style={{ flex: 1 }}>
              <Field label="Full Name" value={fullName} className="fs-span-2" />
              <Field label="Date of Birth" value={formatPlainDate(resident.date_of_birth)} />
              <Field label="Age" value={age === null ? null : `${age}`} />
              <Field label="Gender" value={humanize(resident.gender)} />
              <Field
                label="Resident Status"
                value={resident.status ? getResidentStatus(resident.status).label : null}
              />
            </div>
          </div>
        </Section>

        {/* ── 2. Placement ───────────────────────────────────────────────── */}
        <Section number="2" title="Placement">
          <div className="fs-grid">
            <Field label="Facility" value={facilityName} className="fs-span-2" />
            <Field label="Room" value={room?.room_number} />
            <Field label="Bed" value={bed?.bed_label} />
            <Field label="Move-In Date" value={formatPlainDate(resident.move_in_date)} />
            <Field label="Placement Type" value={humanize(resident.placement_type)} />
          </div>
        </Section>

        {/* ── 3. Clinical ────────────────────────────────────────────────── */}
        <Section number="3" title="Clinical">
          <div className="fs-grid">
            <Field label="Primary Diagnosis" value={resident.primary_diagnosis} className="fs-span-2" />
            <Field label="Code Status" value={codeStatusLabel(resident.code_status)} className="fs-span-2" />
          </div>

          {/* Allergies — safety-critical. An unpopulated column reads
              "NOT DOCUMENTED", never "None" and never "Not on file". */}
          <div className="fs-allergy-box">
            <p className="fs-allergy-label">⚠ Allergies</p>
            {allergies
              ? <p className="fs-allergy-value">{allergies}</p>
              : <p className="fs-allergy-none">NOT DOCUMENTED</p>}
          </div>

          <div className="fs-field">
            <p className="fs-label">Health Flags</p>
            {healthFlags.length > 0 ? (
              <div>
                {healthFlags.map(flag => (
                  <span key={flag.id} className="fs-pill">
                    {flag.health_flag_name || flag.health_flag_id}
                  </span>
                ))}
              </div>
            ) : (
              <p className="fs-value"><Missing /></p>
            )}
          </div>

          <Field label="Health Summary" value={resident.health_summary} />
        </Section>

        {/* ── 4. Insurance / Coverage ────────────────────────────────────── */}
        <Section number="4" title="Insurance / Coverage">
          <Field label="Medi-Cal CIN" value={resident.medi_cal_cin} />
          <table className="fs-table">
            <thead>
              <tr>
                <th style={{ width: "30%" }}>Policy Name</th>
                <th>Policy #</th>
                <th>Case #</th>
                <th>Effective</th>
                <th>Expires</th>
                <th style={{ width: "9%" }}>Primary</th>
              </tr>
            </thead>
            <tbody>
              {policies.length === 0 ? (
                <tr><td colSpan={6}><Missing /></td></tr>
              ) : (
                policies.map(p => (
                  <tr key={p.id}>
                    <td>{policyDisplayName(p) || <Missing />}</td>
                    <td>{p.policy_number || <Missing />}</td>
                    <td>{p.case_number || <Missing />}</td>
                    <td>{formatPlainDate(p.insurance_start_date) || <Missing />}</td>
                    <td>{formatPlainDate(p.insurance_expiration_date) || <Missing />}</td>
                    <td>{p.is_primary === true ? "Yes" : "No"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </Section>

        {/* ── 5. Physician ───────────────────────────────────────────────── */}
        <Section number="5" title="Physician">
          <div className="fs-grid-2">
            <Field label="PCP Name" value={resident.current_pcp_name} />
            <Field label="PCP Phone" value={resident.current_pcp_phone} />
          </div>
        </Section>

        {/* ── 6. Responsible Party ───────────────────────────────────────── */}
        <Section number="6" title="Responsible Party">
          <div className="fs-grid">
            <Field label="Name" value={resident.responsible_party_name} />
            <Field label="Relationship" value={relationship} />
            <Field label="Phone" value={resident.responsible_party_phone} />
            <Field label="Email" value={resident.responsible_party_email} />
          </div>
        </Section>

        {/* ── 7. Additional Contacts ─────────────────────────────────────── */}
        <Section number="7" title="Additional Contacts">
          <table className="fs-table">
            <thead>
              <tr>
                <th style={{ width: "24%" }}>Name</th>
                <th>Relationship</th>
                <th>Type</th>
                <th>Phone</th>
                <th>Email</th>
              </tr>
            </thead>
            <tbody>
              {contactRows.length === 0 ? (
                <tr><td colSpan={5}><Missing /></td></tr>
              ) : (
                contactRows.map(c => (
                  <tr key={c.id}>
                    <td>{c.name || <Missing />}</td>
                    <td>{c.relationship || <Missing />}</td>
                    <td>{c.type || <Missing />}</td>
                    <td>{c.phone || <Missing />}</td>
                    <td>{c.email || <Missing />}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </Section>

        {/* ── Footer ─────────────────────────────────────────────────────── */}
        <div className="fs-footer">
          <div>
            <p className="fs-label">Facility Administrator</p>
            <p className="fs-value">
              {facility?.administrator_name || <Missing />}
              {"  ·  "}
              {/* Facility phone, from the SAME `facilityPhone` the header prints,
                  so header and footer can never disagree. The administrator's
                  own contact (facility.administrator_contact) is deliberately
                  not printed and is never a fallback. */}
              {facilityPhone
                ? `Facility phone: ${facilityPhone}`
                : <span className="fs-missing">Facility phone not on file</span>}
            </p>
            <p className="fs-confidential" style={{ marginTop: 4 }}>
              CONFIDENTIAL — This document contains protected health information.
              Unauthorized disclosure is prohibited.
            </p>
          </div>
          <p className="fs-org-line" style={{ whiteSpace: "nowrap", fontSize: 9 }}>
            Generated {generatedStampPT()}
          </p>
        </div>
      </div>
    </>
  );
}
