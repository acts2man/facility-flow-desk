import React from "react";
import { AlertCircle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/lib/AuthContext";
import { canApproveTimecards } from "@/lib/timecardApprovalAccess";

// Component-level gate for /timecard-approval ONLY.
//
// This page used to reuse PayrollAccessGuard, which limited it to the pay-rate
// tier and locked out the Home Directors who actually know whether a shift was
// worked. Approving a timecard is a floor-management act, not a payroll one, so
// it gets its own guard keyed on canApproveTimecards.
//
// PayrollAccessGuard is deliberately left untouched and is still the gate on
// every genuinely pay-bearing page (Payroll Dashboard, Disbursement Export,
// Payout Preview, Contractors). Nothing here weakens it, and nothing here grants
// pay visibility — that stays canViewPayRates, enforced on this page by
// `canSeePay` (see timecardApprovalAccess.js) and at fetch time by
// payRateVisibility.js.
export default function TimecardApprovalGuard({ children }) {
  const { functionalRole, isAuthReady } = useAuth();

  // Wait for the role to resolve before deciding (avoids a flash of Access
  // Denied during bootstrap).
  if (!isAuthReady) return null;

  if (!canApproveTimecards(functionalRole)) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background p-4">
        <Card className="max-w-md">
          <CardContent className="pt-6">
            <div className="flex flex-col items-center text-center">
              <AlertCircle className="w-12 h-12 text-destructive mb-4" />
              <h2 className="text-lg font-semibold text-foreground mb-2">Access Denied</h2>
              <p className="text-sm text-muted-foreground">
                You don't have permission to access this section. Contact your administrator for access.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return children;
}
