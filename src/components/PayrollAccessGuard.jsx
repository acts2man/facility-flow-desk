import React, { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { AlertCircle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";

// Only app_manager and executive_director may access payroll data
const PAYROLL_ALLOWED_FUNCTIONAL_ROLES = new Set(["app_manager", "executive_director"]);

export default function PayrollAccessGuard({ children, requireAction = "read" }) {
  const [authorized, setAuthorized] = useState(null);

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const user = await base44.auth.me();
        // Check functional role via FunctionalAssignment entity
        const assignments = await base44.entities.FunctionalAssignment.filter({ user_email: user.email });
        const functionalRole = assignments?.[0]?.assigned_role || null;
        setAuthorized(PAYROLL_ALLOWED_FUNCTIONAL_ROLES.has(functionalRole));
      } catch {
        setAuthorized(false);
      }
    };
    checkAuth();
  }, [requireAction]);

  if (authorized === null) return null;

  if (!authorized) {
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