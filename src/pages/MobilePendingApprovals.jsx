import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, X, UserPlus, ShieldCheck } from "lucide-react";
import { format, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import { useAuth } from "@/lib/AuthContext";
import { canAdministerUserAccounts } from "@/lib/permissions";
import { useToast } from "@/components/ui/use-toast";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";

// Mobile approvals queue.
//
// Mirrors what the desktop `src/pages/PendingApprovals.jsx` queues today:
//   - `User.filter({ approval_status: "pending" })`        — new account requests
//   - `ManagerApproval.filter({ status: "pending" })`      — resident change requests
//
// IMPORTANT — Per the Phase 6 audit, the desktop page does NOT handle
// expense-report or transaction approvals. The "Approvals" tab in the
// accounting mobile bottom bar therefore funnels through this same queue
// (account / resident change requests). Phase 3's "Pending Approvals"
// home-screen card counts pending_coding charges via BankTransaction —
// that goes to /expense-coding (MobileExpenseCoding) instead.

export default function MobilePendingApprovals() {
  useMobileTitle("Approvals");
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();
  // Approve/Deny an account request is an account-admin action (the database
  // refuses it for anyone else — guard_user_profile_account_fields).
  const mayAdminAccounts = canAdministerUserAccounts(user?.role, functionalRole);
  const [denyingId, setDenyingId] = useState(null);
  const [denyReason, setDenyReason] = useState("");

  const { data: pendingUsers = [], isLoading: l1 } = useQuery({
    queryKey: ["pending-user-approvals"],
    queryFn: () => base44.entities.User.filter({ approval_status: "pending" }),
  });
  const { data: managerApprovals = [], isLoading: l2 } = useQuery({
    queryKey: ["pending-manager-approvals"],
    queryFn: async () => {
      try {
        return await base44.entities.ManagerApproval.filter({ status: "pending" });
      } catch {
        return [];
      }
    },
  });

  const approveUser = useMutation({
    /** @param {any} u */
    mutationFn: (u) => base44.entities.User.update(u.id, {
      approval_status: "approved",
      approved_by: user?.email,
      approved_at: new Date().toISOString(),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pending-user-approvals"] });
      toast({ title: "User approved" });
    },
    onError: (err) => toast({ title: "Could not approve", description: err.message, variant: "destructive" }),
  });

  const denyUser = useMutation({
    /** @param {{ u: any, reason: string }} args */
    mutationFn: ({ u, reason }) => base44.entities.User.update(u.id, {
      approval_status: "denied",
      approved_by: user?.email,
      approved_at: new Date().toISOString(),
      denial_reason: reason || undefined,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pending-user-approvals"] });
      setDenyingId(null);
      setDenyReason("");
      toast({ title: "User denied" });
    },
    onError: (err) => toast({ title: "Could not deny", description: err.message, variant: "destructive" }),
  });

  const isLoading = l1 || l2;

  if (isLoading) {
    return (
      <div className="space-y-2 animate-pulse">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-24 bg-muted rounded-xl" />
        ))}
      </div>
    );
  }

  const empty = pendingUsers.length === 0 && managerApprovals.length === 0;

  return (
    <div className="space-y-4 pb-2">
      {empty ? (
        <div className="bg-card border border-border rounded-xl p-6">
          <MobileEmptyState
            icon={ShieldCheck}
            title="No pending approvals"
            subtitle="Account requests and manager-approval requests will show here."
          />
        </div>
      ) : null}

      {/* User account approvals */}
      {pendingUsers.length > 0 ? (
        <div className="space-y-2">
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1">
            New account requests ({pendingUsers.length})
          </p>
          <ul className="space-y-2">
            {pendingUsers.map(u => (
              <li key={u.id} className="bg-card border border-border rounded-xl p-3">
                <div className="flex items-start gap-3">
                  <div className="p-2 rounded-md bg-primary/10 text-primary shrink-0">
                    <UserPlus className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-foreground truncate">{u.full_name || u.email}</p>
                    <p className="text-[11px] text-muted-foreground truncate mt-0.5">{u.email}</p>
                    {u.created_date ? (
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        Requested {format(parseISO(u.created_date), "MMM d, yyyy")}
                      </p>
                    ) : null}
                  </div>
                </div>

                {denyingId === u.id ? (
                  <div className="mt-3 space-y-2">
                    <input
                      value={denyReason}
                      onChange={e => setDenyReason(e.target.value)}
                      placeholder="Reason for denial"
                      className="w-full h-11 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => { setDenyingId(null); setDenyReason(""); }}
                        className="flex-1 min-h-[44px] rounded-md border border-border bg-card text-sm font-medium text-foreground"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => denyUser.mutate({ u, reason: denyReason })}
                        disabled={denyUser.isPending}
                        className="flex-1 min-h-[44px] rounded-md bg-destructive text-destructive-foreground text-sm font-medium disabled:opacity-50"
                      >
                        Confirm deny
                      </button>
                    </div>
                  </div>
                ) : !mayAdminAccounts ? (
                  <p className="mt-3 text-xs text-muted-foreground">Only an administrator can approve or deny account requests.</p>
                ) : (
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDenyingId(u.id)}
                      className="flex-1 min-h-[44px] rounded-md border border-destructive/40 text-destructive text-sm font-medium inline-flex items-center justify-center gap-1.5"
                    >
                      <X className="w-4 h-4" />
                      Deny
                    </button>
                    <button
                      type="button"
                      onClick={() => approveUser.mutate(u)}
                      disabled={approveUser.isPending}
                      className="flex-1 min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                      <Check className="w-4 h-4" />
                      Approve
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Manager approvals (resident change requests) */}
      {managerApprovals.length > 0 ? (
        <div className="space-y-2">
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1">
            Manager requests ({managerApprovals.length})
          </p>
          <ul className="space-y-2">
            {managerApprovals.map(a => (
              <li key={a.id} className="bg-card border border-border rounded-xl p-3">
                <p className="text-sm font-medium text-foreground">
                  {a.title || a.action_type || "Manager approval"}
                </p>
                {a.requester_email ? (
                  <p className="text-[11px] text-muted-foreground mt-0.5">From {a.requester_email}</p>
                ) : null}
                {a.notes || a.reason ? (
                  <p className="text-xs text-foreground/80 mt-2 whitespace-pre-wrap">{a.notes || a.reason}</p>
                ) : null}
                <p className="text-[11px] text-muted-foreground mt-2">
                  Resolution still requires desktop — the desktop page handles
                  these on a case-by-case basis. Tap the user-account approvals
                  above for everything mobile can act on today.
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
