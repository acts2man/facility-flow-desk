// Office screen on My Profile: an account administrator links each login to
// the person's payee record (and staff record). Nothing is linked by itself;
// a matching email shows only as a suggestion to confirm. The database
// (my_profile_link_admin_list / _set / _clear) checks the administrator, and
// refuses an administrator linking their own login.
import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Loader2, Link2 } from "lucide-react";
import { fetchLoginLinks, setLoginLink, clearLoginLink, approveLoginLink } from "@/lib/myProfileApi";
import { describeProfileError } from "@/lib/myProfile";

export default function LoginLinksAdmin({ disabled }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["my-profile-links"], queryFn: fetchLoginLinks });
  const [pick, setPick] = useState({});
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(null);

  const payees = useMemo(() => data?.payees || [], [data]);

  const run = async (userId, fn) => {
    setBusy(userId);
    setMessage(null);
    try {
      const r = await fn();
      if (r?.ok) {
        qc.invalidateQueries({ queryKey: ["my-profile-links"] });
        setPick((p) => ({ ...p, [userId]: undefined }));
      } else {
        setMessage(describeProfileError(r?.error));
      }
    } catch {
      setMessage(describeProfileError());
    } finally {
      setBusy(null);
    }
  };

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading logins…</p>;
  if (error) return <p className="text-sm text-red-700">The login list could not be loaded.</p>;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2"><Link2 className="w-4 h-4" /> Link logins to payee records (office)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          A person sees their own My Profile only after their login is linked here to their payee record. Check the name
          before you link: the person will see that record&apos;s tax status and address. A suggestion only means the email
          matches. Every link waits until a second administrator approves it, and nobody can link their own login.
        </p>
        {message && <p className="text-red-700">{message}</p>}
        <div className="divide-y">
          {(data?.logins || []).map((l) => {
            const chosen = pick[l.user_id] ?? "";
            return (
              <div key={l.user_id} className="py-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="font-medium">{l.name || l.email}</div>
                  <div className="text-xs text-muted-foreground">{l.email}</div>
                  {l.pending && (
                    <div className="text-xs text-blue-700">
                      Waiting for approval: {l.pending.vendor_name}
                      {l.pending.requested_by ? ` (asked by ${l.pending.requested_by})` : ""}
                      {l.pending.requested_by_me ? ". A different administrator must approve it." : "."}
                    </div>
                  )}
                  {l.link ? (
                    <div className="text-xs text-green-700">Linked to {l.link.vendor_name}{l.link.staff_name ? ` (staff: ${l.link.staff_name})` : ""}</div>
                  ) : l.suggestion ? (
                    <div className="text-xs text-amber-700">
                      Suggested ({l.suggestion.why || "same email"}): {l.suggestion.vendor_name}. Check the name, then{" "}
                      <button type="button" className="underline" disabled={disabled}
                        onClick={() => setPick((p) => ({ ...p, [l.user_id]: l.suggestion.vendor_id }))}>pick it</button> and press Ask to link.
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground">Not linked</div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {l.is_me ? (
                    <span className="text-xs text-muted-foreground">Your own login: another administrator links it.</span>
                  ) : (
                    <>
                      <select
                        className="border rounded px-2 py-1 text-sm max-w-[16rem]"
                        value={chosen}
                        onChange={(e) => setPick((p) => ({ ...p, [l.user_id]: e.target.value }))}
                        disabled={disabled || busy === l.user_id}
                        aria-label={`Payee record for ${l.name || l.email}`}
                      >
                        <option value="">Pick a payee record…</option>
                        {payees.map((p) => (
                          <option key={p.vendor_id} value={p.vendor_id} disabled={!!p.linked_user_id && p.linked_user_id !== l.user_id}>
                            {p.name}{p.staff_name && p.staff_name !== p.name ? ` (staff: ${p.staff_name})` : ""}{p.linked_user_id && p.linked_user_id !== l.user_id ? " - linked" : ""}
                          </option>
                        ))}
                      </select>
                      <Button size="sm" disabled={disabled || !chosen || chosen === l.link?.vendor_id || busy === l.user_id}
                        onClick={() => run(l.user_id, () => setLoginLink(l.user_id, chosen))}>
                        {busy === l.user_id ? <Loader2 className="w-3 h-3 animate-spin" /> : "Ask to link"}
                      </Button>
                      {l.pending && !l.pending.requested_by_me && (
                        <Button size="sm" disabled={disabled || busy === l.user_id}
                          onClick={() => run(l.user_id, () => approveLoginLink(l.user_id, true))}>Approve</Button>
                      )}
                      {l.pending && (
                        <Button size="sm" variant="outline" disabled={disabled || busy === l.user_id}
                          onClick={() => run(l.user_id, () => approveLoginLink(l.user_id, false))}>
                          {l.pending.requested_by_me ? "Cancel request" : "Decline"}
                        </Button>
                      )}
                      {l.link && (
                        <Button size="sm" variant="outline" disabled={disabled || busy === l.user_id}
                          onClick={() => run(l.user_id, () => clearLoginLink(l.user_id))}>Unlink</Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
