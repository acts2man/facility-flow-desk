import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Loader2, KeyRound } from "lucide-react";
import { resetSignInCode } from "@/lib/userLockClient";

/**
 * "Reset sign-in code" on the User Management edit form (account administrators
 * only; the server checks again). For someone with a new phone whose authenticator
 * app was on the old one: removes their authenticator and signs them out, and the
 * CRM asks them to set up a new one at their next sign-in.
 */
export default function ResetSignInCode({ userId, userName, isSelf, reset = resetSignInCode }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  if (isSelf) {
    return (
      <div className="py-2 border rounded-md px-3">
        <p className="text-sm font-semibold text-foreground">Sign-in code</p>
        <p className="text-xs text-muted-foreground">To change your own authenticator, use Account Security.</p>
      </div>
    );
  }

  const run = async () => {
    setBusy(true);
    setResult(null);
    const r = await reset(userId);
    setBusy(false);
    setConfirming(false);
    setResult(r);
  };

  return (
    <div className="py-2 border rounded-md px-3 space-y-2" data-testid="reset-sign-in-code">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-foreground">Sign-in code</p>
          <p className="text-xs text-muted-foreground">
            Use this when they got a new phone or lost their authenticator app.
          </p>
        </div>
        {!confirming && (
          <Button type="button" variant="outline" size="sm" className="gap-1 shrink-0" onClick={() => { setResult(null); setConfirming(true); }}>
            <KeyRound className="w-4 h-4" /> Reset sign-in code
          </Button>
        )}
      </div>
      {confirming && (
        <div className="rounded-md bg-amber-50 border border-amber-200 p-2 space-y-2">
          <p className="text-xs text-amber-900">
            This removes {userName || "this person"}'s authenticator and signs them out on every device.
            Next time they sign in with their password, the CRM will ask them to scan a new QR code.
          </p>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={run} disabled={busy} className="gap-1">
              {busy && <Loader2 className="w-4 h-4 animate-spin" />} Yes, reset it
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {result && (
        <p className={`text-xs ${result.ok ? "text-green-700" : "text-red-700"}`} role="status">{result.message}</p>
      )}
    </div>
  );
}
