import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { resident_id, resident_name } = await req.json();

    const existing = await base44.asServiceRole.entities.SystemAlert.filter({
      alert_type: "activation_incomplete",
      resident_id,
      resolved_at: null,
    });
    if (existing.length > 0) {
      return Response.json({ success: true, skipped: true, reason: "Unresolved alert already exists" });
    }

    await base44.asServiceRole.entities.SystemAlert.create({
      alert_domain: "placement",
      alert_type: "activation_incomplete",
      severity: "critical",
      resident_id,
      title: `Activation incomplete — ${resident_name}`,
      description: "Staff exited activation wizard before completion. Billing profile not set up.",
      triggered_at: new Date().toISOString(),
      triggered_by_action: "activation_wizard_exit",
      notify_roles: ["resident_services_coordinator", "compliance_manager"],
    });

    return Response.json({ success: true });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});