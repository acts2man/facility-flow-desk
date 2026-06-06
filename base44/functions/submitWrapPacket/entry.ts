/**
 * submitWrapPacket
 *
 * Sends the MC Recuperative Wrap Packet email to MasterCare via Resend.
 *
 * Payload:
 *   resident_id        (string) — required
 *   document_ids       (string[]) — array of 5 ResidentDocument IDs to attach
 *
 * Steps:
 *   1. Load resident, active primary billing profile, facility, payer aliases
 *   2. Resolve wrap_packet_submission_email from MC Long Term PayerAlias dynamically
 *   3. Fetch each document record, download file, base64-encode for attachment
 *   4. Send via Resend with attachments
 *   5. Update resident: wrap_packet_submitted, wrap_packet_submitted_at, wrap_packet_submitted_by
 *   6. Create SystemAlert (info) for RSC
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const FROM_EMAIL = 'Billing@sacseniorcarecrm.com';
const CC_EMAIL   = 'Billing@sacseniorcarecrm.com';

function formatDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { resident_id, recipient_override } = await req.json();
    if (!resident_id) return Response.json({ error: 'resident_id is required' }, { status: 400 });

    const isValidEmail = (s) => typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

    // ── 1. Load resident ────────────────────────────────────────────────────
    const residents = await base44.asServiceRole.entities.Resident.filter({ id: resident_id });
    const resident = residents[0];
    if (!resident) return Response.json({ error: 'Resident not found' }, { status: 404 });
    const residentName = `${resident.first_name || ''} ${resident.last_name || ''}`.trim();

    // ── 2. Read CIN from Resident (single source of truth) ─────────────────
    const cinNumber = resident.medi_cal_cin || '—';

    // ── 3. Load payer aliases — find MC Long Term for submission email ──────
    const payerAliases = await base44.asServiceRole.entities.PayerAlias.list();
    const mcLongTermAlias = payerAliases.find(a =>
      a.canonical?.toLowerCase().includes('long_term') ||
      a.canonical?.toLowerCase().includes('long term') ||
      (a.alias?.toLowerCase().includes('mastercare') && a.alias?.toLowerCase().includes('long'))
    );

    // Recipient resolution: explicit operator override (from the confirmation
    // dialog) wins; otherwise fall back to the MC Long Term alias default.
    // No silent fallback beyond that — if neither resolves we error out.
    const overrideEmail = isValidEmail(recipient_override) ? recipient_override.trim() : null;
    const aliasEmail = mcLongTermAlias?.wrap_packet_submission_email || null;
    const recipientSource = overrideEmail ? 'manual_override' : (aliasEmail ? 'alias_default' : null);
    const toEmail = overrideEmail || aliasEmail;

    if (!toEmail) {
      return Response.json({
        error: 'No recipient email available. Provide recipient_override or configure wrap_packet_submission_email on the MasterCare Long Term PayerAlias.'
      }, { status: 400 });
    }

    // ── 4. Load facility from active assignment ────────────────────────────
    let facility = null;
    const assignments = await base44.asServiceRole.entities.Assignment.filter({ resident_id, status: 'active' });
    const activeAssignment = assignments[0];

    if (activeAssignment?.bed_id) {
      const beds = await base44.asServiceRole.entities.Bed.filter({ id: activeAssignment.bed_id });
      const bed = beds[0];
      if (bed?.room_id) {
        const rooms = await base44.asServiceRole.entities.Room.filter({ id: bed.room_id });
        const room = rooms[0];
        if (room?.facility_id) {
          const facilities = await base44.asServiceRole.entities.Facility.filter({ id: room.facility_id });
          facility = facilities[0] || null;
        }
      }
    }

    // Fallback to assigned_facility_id on resident
    if (!facility && resident.assigned_facility_id) {
      const facilities = await base44.asServiceRole.entities.Facility.filter({ id: resident.assigned_facility_id });
      facility = facilities[0] || null;
    }

    // ── 5. Resolve which ResidentDocuments to attach ────────────────────────
    // Fetch all documents for this resident, then pick:
    //   - The most-recent-by-uploaded_at record per standard wrap-packet type
    //   - Every record with document_type='wrap_packet_other' (the additional/
    //     other documents added either via the wizard's AdditionalDocumentsSection
    //     or via the Wrap Packet card's "Add Other Document" dialog)
    // KEEP IN SYNC with src/lib/wrapPacket.js WRAP_PACKET_DOCS — Deno cannot
    // import from src/, so this list is duplicated. If you change one, change both.
    const STANDARD_TYPES = ['lic_602', 'rate_justification', 'poi_charity_letter', 'mc_scorecard', 'discharge_paperwork'];
    const TYPE_LABELS = {
      lic_602: 'LIC 602A Physician\'s Report',
      rate_justification: 'Rate Justification Letter',
      poi_charity_letter: 'POI or Charity Letter',
      mc_scorecard: 'MC Scorecard',
      discharge_paperwork: 'Discharge Paperwork',
    };

    const allDocs = await base44.asServiceRole.entities.ResidentDocument.filter({ resident_id });

    const standardByType = {};
    for (const d of allDocs) {
      if (!STANDARD_TYPES.includes(d.document_type)) continue;
      const cur = standardByType[d.document_type];
      if (!cur || (d.uploaded_at || '') > (cur.uploaded_at || '')) {
        standardByType[d.document_type] = d;
      }
    }

    const additionalDocs = allDocs.filter(d => d.document_type === 'wrap_packet_other' && !!d.file_url);

    const docsToAttach = [];
    const missingTypes = [];
    for (const t of STANDARD_TYPES) {
      const d = standardByType[t];
      if (d?.file_url) docsToAttach.push(d);
      else missingTypes.push(t);
    }
    docsToAttach.push(...additionalDocs);

    // ── 6. Download + base64-encode each attachment ────────────────────────
    const attachments = [];
    const attachedSummary = [];
    for (const doc of docsToAttach) {
      const fileResp = await fetch(doc.file_url);
      if (!fileResp.ok) {
        console.warn(`[submitWrapPacket] Could not fetch file for doc ${doc.id}: ${fileResp.status}`);
        continue;
      }
      const buffer = await fileResp.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const base64 = btoa(binary);

      const filename = doc.document_name?.toLowerCase().endsWith('.pdf')
        ? doc.document_name
        : `${doc.document_name || doc.document_type}.pdf`;

      attachments.push({
        filename,
        content: base64,
        type: 'application/pdf',
        disposition: 'attachment',
      });
      attachedSummary.push({
        document_type: doc.document_type,
        document_name: doc.document_name,
        is_additional: doc.document_type === 'wrap_packet_other',
      });
    }

    if (missingTypes.length > 0) {
      console.warn(`[submitWrapPacket] Missing standard wrap-packet docs for resident ${resident_id}: ${missingTypes.join(', ')}`);
    }

    // ── 7. Compose email body ───────────────────────────────────────────────
    const additionalLines = additionalDocs.length > 0
      ? `\nOther Documents Attached:\n${additionalDocs.map(d => `  • ${d.document_name}`).join('\n')}\n`
      : '';
    const missingLines = missingTypes.length > 0
      ? `\nNOTE: The following standard wrap-packet documents were NOT available and are not attached:\n${missingTypes.map(t => `  • ${TYPE_LABELS[t] || t}`).join('\n')}\n`
      : '';

    const emailBody = `Hello,

The wrap packet for ${residentName} is attached.

Medi-Cal / CIN Number: ${cinNumber}
Date of Birth: ${formatDate(resident.date_of_birth)}
Move-In Date: ${formatDate(resident.move_in_date)}
Facility: ${facility?.name || '—'}
Address: ${facility?.address || '—'}
Phone: ${facility?.phone || facility?.facility_phone || '—'}
License Number: ${facility?.care_home_license_number || '—'}
${additionalLines}${missingLines}
Please send all communications for this resident to: ${CC_EMAIL}

Thank you,
Sacramento Senior Care`;

    // ── 7. Send via Resend ──────────────────────────────────────────────────
    const resendApiKey = Deno.env.get('RESEND_API_KEY');
    const testMode = Deno.env.get('TEST_MODE') === 'true';
    const testEmailOverride = Deno.env.get('TEST_EMAIL_OVERRIDE');

    const effectiveTo = testMode && testEmailOverride ? testEmailOverride : toEmail;
    const effectiveCc = testMode ? [] : [CC_EMAIL];

    const resendPayload = {
      from: `Sacramento Senior Care <${FROM_EMAIL}>`,
      to: [effectiveTo],
      cc: effectiveCc,
      subject: `Wrap Packet: ${residentName}`,
      text: emailBody,
      attachments: attachments.length > 0 ? attachments : undefined,
    };

    const resendResp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(resendPayload),
    });

    if (!resendResp.ok) {
      const errBody = await resendResp.text();
      console.error('[submitWrapPacket] Resend error:', errBody);
      return Response.json({ error: `Email send failed: ${errBody}` }, { status: 502 });
    }

    const resendResult = await resendResp.json();
    console.log('[submitWrapPacket] Email sent:', resendResult.id);

    // ── 8. Update resident fields ───────────────────────────────────────────
    const now = new Date().toISOString();
    const submittedBy = user.full_name || user.email;

    await base44.asServiceRole.entities.Resident.update(resident_id, {
      wrap_packet_submitted: true,
      wrap_packet_submitted_at: now,
      wrap_packet_submitted_by: submittedBy,
    });

    // ── 9. Fire SystemAlert (info) ──────────────────────────────────────────
    await base44.asServiceRole.entities.SystemAlert.create({
      alert_domain: 'placement',
      alert_type: 'wrap_packet_submitted',
      severity: 'info',
      resident_id,
      facility_id: facility?.id || resident.assigned_facility_id || null,
      triggered_at: now,
      triggered_by_action: 'wrap_packet_submit',
      grace_period_minutes: 0,
      title: `Wrap Packet submitted — ${residentName}`,
      description: `Wrap packet sent to MasterCare on ${formatDate(now)} by ${submittedBy}.`,
      action_url: `/residents/${resident_id}?tab=billing`,
      context_key: resident_id,
      assigned_role: 'resident_services_coordinator',
      resolved_at: now,
      resolved_by: 'auto',
    });

    // ── 10. BillingAuditLog ────────────────────────────────────────────────
    // BillingAuditLog.entity_type is a closed enum; using 'BillingProfile' as
    // the closest fit since a wrap packet is tied to the MC Recuperative
    // billing context. Recipient + source + doc count captured in
    // field_changes for forensic search.
    try {
      const docIds = docsToAttach.map(d => d.id);
      await base44.asServiceRole.entities.BillingAuditLog.create({
        resident_id,
        entity_type: 'BillingProfile',
        entity_id: resident_id,
        action: 'created',
        performed_by: user.email || user.full_name || 'system',
        performed_at: now,
        notes: `Wrap packet submitted. Recipient: ${effectiveTo}. Override: ${overrideEmail ? 'true' : 'false'}. Documents attached: ${attachments.length}.`,
        field_changes: JSON.stringify({
          event: 'wrap_packet_email_sent',
          recipient: effectiveTo,
          recipient_source: testMode && testEmailOverride ? 'test_mode_override' : recipientSource,
          recipient_override_supplied: !!overrideEmail,
          test_mode: testMode === true,
          resident_id,
          document_count: attachments.length,
          document_ids: docIds,
          missing_standard_types: missingTypes,
          email_id: resendResult.id,
        }),
      });
    } catch (auditErr) {
      console.warn('[submitWrapPacket] BillingAuditLog write failed:', auditErr.message);
    }

    return Response.json({
      success: true,
      email_id: resendResult.id,
      sent_to: effectiveTo,
      recipient_source: testMode && testEmailOverride ? 'test_mode_override' : recipientSource,
      attachments_count: attachments.length,
      attached: attachedSummary,
      missing_standard_types: missingTypes,
      submitted_by: submittedBy,
      submitted_at: now,
    });

  } catch (error) {
    console.error('[submitWrapPacket] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});