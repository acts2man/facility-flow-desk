import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { pcp_choice, resident_id, res_name, cheema_appt_date, cheema_appt_time, pcp_appointment_date, pcp_appointment_time, current_pcp_name, pcp_override_reason } = await req.json();

    // Check for existing unresolved PCP alerts to prevent duplicates
    const existingAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
      resident_id,
      alert_domain: "placement",
      resolved_at: null,
    });
    
    const alertTypeMap = {
      cheema: "cheema_appointment",
      existing: "existing_pcp_appointment",
      override: "pcp_override",
    };
    
    const expectedAlertType = alertTypeMap[pcp_choice];
    const alertExists = existingAlerts.some(a => a.alert_type === expectedAlertType);
    
    // Skip creation if alert already exists
    if (alertExists) {
      return Response.json({ success: true, skipped: true, message: "Alert already exists for this resident" });
    }

    if (pcp_choice === "cheema") {
      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: "placement",
        alert_type: "cheema_appointment",
        severity: "high",
        resident_id,
        title: `${res_name} first Cheema PCP appointment scheduled`,
        description: `${res_name} first Cheema PCP appointment scheduled for ${cheema_appt_date || "TBD"} at ${cheema_appt_time || "TBD"}. Arrange MotivCare transportation.`,
        triggered_at: new Date().toISOString(),
        triggered_by_action: "activation_wizard_complete",
        notify_roles: ["resident_services_coordinator", "home_admin"],
      });
    } else if (pcp_choice === "existing") {
      const pcpName = current_pcp_name || "existing PCP";
      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: "placement",
        alert_type: "existing_pcp_appointment",
        severity: "high",
        resident_id,
        title: `${res_name} PCP appointment scheduled`,
        description: `${res_name} PCP appointment scheduled for ${pcp_appointment_date || "TBD"} at ${pcp_appointment_time || "TBD"} with ${pcpName}. Arrange MotivCare transportation.`,
        triggered_at: new Date().toISOString(),
        triggered_by_action: "activation_wizard_complete",
        notify_roles: ["resident_services_coordinator", "home_admin"],
      });
    } else if (pcp_choice === "override") {
      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: "placement",
        alert_type: "pcp_override",
        severity: "critical",
        resident_id,
        title: `${res_name} PCP appointment bypassed`,
        description: `${res_name} PCP appointment bypassed. Reason: ${pcp_override_reason}. Monitor and schedule as soon as possible.`,
        triggered_at: new Date().toISOString(),
        triggered_by_action: "activation_wizard_complete",
        notify_roles: ["resident_services_coordinator"],
      });
    }

    return Response.json({ success: true });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});