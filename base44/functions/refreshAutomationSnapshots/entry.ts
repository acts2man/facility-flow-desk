/**
 * refreshAutomationSnapshots
 * 
 * Called manually from the System Health page (admin only).
 * Accepts a payload of automation records and upserts them into AutomationSnapshot entity.
 * The frontend passes the data it fetched from the platform (via base44.automations if ever
 * exposed, or from a hardcoded seed).
 * 
 * For now this accepts a direct POST of automation data from the UI,
 * which gets it from the static KNOWN_AUTOMATIONS config.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function buildScheduleLabel(a) {
  if (a.automation_type === 'entity') {
    return `${a.entity_name} → ${(a.event_types || []).join(', ')}`;
  }
  if (a.cron_expression) return `cron: ${a.cron_expression}`;
  if (a.repeat_interval && a.repeat_unit) return `Every ${a.repeat_interval} ${a.repeat_unit}`;
  return 'scheduled';
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { automations } = await req.json();
    if (!Array.isArray(automations) || automations.length === 0) {
      return Response.json({ error: 'No automations provided' }, { status: 400 });
    }

    const now = new Date().toISOString();

    // Fetch existing snapshots to upsert
    const existing = await base44.asServiceRole.entities.AutomationSnapshot.list();
    const existingByAutomationId = Object.fromEntries(existing.map(s => [s.automation_id, s]));

    let upserted = 0;
    for (const a of automations) {
      if (a.is_archived) continue;
      const payload = {
        automation_id: a.id,
        name: a.name,
        function_name: a.function_name,
        automation_type: a.automation_type,
        is_active: a.is_active,
        is_archived: a.is_archived || false,
        last_run_at: a.last_run_at || null,
        last_run_status: a.last_run_status || null,
        consecutive_failures: a.consecutive_failures || 0,
        total_runs: a.total_runs || 0,
        successful_runs: a.successful_runs || 0,
        failed_runs: a.failed_runs || 0,
        schedule_label: buildScheduleLabel(a),
        entity_name: a.entity_name || null,
        event_types: a.event_types || [],
        repeat_interval: a.repeat_interval || null,
        repeat_unit: a.repeat_unit || null,
        cron_expression: a.cron_expression || null,
        snapshot_taken_at: now,
      };

      const existing_record = existingByAutomationId[a.id];
      if (existing_record) {
        await base44.asServiceRole.entities.AutomationSnapshot.update(existing_record.id, payload);
      } else {
        await base44.asServiceRole.entities.AutomationSnapshot.create(payload);
      }
      upserted++;
    }

    return Response.json({ success: true, upserted, snapshot_taken_at: now });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});