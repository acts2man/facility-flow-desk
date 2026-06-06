/**
 * updateLLCDetails
 *
 * Updates legal_name, dba_name, ein, or license_number on LLC record.
 * On each change: creates LLCAuditLog entry with old value, new value, changed_by, changed_at.
 * All future invoices use new details; historical invoices unchanged.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Only admin can update LLC details
    if (user.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    const body = await req.json();
    const {
      llc_id,
      record_id,
      legal_name,
      dba_name,
      ein,
      license_number,
      effective_date,
      pending_license_change,
      change_notes,
    } = body;

    if (!llc_id && !record_id) {
      return Response.json({ error: 'Missing llc_id or record_id' }, { status: 400 });
    }

    // Fetch current LLC — try llc_id first, fallback to record id
    let llc;
    if (llc_id) {
      const llcs = await base44.asServiceRole.entities.LLC.filter({ llc_id });
      llc = llcs?.[0];
    }
    if (!llc && record_id) {
      const llcs = await base44.asServiceRole.entities.LLC.filter({ id: record_id });
      llc = llcs?.[0];
    }
    if (!llc) {
      return Response.json({ error: `LLC not found` }, { status: 404 });
    }
    // Use whatever identifier we have for audit logs
    const auditLlcId = llc.llc_id || llc.id;

    // Build update object and audit log entries
    const updates = {};
    const auditLogs = [];
    const effectiveDate = effective_date || new Date().toISOString().split('T')[0];

    if (legal_name && legal_name !== llc.name) {
      updates.name = legal_name;
      auditLogs.push({
        llc_id: auditLlcId,
        change_type: 'legal_name',
        old_value: llc.name || 'N/A',
        new_value: legal_name,
        effective_date: effectiveDate,
        changed_by: user.email,
        changed_at: new Date().toISOString(),
        notes: change_notes || null,
      });
    }

    if (ein && ein !== llc.ein) {
      updates.ein = ein;
      auditLogs.push({
        llc_id: auditLlcId,
        change_type: 'ein',
        old_value: llc.ein || 'N/A',
        new_value: ein,
        effective_date: effectiveDate,
        changed_by: user.email,
        changed_at: new Date().toISOString(),
        notes: change_notes || null,
      });
    }

    if (license_number && license_number !== llc.ccld) {
      updates.ccld = license_number;
      auditLogs.push({
        llc_id: auditLlcId,
        change_type: 'license_number',
        old_value: llc.ccld || 'N/A',
        new_value: license_number,
        effective_date: effectiveDate,
        changed_by: user.email,
        changed_at: new Date().toISOString(),
        notes: change_notes || null,
      });
    }

    // Handle pending_license_change flag
    if (pending_license_change !== undefined) {
      updates.pending_license_change = pending_license_change;
    }

    if (Object.keys(updates).length === 0) {
      return Response.json({ message: 'No changes to apply' });
    }

    // Apply updates
    await base44.asServiceRole.entities.LLC.update(llc.id, updates);

    // Log audit entries
    if (auditLogs.length > 0) {
      await base44.asServiceRole.entities.LLCAuditLog.bulkCreate(auditLogs);
    }

    console.log(`[updateLLCDetails] ✓ Updated LLC ${auditLlcId} with ${auditLogs.length} audit entries`);

    return Response.json({
      success: true,
      llc_id: auditLlcId,
      changes_applied: Object.keys(updates),
      audit_entries_created: auditLogs.length,
      audit_logs: auditLogs,
    });

  } catch (error) {
    console.error('[updateLLCDetails] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});