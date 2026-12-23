import React, { useCallback, useEffect, useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { todayLA } from "@/lib/dateLA";
import { addDays, format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import ReadOnlyTooltip from "@/components/ReadOnlyTooltip";
import { useToast } from "@/components/ui/use-toast";
import { ChevronDown, ChevronRight, Loader2, ShieldCheck } from "lucide-react";
import {
  buildActiveAccessRows,
  buildGrantCandidates,
  pastGrantsOf,
  personName,
} from "@/lib/financeAccess";

/**
 * FinanceAccessSection — "Finance access" panel on /user-management.
 *
 * Standing access belongs to admins and to anyone in the accounting
 * department; it is changed on the user record, not here. This panel exists
 * for the temporary case: when the standing accountant is away, a covering
 * user gets a time-boxed grant that expires on its own.
 *
 * VISIBILITY: admin only, gated on `actualUser` (never `user`/effectiveUser —
 * see the note above the AuthContext provider value). Non-admins render
 * nothing AND issue no query — the grant table is admin-only at the database
 * level too, so this gate is the second layer, not the only one.
 *
 * WRITES: grants are inserted, never edited; revoking stamps revoked_at /
 * revoked_by and leaves the row in place. The history is the point.
 *
 * Who-has-what classification lives in src/lib/financeAccess.js (pure, unit
 * tested); this file is presentation and the three writes.
 */

const MAX_GRANT_DAYS = 90;
const DEFAULT_GRANT_DAYS = 14;

// What the access actually means, in the words the people using this screen
// use. Kept in one place so the list and the dialog can't drift apart.
const ACCESS_EXPLAINER =
  "Can view the check register and vendor records. Billing, invoices and resident payments are unaffected.";

// "Aug 14" within the current year, "Aug 14, 2027" outside it.
function shortDate(iso) {
  if (!iso) return "—";
  const d = parseISO(iso);
  const sameYear = format(d, "yyyy") === format(new Date(), "yyyy");
  return format(d, sameYear ? "MMM d" : "MMM d, yyyy");
}

function longDate(iso) {
  return iso ? format(parseISO(iso), "MMM d, yyyy") : "—";
}

// "Standing (admin)" / "Standing (accounting)" / "Temporary — expires Aug 14".
function howLabel(row) {
  return row.how || `Temporary — expires ${shortDate(row.expiresOn)}`;
}

export default function FinanceAccessSection({ users = [] }) {
  const { actualUser } = useAuth();
  const { toast } = useToast();
  const isAdmin = actualUser?.role === "admin";

  const [grants, setGrants] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);

  const [grantOpen, setGrantOpen] = useState(false);
  const [form, setForm] = useState({ userId: "", reason: "", expiresOn: "" });
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  const [revokeTarget, setRevokeTarget] = useState(null);
  const [revoking, setRevoking] = useState(false);

  const today = todayLA();
  const maxExpiry = useMemo(
    () => format(addDays(parseISO(today), MAX_GRANT_DAYS), "yyyy-MM-dd"),
    [today],
  );

  const usersById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);

  const loadGrants = useCallback(async () => {
    try {
      const rows = await base44.entities.FinanceAccessGrant.list("-created_date");
      setGrants(Array.isArray(rows) ? rows : []);
      setLoadError("");
    } catch (error) {
      console.error("Error loading finance access grants:", error);
      setLoadError(error?.message || "Could not load finance access.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    // No query at all for non-admins.
    if (!isAdmin) return;
    loadGrants();
  }, [isAdmin, loadGrants]);

  // One row per person who has access right now, standing first.
  const activeRows = useMemo(
    () => buildActiveAccessRows({ users, grants, today }),
    [users, grants, today],
  );

  // Everyone who could receive a grant: active, no standing access.
  const candidates = useMemo(
    () => buildGrantCandidates({ users, grants, today }),
    [users, grants, today],
  );

  // Revoked or expired. Newest first — the load sorts by created_at desc.
  const pastGrants = useMemo(() => pastGrantsOf(grants, today), [grants, today]);

  const openGrantDialog = () => {
    setForm({
      userId: "",
      reason: "",
      expiresOn: format(addDays(parseISO(today), DEFAULT_GRANT_DAYS), "yyyy-MM-dd"),
    });
    setFormError("");
    setGrantOpen(true);
  };

  const handleGrant = async () => {
    const person = usersById.get(form.userId);
    if (!person) return setFormError("Choose who is getting access.");
    if (!form.reason.trim()) return setFormError("A reason is required.");
    if (!form.expiresOn) return setFormError("Choose the date this access should end.");
    if (form.expiresOn < today) return setFormError("The end date can't be in the past.");
    if (form.expiresOn > maxExpiry) {
      return setFormError(`Temporary access can run at most ${MAX_GRANT_DAYS} days — through ${longDate(maxExpiry)}.`);
    }

    setSaving(true);
    setFormError("");
    try {
      await base44.entities.FinanceAccessGrant.create({
        user_id: person.id,
        granted_by: actualUser.id,
        reason: form.reason.trim(),
        starts_on: today,
        expires_on: form.expiresOn,
      });
      await loadGrants();
      setGrantOpen(false);
      toast({
        title: "Finance access granted",
        description: `${personName(person)} has finance access through ${longDate(form.expiresOn)}.`,
      });
    } catch (error) {
      console.error("Error granting finance access:", error);
      setFormError(error?.message || "Could not save this grant.");
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      const revokedAt = new Date().toISOString();
      // Never delete — stamping revoked_at/revoked_by keeps the row queryable.
      for (const id of revokeTarget.grantIds) {
        await base44.entities.FinanceAccessGrant.update(id, {
          revoked_at: revokedAt,
          revoked_by: actualUser.id,
        });
      }
      await loadGrants();
      toast({
        title: "Finance access ended",
        description: `${personName(revokeTarget.user)} no longer has finance access.`,
      });
      setRevokeTarget(null);
    } catch (error) {
      console.error("Error revoking finance access:", error);
      toast({
        title: "Could not end access",
        description: error?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setRevoking(false);
    }
  };

  if (!isAdmin) return null;

  return (
    <>
      <Card className="mt-6">
        <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0 max-md:flex-col max-md:gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-muted-foreground" />
              Finance access
            </CardTitle>
            <p className="text-sm text-muted-foreground mt-1 max-w-2xl">{ACCESS_EXPLAINER}</p>
          </div>
          <ReadOnlyTooltip>
            <Button onClick={openGrantDialog} className="shrink-0">Grant temporary access</Button>
          </ReadOnlyTooltip>
        </CardHeader>

        <CardContent>
          {loadError && (
            <Alert className="mb-4 bg-red-50 border-red-200">
              <AlertDescription className="text-red-800">{loadError}</AlertDescription>
            </Alert>
          )}

          {isLoading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading finance access…
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>How they have it</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeRows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan="4" className="text-center py-8 text-muted-foreground">
                        No one has finance access right now.
                      </TableCell>
                    </TableRow>
                  ) : (
                    activeRows.map((row) => (
                      <TableRow key={row.key}>
                        <TableCell className="font-medium text-foreground">{personName(row.user)}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{row.user.email}</TableCell>
                        <TableCell className="text-sm text-foreground">{howLabel(row)}</TableCell>
                        <TableCell className="text-right">
                          {row.revocable ? (
                            <ReadOnlyTooltip>
                              <Button variant="ghost" size="sm" onClick={() => setRevokeTarget(row)}>
                                Revoke
                              </Button>
                            </ReadOnlyTooltip>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              Change on the user record
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          )}

          {/* History — revoked and expired grants, read-only. */}
          <Collapsible open={historyOpen} onOpenChange={setHistoryOpen} className="mt-4">
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="gap-1 px-2 text-muted-foreground">
                {historyOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                Past grants ({pastGrants.length})
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              {pastGrants.length === 0 ? (
                <p className="text-sm text-muted-foreground px-2 py-3">No past grants yet.</p>
              ) : (
                <div className="overflow-x-auto mt-2">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Person</TableHead>
                        <TableHead>Reason</TableHead>
                        <TableHead>Dates</TableHead>
                        <TableHead>Granted by</TableHead>
                        <TableHead>Ended</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pastGrants.map((g) => (
                        <TableRow key={g.id}>
                          <TableCell className="font-medium text-foreground">
                            {personName(usersById.get(g.user_id))}
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground max-w-md">{g.reason}</TableCell>
                          <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                            {longDate(g.starts_on)} – {longDate(g.expires_on)}
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground">
                            {personName(usersById.get(g.granted_by))}
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground">
                            {g.revoked_at
                              ? `Revoked by ${personName(usersById.get(g.revoked_by))}`
                              : "Expired"}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CollapsibleContent>
          </Collapsible>
        </CardContent>
      </Card>

      {/* Grant dialog */}
      <Dialog open={grantOpen} onOpenChange={(open) => !open && setGrantOpen(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Grant temporary finance access</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{ACCESS_EXPLAINER}</p>

            {formError && (
              <Alert className="bg-red-50 border-red-200">
                <AlertDescription className="text-red-800">{formError}</AlertDescription>
              </Alert>
            )}

            <div>
              <label className="text-sm font-semibold text-foreground">Person</label>
              <Select
                value={form.userId}
                onValueChange={(value) => setForm((f) => ({ ...f, userId: value }))}
                disabled={saving}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="Choose a person…" />
                </SelectTrigger>
                <SelectContent>
                  {candidates.length === 0 ? (
                    <div className="px-2 py-3 text-sm text-muted-foreground">
                      Everyone active already has finance access.
                    </div>
                  ) : (
                    candidates.map(({ user: u, alreadyUntil }) => (
                      <SelectItem key={u.id} value={u.id}>
                        {personName(u)}
                        {alreadyUntil ? ` — already has access until ${shortDate(alreadyUntil)}` : ""}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="text-sm font-semibold text-foreground">Reason</label>
              <Textarea
                value={form.reason}
                onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                placeholder="Covering for Desiree — out through the 14th"
                className="mt-1"
                rows={2}
                disabled={saving}
              />
            </div>

            <div>
              <label className="text-sm font-semibold text-foreground">Expires on</label>
              <ValidatedDateInput
                value={form.expiresOn}
                onChange={(e) => setForm((f) => ({ ...f, expiresOn: e.target.value }))}
                className="mt-1"
                disabled={saving}
              />
              <p className="text-xs text-muted-foreground mt-1">
                Access ends on its own at the end of this day — no cleanup needed. Up to{" "}
                {MAX_GRANT_DAYS} days ({longDate(maxExpiry)}). Long coverage should be a
                department change, not a grant.
              </p>
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setGrantOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={handleGrant} disabled={saving} className="gap-2">
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              {saving ? "Granting…" : "Grant access"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revoke confirmation */}
      <AlertDialog open={!!revokeTarget} onOpenChange={(open) => !open && setRevokeTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              End finance access for {revokeTarget ? personName(revokeTarget.user) : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Access ends right away instead of on {revokeTarget ? longDate(revokeTarget.expiresOn) : ""}.
              The grant stays in Past grants for the record.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={revoking}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleRevoke(); }}
              disabled={revoking}
            >
              {revoking ? "Ending…" : "End access"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
