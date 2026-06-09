import React from "react";
import { base44 } from "@/api/base44Client";

// Holding screen for a user who is authenticated and active but has no
// functional role assigned yet (no FunctionalAssignment row). Full-screen and
// pre-Layout, like UnderConstruction — the app shell never renders for them.
export default function PendingAccess() {
  return (
    <div className="fixed inset-0 bg-white flex flex-col items-center justify-center z-[9999]">
      <div className="text-center max-w-sm px-6">
        <img
          src="https://media.base44.com/images/public/69c4c32065e536b51efb03db/e0912e04f_SSC.png"
          alt="Sacramento Senior Care"
          className="w-24 h-24 object-contain mx-auto mb-8"
          onError={(e) => { e.target.style.display = 'none'; }}
        />
        <div className="w-12 h-12 mx-auto mb-6 rounded-full bg-orange-50 flex items-center justify-center">
          <svg className="w-6 h-6 text-orange-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
        </div>
        <h1 className="text-2xl font-semibold text-foreground mb-3">Access Pending</h1>
        <p className="text-muted-foreground text-base leading-relaxed">
          Your account is set up but a role hasn't been assigned yet. Please contact your administrator to get access.
        </p>
        <button
          onClick={() => base44.auth.logout()}
          className="mt-8 text-sm text-muted-foreground hover:text-foreground underline"
        >
          Sign out
        </button>
      </div>
    </div>
  );
}
