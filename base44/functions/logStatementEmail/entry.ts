/**
 * logStatementEmail
 * Logs statement email activity to audit trail
 * Called by emailStatement after successful send
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    
    const {
      resident_id,
      recipient_email,
      cc_email,
      payer_label,
      date_range,
      sent_by,
      sent_at,
    } = await req.json();

    // Log activity
    await base44.asServiceRole.entities.ActivityLog.create({
      action_type: 'statement_emailed',
      entity_type: 'Resident',
      entity_id: resident_id,
      user_email: sent_by,
      description: `Statement emailed to ${recipient_email}${cc_email ? `, CC ${cc_email}` : ''} - Payer: ${payer_label}, Period: ${date_range}`,
    });

    return Response.json({
      success: true,
      message: 'Activity logged',
    });

  } catch (error) {
    console.error('[logStatementEmail] error:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});