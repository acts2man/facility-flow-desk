import React, { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { FileText, Download, Pencil, History, ArrowLeft } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { useSecurityPolicyAccess, SECURITY_POLICY_ACCESS_KEY } from "@/hooks/useSecurityPolicyAccess";
import { getPolicy, listPolicies, listVersions, savePolicy, listUserNames } from "@/lib/securityPoliciesApi";
import { downloadSecurityPolicyPdf } from "@/lib/securityPolicyPdf";
import {
  formatPolicyDate, formatUpdatedAt, auditLine, validateEdit, isUnchanged, explainPolicyError,
  TITLE_MAX, NOTE_MAX, VISIBILITY_LEVELS, VISIBILITY_LABELS, VISIBILITY_SHORT, VISIBILITY_TECHNICAL,
} from "@/lib/securityPolicies";

// ── Security Policies ────────────────────────────────────────────────────────
// Executives only (executive_director / app_manager). The lock is in the
// database (row security + one save function); this screen check only decides
// what to show. Plain text throughout: line breaks and numbered lines are shown
// exactly as written.

const KEY = "security-policies";

function PolicyText({ text }) {
  return <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-foreground">{text}</pre>;
}

function EditDialog({ policy, onClose, onSaved }) {
  const { toast } = useToast();
  const { isImpersonating, viewAsUser } = useAuth();
  const [title, setTitle] = useState(policy.title);
  const [body, setBody] = useState(policy.body);
  const [effectiveDate, setEffectiveDate] = useState(policy.effective_date || "");
  const [visibility, setVisibility] = useState(policy.visibility || VISIBILITY_TECHNICAL);
  const [changeNote, setChangeNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const problem = validateEdit({ title, body, changeNote, visibility });
  const unchanged = isUnchanged(policy, { title, body, effectiveDate, visibility });

  async function save() {
    setError("");
    if (problem) { setError(problem); return; }
    setSaving(true);
    try {
      await savePolicy({ id: policy.id, title, body, effectiveDate, changeNote, expectedVersion: policy.version, visibility, viewAsUserId: isImpersonating ? viewAsUser?.id : null });
      toast({ title: "Saved", description: `Now version ${policy.version + 1}. The older version is kept.` });
      onSaved();
    } catch (e) {
      setError(explainPolicyError(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Edit policy</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div>
            <Label htmlFor="sp-title">Title</Label>
            <Input id="sp-title" value={title} maxLength={TITLE_MAX} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="sp-date">Effective date</Label>
            <Input id="sp-date" type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} className="w-48" />
          </div>
          <div>
            <Label htmlFor="sp-visibility">Who can see this document</Label>
            <select id="sp-visibility" value={visibility} onChange={(e) => setVisibility(e.target.value)}
              className="block w-full max-w-md rounded-md border border-input bg-background px-3 py-2 text-sm">
              {VISIBILITY_LEVELS.map((v) => <option key={v} value={v}>{VISIBILITY_LABELS[v]}</option>)}
            </select>
            <p className="text-xs text-muted-foreground mt-1">Choose "Troy and Nina only" for anything about the code, GitHub, Supabase, Netlify, Plaid, access reviews or system incident response.</p>
          </div>
          <div>
            <Label htmlFor="sp-body">Policy text</Label>
            <Textarea id="sp-body" value={body} onChange={(e) => setBody(e.target.value)} rows={16} className="font-mono text-sm" />
          </div>
          <div>
            <Label htmlFor="sp-note">What changed and why (required)</Label>
            <Textarea id="sp-note" value={changeNote} maxLength={NOTE_MAX} onChange={(e) => setChangeNote(e.target.value)} rows={3} />
          </div>
          {unchanged && changeNote.trim() && (
            <p className="text-sm text-amber-700">The title, text and date are the same as the saved version.</p>
          )}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving || !!problem || unchanged}>{saving ? "Saving…" : "Save new version"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PolicyDetail({ id, onBack, isEditor }) {
  const { user, isReadOnly } = useAuth();
  const uid = user?.id ?? null;
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [openVersion, setOpenVersion] = useState(null);
  const policyQ = useQuery({ queryKey: [KEY, "one", id, uid], queryFn: () => getPolicy(id) });
  const versionsQ = useQuery({ queryKey: [KEY, "versions", id, uid], queryFn: () => listVersions(id) });
  const policy = policyQ.data;
  // Audit names are for editors only.
  const auditIds = isEditor ? [policy?.updated_by_login, policy?.updated_by, policy?.updated_view_as,
    ...(versionsQ.data || []).flatMap((v) => [v.saved_by_login, v.saved_by, v.saved_view_as])] : [];
  const namesQ = useQuery({ queryKey: [KEY, "names", uid, auditIds.filter(Boolean).sort().join(",")], queryFn: () => listUserNames(auditIds), enabled: isEditor && auditIds.some(Boolean) });
  const names = namesQ.data || {};

  if (policyQ.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (policyQ.error) return <p role="alert" className="text-sm text-red-700">{explainPolicyError(policyQ.error)}</p>;
  if (!policy) return (
    <div className="space-y-3">
      <Button variant="outline" onClick={onBack}><ArrowLeft className="w-4 h-4 mr-1" /> All policies</Button>
      <p className="text-sm text-muted-foreground">That policy could not be found.</p>
    </div>
  );

  const pdfOf = (v) => downloadSecurityPolicyPdf({
    title: v.title, body: v.body, effectiveDate: v.effective_date, version: v.version, ownerName: policy.owner_name,
    note: v === policy ? null : `Older version. Replaced by a newer version of this policy.`,
  });

  return (
    <div className="space-y-5">
      <Button variant="outline" onClick={onBack}><ArrowLeft className="w-4 h-4 mr-1" /> All policies</Button>
      <Card>
        <CardContent className="p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold">{policy.title}</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Effective {formatPolicyDate(policy.effective_date)} · Version {policy.version} · Owner {policy.owner_name || "not set"} · Last updated {formatUpdatedAt(policy.updated_at)}
                {isEditor && policy.visibility ? ` · Seen by: ${VISIBILITY_SHORT[policy.visibility] || policy.visibility}` : ""}
              </p>
              {policy.change_note && <p className="text-sm mt-1"><span className="font-medium">Last change:</span> {policy.change_note}</p>}
              {isEditor && <p className="text-xs text-muted-foreground mt-1">{auditLine({ real: policy.updated_by_login, effective: policy.updated_by, viewAs: policy.updated_view_as }, names)}</p>}
            </div>
            <div className="flex gap-2 shrink-0">
              <Button variant="outline" onClick={() => pdfOf(policy)}><Download className="w-4 h-4 mr-1" /> Download PDF</Button>
              {isEditor && !isReadOnly && <Button onClick={() => setEditing(true)}><Pencil className="w-4 h-4 mr-1" /> Edit</Button>}
            </div>
          </div>
          <PolicyText text={policy.body} />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-5 space-y-3">
          <h3 className="font-semibold flex items-center gap-2"><History className="w-4 h-4" /> Version history</h3>
          {versionsQ.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : versionsQ.error ? (
            <p role="alert" className="text-sm text-red-700">{explainPolicyError(versionsQ.error)}</p>
          ) : (versionsQ.data || []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No older versions. This is the first version.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Version</TableHead><TableHead>Effective</TableHead><TableHead>Saved</TableHead>
                  <TableHead>What changed and why</TableHead>{isEditor && <TableHead>Saved by</TableHead>}<TableHead className="text-right"> </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {versionsQ.data.map((v) => (
                  <TableRow key={v.id}>
                    <TableCell>{v.version}</TableCell>
                    <TableCell>{formatPolicyDate(v.effective_date)}</TableCell>
                    <TableCell>{formatUpdatedAt(v.saved_at)}</TableCell>
                    <TableCell className="max-w-md whitespace-pre-wrap">{v.change_note || "First version"}</TableCell>
                    {isEditor && <TableCell className="text-xs">{auditLine({ real: v.saved_by_login, effective: v.saved_by, viewAs: v.saved_view_as }, names)}</TableCell>}
                    <TableCell className="text-right whitespace-nowrap">
                      <Button size="sm" variant="outline" onClick={() => setOpenVersion(v)}>Open</Button>{" "}
                      <Button size="sm" variant="outline" onClick={() => pdfOf(v)}><Download className="w-4 h-4 mr-1" /> PDF</Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {editing && (
        <EditDialog
          policy={policy}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); qc.invalidateQueries({ queryKey: [KEY] });
            qc.invalidateQueries({ queryKey: SECURITY_POLICY_ACCESS_KEY }); }}
        />
      )}
      {openVersion && (
        <Dialog open onOpenChange={(o) => { if (!o) setOpenVersion(null); }}>
          <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
            <DialogHeader><DialogTitle>{openVersion.title} — version {openVersion.version}</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">
              Effective {formatPolicyDate(openVersion.effective_date)} · Saved {formatUpdatedAt(openVersion.saved_at)}
              {openVersion.change_note ? ` · ${openVersion.change_note}` : ""}
            </p>
            <PolicyText text={openVersion.body} />
            <DialogFooter>
              <Button variant="outline" onClick={() => pdfOf(openVersion)}><Download className="w-4 h-4 mr-1" /> Download PDF</Button>
              <Button onClick={() => setOpenVersion(null)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

export default function SecurityPolicies() {
  const { user } = useAuth();
  const access = useSecurityPolicyAccess();
  const [params, setParams] = useSearchParams();
  const openId = params.get("policy");
  // The list is only requested once the database has said this login may use the
  // screen: nobody else triggers a request at all.
  const listQ = useQuery({ queryKey: [KEY, "list", user?.id ?? null], queryFn: listPolicies, enabled: access.showScreen });
  const rows = useMemo(() => listQ.data || [], [listQ.data]);

  // Layout already shows "Access Denied" for a refused path; this keeps the page
  // itself safe if it is ever rendered some other way.
  if (!access.seat) return <p className="p-6 text-sm text-muted-foreground">You do not have access to this page.</p>;
  if (access.isLoading) return <p className="p-6 text-sm text-muted-foreground">Loading…</p>;
  if (access.isError) return <p role="alert" className="p-6 text-sm text-red-700">Something went wrong. Please try again.</p>;
  // A login that can see no document gets no screen (Troy and Nina still get the empty state).
  if (!access.showScreen) return <p className="p-6 text-sm text-muted-foreground">You do not have access to this page.</p>;

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      <PageHeader title="Policies" description="Our written policies." />
      {access.isImpersonating && (
        <p role="status" className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          "View as" is on. This page always shows what YOUR own login can see, not what the person you are viewing as can see, and it cannot be edited while "View as" is on.
        </p>
      )}
      {openId ? (
        <PolicyDetail id={openId} onBack={() => setParams({})} isEditor={access.editor} />
      ) : listQ.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : listQ.error ? (
        <p role="alert" className="text-sm text-red-700">{explainPolicyError(listQ.error)}</p>
      ) : rows.length === 0 ? (
        <Card><CardContent className="p-8 text-center space-y-2">
          <FileText className="w-8 h-8 mx-auto text-muted-foreground" />
          <p className="font-medium">No policies have been added yet.</p>
          <p className="text-sm text-muted-foreground">Once policies are loaded, they will be listed here.</p>
        </CardContent></Card>
      ) : (
        <Card><CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Policy</TableHead><TableHead>Effective date</TableHead>
                <TableHead>Version</TableHead><TableHead>Last updated</TableHead>
                {access.editor && <TableHead>Seen by</TableHead>}
                <TableHead className="text-right"> </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.title}</TableCell>
                  <TableCell>{formatPolicyDate(r.effective_date)}</TableCell>
                  <TableCell>{r.version}</TableCell>
                  <TableCell>{formatUpdatedAt(r.updated_at)}</TableCell>
                  {access.editor && <TableCell>{VISIBILITY_SHORT[r.visibility] || r.visibility}</TableCell>}
                  <TableCell className="text-right"><Button size="sm" onClick={() => setParams({ policy: r.id })}>Open</Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent></Card>
      )}
    </div>
  );
}
