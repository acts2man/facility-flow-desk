import React from "react";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";

// The Administrator Overseer's resident list and resident pages stay closed until the database setting
// resident_pages_open is turned on (after the lock proofs pass). Everyone else is not affected: this wrapper is only used for her.
export default function OverseerPagesGate({ children }) {
  const { loading, access } = useOverseerAccess();
  if (loading) {
    return <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }
  if (!access?.resident_pages_open) {
    return (
      <div className="max-w-xl mx-auto py-16 text-center space-y-2">
        <p className="text-base font-semibold">Resident pages open soon.</p>
        <p className="text-sm text-muted-foreground">Your home pages, Today and Walkthrough are ready. Resident pages are being finished and will open when your administrator turns them on.</p>
      </div>
    );
  }
  return <>{children}</>;
}
