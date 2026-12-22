import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Plus, Pencil, Trash2, ClipboardList } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import { useAuth } from "@/lib/AuthContext";
import { todayLA } from "@/lib/dateLA";
import { listVisitsForHome, listResponsibleCandidates, saveVisit } from "@/lib/facilityVisitsApi";
import {
  VISIT_AGENCIES, CITATION_STATUSES, CITATION_REASON_GROUPS, OTHER_REASON, agencyLabel, citationState,
  visitSummary, emptyCitation, citationToForm, citationPayload, canAttachVisitDocuments, canRemoveCitation, dayBefore,
} from "@/lib/facilityVisits";

const selectCls = "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm";
const STATE_BADGE = {
  overdue: { text: "Overdue", cls: "bg-red-100 text-red-800" },
  due_soon: { text: "Due soon", cls: "bg-amber-100 text-amber-800" },
  open: { text: "Open", cls: "bg-slate-100 text-slate-700" },
  closed: { text: "Closed", cls: "bg-emerald-100 text-emerald-800" },
};

function fmt(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? `${m[2]}/${m[3]}/${m[1]}` : "";
}

function Field({ label, children, className = "" }) {
  return (
    <label className={`block text-sm ${className}`}>
      <span className="block mb-1 font-medium text-slate-700">{label}</span>
      {children}
    </label>
  );
}

function VisitDialog({ open, onClose, facilityId, visit, candidates, canRemove, canDocs, onSaved }) {
  const { toast } = useToast();
  const editing = Boolean(visit?.id);
  const [form, setForm] = useState(() => ({
    visit_date: visit?.visit_date || "", visit_agency: visit?.visit_agency || "licensing",
    cited: visit?.cited === true ? "yes" : visit?.cited === false ? "no" : "",
    notes: visit?.notes || "", lpa_name: visit?.lpa_name || "",
  }));
  const [cites, setCites] = useState(() => (visit?.deficiencies || []).map(citationToForm));
  const [removed, setRemoved] = useState([]);
  const [saving, setSaving] = useState(false);
  const setF = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }));
  const setC = (i, k) => (e) => setCites(cs => cs.map((c, j) => (j === i ? { ...c, [k]: e.target.value } : c)));

  async function submit() {
    if (!form.visit_date) return toast({ title: "Enter the visit date.", variant: "destructive" });
    if (!form.cited) return toast({ title: "Say whether the home was cited.", variant: "destructive" });
    const cited = form.cited === "yes";
    const payloads = [];
    if (cited) {
      if (!cites.length) return toast({ title: "Add at least one citation, or mark the visit as not cited.", variant: "destructive" });
      for (const c of cites) {
        const p = citationPayload(c);
        if (p.error) return toast({ title: p.error, variant: "destructive" });
        payloads.push(p.value);
      }
    }
    setSaving(true);
    try {
      const res = await saveVisit({
        facilityId, visitId: visit?.id || null,
        visit: { visit_date: form.visit_date, visit_agency: form.visit_agency, cited, notes: form.notes, lpa_name: form.lpa_name },
        citations: cited ? payloads : [], remove: removed,
      });
      toast({ title: "Visit saved.", description: res?.leadership_alerts ? "Leadership was notified of the citation." : undefined });
      onSaved(res);
    } catch (e) {
      toast({ title: "Could not save the visit.", description: e?.message || String(e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{editing ? "Edit visit" : "Add a licensing / ombudsman visit"}</DialogTitle></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Visit date"><Input type="date" value={form.visit_date} onChange={setF("visit_date")} /></Field>
          <Field label="Who visited">
            <select className={selectCls} value={form.visit_agency} onChange={setF("visit_agency")}>
              {VISIT_AGENCIES.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
            </select>
          </Field>
          <Field label="Cited or not cited">
            <select className={selectCls} value={form.cited} onChange={setF("cited")}>
              <option value="">Choose...</option>
              <option value="no">Not cited</option>
              <option value="yes">Cited</option>
            </select>
          </Field>
          <Field label="Inspector / ombudsman name (optional)"><Input value={form.lpa_name} onChange={setF("lpa_name")} /></Field>
          <Field label="Notes" className="sm:col-span-2"><Textarea rows={3} value={form.notes} onChange={setF("notes")} /></Field>
        </div>

        {form.cited === "yes" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-sm">Citations</h4>
              <Button type="button" size="sm" variant="outline" onClick={() => setCites(cs => [...cs, emptyCitation()])}>
                <Plus className="w-4 h-4 mr-1" /> Add citation
              </Button>
            </div>
            {cites.map((c, i) => {
              const hasTask = c.responsible && c.responsible !== "__typed__" && c.poc_due_date;
              return (
                <div key={c.id || `new-${i}`} className="rounded-lg border p-3 space-y-3 bg-slate-50">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Cited for">
                      <select className={selectCls} value={c.choice} onChange={setC(i, "choice")}>
                        <option value="">Choose a reason...</option>
                        {CITATION_REASON_GROUPS.map(g => (
                          <optgroup key={g.group} label={g.group}>
                            {g.items.map(r => <option key={r.title} value={r.title}>{r.section ? `${r.title} (${r.section})` : r.title}</option>)}
                          </optgroup>
                        ))}
                        <option value={OTHER_REASON}>Other (write in)</option>
                      </select>
                    </Field>
                    {c.choice === OTHER_REASON
                      ? <Field label="Write in what it was cited for"><Input value={c.other} onChange={setC(i, "other")} /></Field>
                      : <Field label="Regulation section (optional)"><Input value={c.section_cited} onChange={setC(i, "section_cited")} placeholder="Filled in for known reasons" /></Field>}
                    <Field label="What the citation said" className="sm:col-span-2">
                      <Textarea rows={2} value={c.deficiency_text} onChange={setC(i, "deficiency_text")} />
                    </Field>
                    <Field label="Plan of action" className="sm:col-span-2">
                      <Textarea rows={2} value={c.poc_text} onChange={setC(i, "poc_text")} />
                    </Field>
                    <Field label="Correction due date"><Input type="date" value={c.poc_due_date} onChange={setC(i, "poc_due_date")} /></Field>
                    <Field label="Who is responsible for the correction">
                      <select className={selectCls} value={c.responsible} onChange={setC(i, "responsible")}>
                        <option value="">Nobody chosen</option>
                        {candidates.map(p => <option key={p.user_id} value={p.user_id}>{p.display_name}</option>)}
                        <option value="__typed__">Other (type a name)</option>
                      </select>
                    </Field>
                    {c.responsible === "__typed__" && (
                      <Field label="Name"><Input value={c.responsible_name} onChange={setC(i, "responsible_name")} /></Field>
                    )}
                    {editing && c.id && (
                      <Field label="Status">
                        <select className={selectCls} value={c.status} onChange={setC(i, "status")}>
                          {CITATION_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                        </select>
                      </Field>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      {hasTask
                        ? `A task goes to that person, due ${fmt(dayBefore(c.poc_due_date))} (the day before).`
                        : "Pick a person from the list and a due date to create a task."}
                    </span>
                    {(!c.id || canRemove) && (
                      <Button type="button" size="sm" variant="ghost" className="text-red-600"
                        onClick={() => { if (c.id) setRemoved(r => [...r, c.id]); setCites(cs => cs.filter((_, j) => j !== i)); }}>
                        <Trash2 className="w-4 h-4 mr-1" /> Remove
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {editing && canDocs && (
          <FacilityDocuments facilityId={facilityId} entityType="licensing_visit" entityId={visit.id} title="Visit documents" />
        )}
        {editing && !canDocs && (
          <p className="text-xs text-muted-foreground">To attach the report or letter from this visit, ask a Team Lead or the Home Director.</p>
        )}
        {!editing && canDocs && (
          <p className="text-xs text-muted-foreground">Save the visit first, then reopen it to upload the report, citation or plan of correction.</p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function FacilityVisitsTab({ careHome }) {
  const facilityId = careHome?.facility_id || null;
  const { functionalRole } = useAuth();
  const qc = useQueryClient();
  const today = todayLA();
  const [dialog, setDialog] = useState(null); // { visit } | null
  const canDocs = canAttachVisitDocuments(functionalRole);
  const canRemove = canRemoveCitation(functionalRole);

  const visitsQ = useQuery({ queryKey: ["facility-visits", facilityId], enabled: !!facilityId, queryFn: () => listVisitsForHome(facilityId) });
  const candQ = useQuery({ queryKey: ["facility-visit-candidates", facilityId], enabled: !!facilityId, queryFn: () => listResponsibleCandidates(facilityId) });
  const visits = visitsQ.data || [];
  const candidates = candQ.data || [];
  const nameById = useMemo(() => new Map(candidates.map(p => [p.user_id, p.display_name])), [candidates]);
  const summary = visitSummary(visits, today);

  if (!facilityId) return <p className="text-sm text-muted-foreground py-6 text-center">This home is not linked to a facility.</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold flex items-center gap-2"><ClipboardList className="w-4 h-4" /> Licensing &amp; Ombudsman Visits</h3>
          <p className="text-xs text-muted-foreground">Log every visit. If the home is cited, each citation gets a person, a plan and a due date, and that person gets a task due the day before.</p>
        </div>
        <Button onClick={() => setDialog({ visit: null })}><Plus className="w-4 h-4 mr-1" /> Add visit</Button>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        <Badge variant="outline">{visits.length} visit{visits.length === 1 ? "" : "s"}</Badge>
        <Badge className="bg-slate-100 text-slate-700">{summary.open} open citation{summary.open === 1 ? "" : "s"}</Badge>
        {summary.overdue > 0 && <Badge className="bg-red-100 text-red-800">{summary.overdue} overdue</Badge>}
        {summary.dueSoon > 0 && <Badge className="bg-amber-100 text-amber-800">{summary.dueSoon} due within 7 days</Badge>}
      </div>

      {visitsQ.isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
      {visitsQ.isError && <p className="text-sm text-red-600">Could not load the visits. Try again in a moment.</p>}
      {!visitsQ.isLoading && !visitsQ.isError && visits.length === 0 && (
        <p className="text-sm text-muted-foreground py-6 text-center">No visits logged for this home yet.</p>
      )}

      <div className="space-y-3">
        {visits.map(v => (
          <div key={v.id} className="rounded-lg border bg-white p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{fmt(v.visit_date)}</span>
                <Badge variant="outline">{agencyLabel(v.visit_agency)}</Badge>
                {v.cited === true && <Badge className="bg-red-100 text-red-800">Cited</Badge>}
                {v.cited === false && <Badge className="bg-emerald-100 text-emerald-800">Not cited</Badge>}
                {v.cited == null && <Badge variant="outline">Older entry</Badge>}
              </div>
              <Button size="sm" variant="ghost" onClick={() => setDialog({ visit: v })}><Pencil className="w-4 h-4 mr-1" /> Edit</Button>
            </div>
            {v.notes && <p className="text-sm text-slate-600 whitespace-pre-line">{v.notes}</p>}
            {(v.deficiencies || []).map(c => {
              const st = STATE_BADGE[citationState(c, today)];
              const who = nameById.get(c.responsible_user_id) || c.responsible_name || (c.responsible_user_id ? "Assigned" : "Nobody yet");
              return (
                <div key={c.id} className="rounded-md bg-slate-50 p-2 text-sm space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{c.regulation_title}</span>
                    {c.section_cited && <span className="text-xs text-muted-foreground">({c.section_cited})</span>}
                    <Badge className={st.cls}>{st.text}</Badge>
                    {c.status !== "open" && <Badge variant="outline">{CITATION_STATUSES.find(s => s.value === c.status)?.label || c.status}</Badge>}
                  </div>
                  {c.deficiency_text && <p className="text-slate-600">{c.deficiency_text}</p>}
                  {c.poc_text && <p><span className="text-muted-foreground">Plan:</span> {c.poc_text}</p>}
                  <p className="text-xs text-muted-foreground">
                    Correction due {c.poc_due_date ? fmt(c.poc_due_date) : "not set"} · Responsible: {who}
                    {c.task_id && <> · <Link className="underline" to={`/tasks?task=${c.task_id}`} target="_blank">Open task</Link></>}
                  </p>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {dialog && (
        <VisitDialog
          key={dialog.visit?.id || "new"}
          open
          facilityId={facilityId}
          visit={dialog.visit}
          candidates={candidates}
          canRemove={canRemove}
          canDocs={canDocs}
          onClose={() => setDialog(null)}
          onSaved={() => { setDialog(null); qc.invalidateQueries({ queryKey: ["facility-visits", facilityId] }); qc.invalidateQueries({ queryKey: ["tasks"] }); }}
        />
      )}
    </div>
  );
}
