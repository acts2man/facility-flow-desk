import { ClipboardCheck, History, Shield, FileText, Users, MessageSquare, Bell, Car } from "lucide-react";

// "More" tab for resident detail — links to less-frequent tabs that haven't
// been rebuilt for mobile yet. Each row is a tap target that navigates to
// the desktop equivalent route. The desktop layout still renders inside
// the mobile shell main; it just won't be styled for mobile until those
// individual tabs are rebuilt in a later phase.
//
// Rationale: don't fake or half-build these tabs. Let the user reach them,
// flag the gap, and rebuild them with proper mobile UX in a follow-up.

const ITEMS = [
  { key: "assessments", label: "Assessments",      icon: ClipboardCheck, hash: "assessments" },
  { key: "placements",  label: "Placement history", icon: History,        hash: "history" },
  { key: "compliance",  label: "Compliance",        icon: Shield,         hash: "compliance" },
  { key: "insurance",   label: "Insurance",         icon: FileText,       hash: "insurance" },
  { key: "transportation", label: "Transportation", icon: Car,            hash: "transportation" },
  { key: "contacts",    label: "Contacts",          icon: Users,          hash: "contacts" },
  { key: "communications", label: "Communications", icon: MessageSquare,  hash: "communications" },
  { key: "alerts",      label: "Alerts log",        icon: Bell,           hash: "alerts" },
];

export default function MoreTab({ resident }) {
  const residentId = resident?.id;
  return (
    <div className="space-y-3">
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1">
        Not yet rebuilt for mobile
      </p>
      <ul className="bg-card border border-border rounded-xl overflow-hidden divide-y divide-border">
        {ITEMS.map(item => {
          const Icon = item.icon;
          return (
            <li key={item.key}>
              <a
                href={`/residents/${residentId}#${item.hash}`}
                className="flex items-center gap-3 px-4 py-3 min-h-[48px] hover:bg-accent/40"
              >
                <Icon className="w-4 h-4 text-muted-foreground shrink-0" />
                <span className="flex-1 text-sm text-foreground">{item.label}</span>
              </a>
            </li>
          );
        })}
      </ul>
      <p className="text-[11px] text-muted-foreground px-1 leading-relaxed">
        These tabs still render the desktop layout below the mobile shell. They'll be rebuilt with
        mobile-native presentation in a later phase.
      </p>
    </div>
  );
}
