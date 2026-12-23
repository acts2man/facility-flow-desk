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
//   /residents/:id?tab=billing&sub=invoices → Billing tab, Invoices sub-view
//   /scheduling           → scheduler
//   /billing-profiles     → billing area
//   /transactions         → "Invoices & Payments"
//   /support              → Help Desk
//
// resident_invoices now deep-links straight to the Invoices sub-view inside the
// resident's Billing tab (?tab drives the outer tab, ?sub the billing sub-tab).
// A `path` action (the assistant's open_page tool) carries a route. The server only sends routes the caller's role can open, and
// the app's own route guard (Layout canAccess) re-checks on arrival; here we only refuse anything that is not an in-app route.
export function safeInAppPath(p) {
  if (typeof p !== "string") return null;
  if (!/^\/[A-Za-z0-9\-_/.:?=&%#]*$/.test(p) || p.startsWith("//") || p.includes("..")) return null;
  return p;
}

export function resolveScreenPath(action) {
  if (action && action.type === "navigate" && !action.screen && action.path) return safeInAppPath(action.path);
  if (!action || action.type !== "navigate" || !action.screen) return null;
  const { screen, resident_id: residentId } = action;

  switch (screen) {
    case "resident_profile":
      return residentId ? `/residents/${residentId}` : null;
    case "resident_billing":
      return residentId ? `/residents/${residentId}?tab=billing` : null;
    case "resident_invoices":
      return residentId ? `/residents/${residentId}?tab=billing&sub=invoices` : null;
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
