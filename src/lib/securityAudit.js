import { logActivity } from "@/lib/activityLog";

const ACTIONS = {
  SecurityIncident: { create: "security_incident_created", update: "security_incident_updated" },
  BusinessAssociateAgreement: { create: "baa_created", update: "baa_updated" },
  RiskAssessment: { create: "risk_assessment_created", update: "risk_assessment_updated" },
  SecurityAlert: { create: "security_alert_created", update: "security_alert_updated" },
  AccessReview: { create: "access_review_created", update: "access_review_updated" },
};

export function logSecurityChange({ entity_type, entity_id, mode, description, user_email }) {
  const actionMap = ACTIONS[entity_type];
  if (!actionMap) return;
  const action_type = actionMap[mode];
  if (!action_type) return;
  logActivity({ action_type, entity_type, entity_id, description, user_email });
}
