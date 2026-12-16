// Document Generators for an Administrator Overseer (owner 2026-12-15): she may make a lead's admission packet and
// nothing else on that page. The route is opened by ROLE_NAV_ACCESS.home_overseer (permissions.js); the database
// decides whether she may generate (can_generate_lead_packet) and open the file (overseer_can_read_object,
// migration 20261216082000).
export const OVERSEER_DOCUMENTS_PATH = "/documents";

export function overseerDocumentsView(functionalRole) {
  return functionalRole === "home_overseer";
}
