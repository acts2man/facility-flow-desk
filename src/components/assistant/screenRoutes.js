// Maps an `ai-help-assistant` navigate action to a REAL in-app route.
//
// The edge function returns actions of the shape:
//   { type: "navigate", screen, resident_id, label }
// where `screen` is one of the keys below. resident_* screens require a
// resident_id. Anything we can't map returns null and the caller skips it
// silently (never crash).
//
// Route provenance (verified against src/AuthenticatedRoutes.jsx):
//   /residents            → residents list
//   /residents/:id        → resident detail (default tab)
//   /residents/:id?tab=billing → resident detail, Billing tab
//   /scheduling           → scheduler
//   /billing-profiles     → billing area
//   /transactions         → "Invoices & Payments"
//   /support              → Help Desk
//
// resident_invoices maps to the resident's Billing tab (its Invoices sub-tab
// lives inside that tab and isn't reachable via a URL param without editing
// the protected billing component, so the Billing tab is the closest honest
// target).
export function resolveScreenPath(action) {
  if (!action || action.type !== "navigate" || !action.screen) return null;
  const { screen, resident_id: residentId } = action;

  switch (screen) {
    case "resident_profile":
      return residentId ? `/residents/${residentId}` : null;
    case "resident_billing":
      return residentId ? `/residents/${residentId}?tab=billing` : null;
    case "resident_invoices":
      return residentId ? `/residents/${residentId}?tab=billing` : null;
    case "residents":
      return "/residents";
    case "scheduler":
      return "/scheduling";
    case "billing":
      return "/billing-profiles";
    case "invoices":
      return "/transactions";
    case "help_desk":
      return "/support";
    default:
      return null;
  }
}
