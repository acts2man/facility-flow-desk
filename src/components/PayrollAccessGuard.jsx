import React from "react";
import { AlertCircle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/lib/AuthContext";
import { useLocation } from "react-router-dom";
import { canViewPayRates, hasPayoutPageGrant } from "@/lib/permissions";

// Component-level gate for every Payroll page (Payout Preview, Payroll Dashboard,
// Disbursement Export, Contractors). Blocks direct-URL access for anyone outside
// the pay-rate tier — the same enforcement pattern already used on the payroll
// pages, now driven by the single canViewPayRates concept via the resolved
// effective role (so it honors "View As" and needs no extra fetch).
export default function PayrollAccessGuard({ children }) {
  const { functionalRole, isAuthReady, tabAccess } = useAuth();
  const { pathname } = useLocation();

  // Wait for the role to resolve before deciding (avoids a flash of Access
  // Denied during bootstrap).
  if (!isAuthReady) return null;

  // A login granted one of the side payout pages (payout_page_grant) may open THAT page only; a full-Payroll grant opens every Payroll page.
  const path = String(pathname || "").toLowerCase().replace(/\/+$/, "");
  if (!canViewPayRates(functionalRole) && !hasPayoutPageGrant(tabAccess, path)) {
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
