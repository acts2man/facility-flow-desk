import { useState } from "react";
import { Link } from "react-router-dom";
import { Plus, X, AlertTriangle, FileText, Clock, Pill, Kanban, UserCheck, Bed, ClipboardCheck, Target, CalendarCheck2, CreditCard, Receipt, ShieldCheck } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { useCanOpen } from "@/hooks/useCanOpen";

// Role-aware floating action button.
// Tap opens a bottom-sheet of quick actions appropriate to the user's role.
// Each action either navigates to an existing page (`to`) or shows a
// "coming soon" toast (`comingSoon: true`) for actions that need entities /
// pages that don't exist yet.
//
// FAB sits above the bottom tab bar — Layout reserves 64px + safe-area at
// the bottom; the FAB's bottom offset accounts for both.

const ACTIONS_BY_ROLE = {
  caregiver: [
    { key: "incident",     label: "New Incident",   icon: AlertTriangle, to: "/?section=incidents" },
    { key: "care-note",    label: "Add Care Note",  icon: FileText,      to: "/?section=daily" },
    { key: "clock",        label: "Clock In / Out", icon: Clock,         to: "/timelogs" },
    { key: "mar",          label: "Quick MAR",      icon: Pill,          comingSoon: true,
      comingSoonNote: "MAR entity not in system yet." },
  ],
  administrator: [
    { key: "add-lead",     label: "Add Lead",         icon: Kanban,        to: "/pipeline" },
    { key: "admit",        label: "Admit Resident",   icon: UserCheck,     to: "/pending-activations" },
    { key: "reserve-bed",  label: "Reserve Bed",      icon: Bed,           to: "/occupancy" },
    { key: "approve-tc",   label: "Approve Timecards", icon: ClipboardCheck, to: "/timecard-approval" },
  ],
  placement: [
    { key: "add-lead",     label: "Add Lead",         icon: Kanban,        to: "/pipeline" },
    { key: "reserve-bed",  label: "Reserve Bed",      icon: Bed,           to: "/occupancy" },
    { key: "run-match",    label: "Run Match",        icon: Target,        to: "/facility-matching" },
    { key: "schedule",     label: "Schedule Assessment", icon: CalendarCheck2, to: "/pipeline" },
  ],
  accounting: [
    { key: "snap-receipt", label: "Snap Receipt",     icon: Receipt,       to: "/expense-coding" },
    { key: "approve-exp",  label: "Approve Expense",  icon: ShieldCheck,   to: "/PendingApprovals" },
    { key: "post-payment", label: "Post Payment",     icon: CreditCard,    to: "/post-payment" },
  ],
};

// The brief gives executives "same as administrator" actions.
ACTIONS_BY_ROLE.executive = ACTIONS_BY_ROLE.administrator;

export default function HomeFAB({ variant }) {
  const [open, setOpen] = useState(false);
  const { toast } = useToast();
  const canOpen = useCanOpen();
  // Only actions the person can actually open: no "coming soon" placeholders
  // and no page their role is refused (2026-12-15). Nothing left: no button.
  const actions = (ACTIONS_BY_ROLE[variant] || ACTIONS_BY_ROLE.administrator)
    .filter((a) => !a.comingSoon && canOpen(a.to));

  const handleAction = (action) => () => {
    if (action.comingSoon) {
      toast({
        title: `${action.label} — coming soon`,
        description: action.comingSoonNote || "This action will be wired up in a later phase.",
      });
    }
    setOpen(false);
  };

  if (actions.length === 0) return null;

  return (
    <>
      {/* Backdrop when sheet is open. */}
      {open ? (
        <div
          className="fixed inset-0 z-40 bg-black/40"
          onClick={() => setOpen(false)}
          aria-hidden="true"
        />
      ) : null}

      {/* Bottom-sheet action list. */}
      {open ? (
        <div
          role="dialog"
          aria-label="Quick actions"
          className="fixed left-0 right-0 z-50 bg-card border-t border-border rounded-t-2xl shadow-2xl animate-in slide-in-from-bottom duration-200"
          style={{
            // Sit above the bottom tab bar (64px) + safe-area inset.
            bottom: "calc(64px + env(safe-area-inset-bottom))",
            paddingBottom: "env(safe-area-inset-bottom)",
          }}
        >
          <div className="flex items-center justify-between px-5 pt-4 pb-2">
            <h2 className="text-sm font-semibold text-foreground">Quick actions</h2>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close quick actions"
              className="h-9 w-9 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <ul className="px-2 pb-3">
            {actions.map(action => {
              const Icon = action.icon;
              const rowClass = "w-full min-h-[44px] flex items-center gap-3 px-3 py-3 rounded-md text-sm text-foreground hover:bg-accent/70 transition-colors";
              if (action.comingSoon) {
                return (
                  <li key={action.key}>
                    <button type="button" onClick={handleAction(action)} className={rowClass}>
                      <Icon className="w-4 h-4 text-muted-foreground shrink-0" />
                      <span className="flex-1 text-left">{action.label}</span>
                      <span className="text-[10px] uppercase tracking-wider text-amber-600 font-medium">Soon</span>
                    </button>
                  </li>
                );
              }
              return (
                <li key={action.key}>
                  <Link to={action.to} onClick={handleAction(action)} className={rowClass}>
                    <Icon className="w-4 h-4 text-primary shrink-0" />
                    <span className="flex-1 text-left">{action.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {/* The FAB itself. Above the bottom tab bar + safe area. */}
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-label={open ? "Close quick actions" : "Open quick actions"}
        aria-expanded={open}
        className="fixed right-4 z-40 h-14 w-14 rounded-full bg-primary text-primary-foreground shadow-lg flex items-center justify-center transition-transform active:scale-95"
        style={{ bottom: "calc(64px + 16px + env(safe-area-inset-bottom))" }}
      >
        {open ? <X className="w-6 h-6" /> : <Plus className="w-6 h-6" />}
      </button>
    </>
  );
}
