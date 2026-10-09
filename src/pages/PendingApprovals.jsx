import React, { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { canAdministerUserAccounts } from "@/lib/permissions";
import PageHeader from "@/components/PageHeader";
import PlacementApprovalControls from "@/components/assessment/PlacementApprovalControls";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle
} from "@/components/ui/dialog";
import { Clock } from "lucide-react";

export default function PendingApprovals() {
  const [user, setUser] = useState(null);
  const [approvals, setApprovals] = useState([]);
  const [pendingUsers, setPendingUsers] = useState([]);
  const [showDenyDialog, setShowDenyDialog] = useState(false);
  const [denyingUser, setDenyingUser] = useState(null);
  const [denyReason, setDenyReason] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const { user: authUser, functionalRole } = useAuth();
  // Approve/Deny an account request is an account-admin action (the database
  // refuses it for anyone else — guard_user_profile_account_fields).
  const mayAdminAccounts = canAdministerUserAccounts(authUser?.role, functionalRole);

  // Leads awaiting placement approval (Stage 3 gate).
  const { data: pendingLeads = [] } = useQuery({
    queryKey: ["pending-placement-approvals"],
    queryFn: () => base44.entities.Lead.filter({ approval_status: "pending" }),
  });

  useEffect(() => {
    const loadData = async () => {
      try {
        const currentUser = await base44.auth.me();
        setUser(currentUser);

        const [approvalsData, usersData] = await Promise.all([
          base44.entities.ManagerApproval?.filter({ status: "pending" }) || [],
          base44.entities.User?.filter({ approval_status: "pending" }) || []
        ]);

        setApprovals(approvalsData);
        setPendingUsers(usersData.filter(u => u.full_name));
      } catch (error) {
        console.error("Error loading approvals:", error);
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, []);

  const handleApproveUser = async (userId) => {
    try {
      const now = new Date().toISOString();
      await base44.entities.User?.update(userId, {
        approval_status: "approved",
        approved_by: user.email,
        approved_at: now
      });
      setPendingUsers(pendingUsers.filter(u => u.id !== userId));
    } catch (error) {
      console.error("Error approving user:", error);
    }
  };

  const handleDenyUser = async () => {
    try {
      const now = new Date().toISOString();
      await base44.entities.User?.update(denyingUser.id, {
        approval_status: "denied",
        approved_by: user.email,
        approved_at: now,
        denial_reason: denyReason
      });
      setPendingUsers(pendingUsers.filter(u => u.id !== denyingUser.id));
      setShowDenyDialog(false);
      setDenyingUser(null);
      setDenyReason("");
    } catch (error) {
      console.error("Error denying user:", error);
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  const SCREENING_BADGE = {
    pass: "bg-emerald-100 text-emerald-700",
    restricted_flagged: "bg-amber-100 text-amber-800",
    prohibited_hold: "bg-red-100 text-red-700",
  };
  const hasApprovals = approvals.length > 0 || pendingUsers.length > 0 || pendingLeads.length > 0;

  return (
    <>
      <PageHeader
        title="Pending Approvals"
        description="Review and approve or deny requests"
      />

      {!hasApprovals ? (
        <div className="flex flex-col items-center justify-center py-16">
          <Clock className="w-12 h-12 text-muted-foreground/40 mb-4" />
          <p className="text-lg font-semibold text-foreground mb-2">No Pending Approvals</p>
          <p className="text-sm text-muted-foreground">All requests have been processed.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {pendingLeads.length > 0 && (
            <div>
              <h2 className="text-xl font-semibold mb-4">Pending Placement Approvals</h2>
              <div className="space-y-4">
                {pendingLeads.map(lead => (
                  <Card key={lead.id}>
                    <CardContent className="pt-6">
                      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                        <div>
                          <h3 className="font-semibold text-foreground">{lead.first_name} {lead.last_name}</h3>
                          <div className="flex items-center gap-2 mt-2">
                            {lead.screening_result && (
                              <Badge className={`${SCREENING_BADGE[lead.screening_result] || "bg-slate-100 text-slate-700"} border-0`}>
                                {lead.screening_result.replace(/_/g, " ")}
                              </Badge>
                            )}
                            {lead.approval_requested_by && (
                              <span className="text-xs text-muted-foreground">Requested by {lead.approval_requested_by}</span>
                            )}
                          </div>
                        </div>
                        <PlacementApprovalControls lead={lead} />
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          )}

          {approvals.length > 0 && (
            <div>
              <h2 className="text-xl font-semibold mb-4">Resident Change Requests</h2>
              <div className="space-y-4">
                {approvals.map(approval => (
                  <Card key={approval.id}>
                    <CardContent className="pt-6">
                      <div className="flex items-start justify-between mb-4">
                        <div>
                          <h3 className="font-semibold text-foreground">
                            {approval.subject?.includes("facility") ? "Facility Change" :
                              approval.subject?.includes("payer") ? "Payer Change" :
                              approval.subject?.includes("status") ? "Status Change" : "Field Change"}
                          </h3>
                          <Badge className="mt-2 bg-amber-100 text-amber-800">Pending Review</Badge>
                        </div>
                      </div>
                      <div className="bg-gray-50 p-3 rounded-lg mb-4 text-sm space-y-1">
                        <p><span className="text-muted-foreground">Requested by:</span> {approval.requested_by}</p>
                        <p><span className="text-muted-foreground">Reason:</span> {approval.reason}</p>
                      </div>
                      <div className="flex gap-3">
                        <Button className="bg-green-600 hover:bg-green-700">Approve</Button>
                        <Button variant="destructive">Deny</Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          )}

          {pendingUsers.length > 0 && (
            <div>
              <h2 className="text-xl font-semibold mb-4">New Account Requests</h2>
              <div className="space-y-4">
                {pendingUsers.map(pendingUser => (
                  <Card key={pendingUser.id}>
                    <CardContent className="pt-6">
                      <div className="flex items-start justify-between mb-4">
                        <div>
                          <h3 className="font-semibold text-foreground">{pendingUser.full_name}</h3>
                          <Badge className="mt-2 bg-yellow-100 text-yellow-800">Pending</Badge>
                        </div>
                      </div>
                      <div className="text-sm space-y-1 mb-4">
                        <p><span className="text-muted-foreground">Email:</span> {pendingUser.email}</p>
                        <p><span className="text-muted-foreground">Role:</span> {pendingUser.role}</p>
                        <p><span className="text-muted-foreground">Created:</span> {new Date(pendingUser.created_date).toLocaleDateString()}</p>
                      </div>
                      {mayAdminAccounts ? (
                        <div className="flex gap-3">
                          <Button onClick={() => handleApproveUser(pendingUser.id)} className="bg-green-600 hover:bg-green-700">Approve</Button>
                          <Button onClick={() => { setDenyingUser(pendingUser); setShowDenyDialog(true); }} variant="destructive">Deny</Button>
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">Only an administrator can approve or deny account requests.</p>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <Dialog open={showDenyDialog} onOpenChange={setShowDenyDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Deny Account Request</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">Reason for denial (required):</p>
            <Textarea value={denyReason} onChange={e => setDenyReason(e.target.value)} placeholder="Explain why this account request is being denied..." rows={4} />
            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => setShowDenyDialog(false)}>Cancel</Button>
              <Button onClick={handleDenyUser} variant="destructive" disabled={!denyReason}>Deny Request</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}