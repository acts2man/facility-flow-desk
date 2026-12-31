import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import PenaltyFileLinks from "@/components/carehome/PenaltyFileLinks";
import { Plus, Pencil, Trash2, ClipboardList, Camera, Paperclip, X, ScanLine, AlertTriangle, Gavel, ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import VisitPocSection from "@/components/carehome/VisitPocSection";
import CorrectionEmailPanel from "@/components/carehome/CorrectionEmailPanel";
import { visitTakesCorrectionEmail } from "@/lib/visitCorrectionEmail";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import { useAuth } from "@/lib/AuthContext";
import { todayLA } from "@/lib/dateLA";
import {
  listVisitsForHome, listResponsibleCandidates, saveVisit, attachVisitFiles, listOnsiteCandidates, listVisitOnsite, setVisitOnsite,
  scanVisitReport, attachUploadedVisitFiles, listPenaltiesForHome, attachPenaltyFiles, deleteVisit, sortVisitsByDate, fetchRepeatWindowMonths,
} from "@/lib/facilityVisitsApi";
import {
  VISIT_AGENCIES, CITATION_STATUSES, CITATION_REASON_GROUPS, OTHER_REASON, agencyLabel, citationState,
  visitSummary, emptyCitation, citationToForm, citationPayload, canAttachVisitDocuments, canRemoveCitation,
  CITATION_TYPES, citationTaskDue, responsibleKey, applyReportRead, citationTypeLabel, findRepeatCitation,
  penaltyPayload, PENALTY_STATUS_LABEL, CLOSED_CITATION_STATUSES, VIOLATION_SUGGESTIONS, repeatWindowMonths,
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

const SHOWN_AS = { licensee: "Licensee", administrator: "Administrator", caregiver: "Caregiver" };

/** A Take photo + Add files pair that adds every picked file to a list (both allow several). */
function FilePickers({ onAdd, photoLabel = "Take photo", accept = "image/*,application/pdf,.doc,.docx" }) {
  const add = (e) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = "";
    if (picked.length) onAdd(picked);
  };
  return (
    <div className="flex gap-2">
      <label className="inline-flex items-center gap-1 rounded-md border bg-white px-3 h-8 text-sm cursor-pointer hover:bg-slate-50">
        <Camera className="w-4 h-4" /> {photoLabel}
        <input type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={add} />
      </label>
      <label className="inline-flex items-center gap-1 rounded-md border bg-white px-3 h-8 text-sm cursor-pointer hover:bg-slate-50">
        <Paperclip className="w-4 h-4" /> Add files
        <input type="file" multiple accept={accept} className="hidden" onChange={add} />
      </label>
    </div>
  );
}

function PickedFiles({ files, onRemove, empty }) {
  if (!files.length) return empty ? <p className="text-xs text-muted-foreground">{empty}</p> : null;
  return (
    <ul className="text-sm space-y-1">
      {files.map((f, i) => (
        <li key={`${f.name}-${i}`} className="flex items-center justify-between rounded border bg-white px-2 py-1">
          <span className="truncate">{f.name || "photo"}</span>
          <button type="button" className="text-slate-500 hover:text-red-600" aria-label={`Remove ${f.name}`}
            onClick={() => onRemove(i)}><X className="w-4 h-4" /></button>
        </li>
      ))}
    </ul>
  );
}

export function VisitDialog({ open, onClose, facilityId, visit, candidates, onsiteCandidates = [], canRemove, canDocs, onSaved, earlier = [], penalty = null, repeatMonths = 6 }) {
  const { toast } = useToast();
  const violationOptions = useMemo(() => [...new Set([...VIOLATION_SUGGESTIONS, ...earlier.map(e => e.violation).filter(Boolean)])], [earlier]);
  const editing = Boolean(visit?.id);
  const [form, setForm] = useState(() => ({
    visit_date: visit?.visit_date || "", visit_agency: visit?.visit_agency || "licensing",
    cited: visit?.cited === true ? "yes" : visit?.cited === false ? "no" : "",
    notes: visit?.notes || "", lpa_name: visit?.lpa_name || "",
  }));
  const [cites, setCites] = useState(() => (visit?.deficiencies || []).map(citationToForm));
  // Civil penalty (owner request 2026-12-29): asked on every licensing visit. The notice photo is attached in the moment.
  const [pen, setPen] = useState(() => ({
    imposed: penalty && penalty.status !== "cancelled" ? "yes" : (visit?.civil_penalty_imposed === false ? "no" : ""),
    amount: penalty?.amount != null ? String(penalty.amount) : "", due_date: penalty?.due_date || "", notes: penalty?.notes || "",
  }));
  const [noticeFiles, setNoticeFiles] = useState([]);
  const [invoiceFiles, setInvoiceFiles] = useState([]);
  const penaltyPaid = penalty?.status === "paid";
  const penaltyLive = penalty && penalty.status !== "cancelled";
  const hasNotice = (penalty?.files || []).some(f => f.kind === "notice");
  const [removed, setRemoved] = useState([]);
  const [saving, setSaving] = useState(false);
  const [files, setFiles] = useState([]); // picked on this form, uploaded once the visit is saved
  const [scanned, setScanned] = useState([]); // scanned reports, already uploaded; attached to the visit after Save
  const [scanning, setScanning] = useState(false);
  async function scanReport(e) {
    const file = (e.target.files || [])[0];
    e.target.value = "";
    if (!file) return;
    setScanning(true);
    try {
      const r = await scanVisitReport({ facilityId, file });
      if (r.path) setScanned(list => [...list, { path: r.path, name: r.file?.name || file.name, type: r.file?.type || file.type, size: r.file?.size ?? file.size }]);
      if (!r.ok) {
        toast({ title: "Could not fill the form from that scan.", description: r.message, variant: "destructive" });
        return;
      }
      const out = applyReportRead(form, cites, r.read);
      setForm(out.form);
      setCites(out.cites);
      toast({
        title: out.added ? `Filled in ${out.added} citation${out.added === 1 ? "" : "s"} from the report.` : "Filled in what the report shows.",
        description: `Check every box against the report before you save${r.read.confidence === "low" ? " (the scan was hard to read)" : ""}. Pick who is responsible yourself.`,
      });
    } finally {
      setScanning(false);
    }
  }
  // Who was on site: staff ids. For an existing visit the saved list is read once and then edited here.
  const [onsite, setOnsite] = useState(null);
  const onsiteQ = useQuery({
    queryKey: ["facility-visit-onsite", visit?.id], enabled: Boolean(visit?.id),
    queryFn: () => listVisitOnsite(visit.id),
  });
  const onsiteIds = onsite ?? (onsiteQ.data || []).map(p => p.staff_id);
  const onsiteChoices = useMemo(() => {
    const seen = new Set(onsiteCandidates.map(p => p.staff_id));
    // Keep a person saved earlier who has since left the home.
    const extra = (onsiteQ.data || []).filter(p => !seen.has(p.staff_id));
    return [...onsiteCandidates, ...extra];
  }, [onsiteCandidates, onsiteQ.data]);
  const toggleOnsite = (id) => setOnsite(() => (onsiteIds.includes(id) ? onsiteIds.filter(x => x !== id) : [...onsiteIds, id]));
  const respChoices = useMemo(() => candidates.filter(p => responsibleKey(p)), [candidates]);
  const noLogin = (key) => key.startsWith("s:");
  const setF = (k) => (e) => {
    const value = e.target.value;
    setForm(f => ({ ...f, [k]: value }));
    // Choosing "Cited" opens the first citation box right away (owner request 2026-12-29).
    if (k === "cited" && value === "yes") setCites(cs => (cs.length ? cs : [emptyCitation()]));
  };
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
    const isLicensing = form.visit_agency === "licensing";
    if (isLicensing && !pen.imposed) return toast({ title: "Say whether a civil penalty was imposed.", variant: "destructive" });
    const pp = isLicensing ? penaltyPayload(pen, form.visit_agency) : { value: undefined };
    if (pp.error) return toast({ title: pp.error, variant: "destructive" });
    if (pp.value?.imposed && !hasNotice && !noticeFiles.length) {
      return toast({ title: "Take a photo of the civil penalty notice (or add the file).", description: "It shows where to mail the payment.", variant: "destructive" });
    }
    setSaving(true);
    try {
      const res = await saveVisit({
        facilityId, visitId: visit?.id || null,
        visit: {
          visit_date: form.visit_date, visit_agency: form.visit_agency, cited, notes: form.notes, lpa_name: form.lpa_name,
          ...(pp.value ? { civil_penalty: pp.value } : {}),
        },
        citations: cited ? payloads : [], remove: removed,
      });
      const penaltyId = res?.civil_penalty_id || penalty?.id || null;
      if (penaltyId && pp.value?.imposed) {
        for (const [kind, list] of [["notice", noticeFiles], ["invoice", invoiceFiles]]) {
          if (!list.length) continue;
          const up = await attachPenaltyFiles({ facilityId, penaltyId, kind, files: list });
          if (up.failed.length) {
            toast({
              title: `The visit saved, but ${up.failed.length} penalty ${kind} file(s) did not upload.`,
              description: up.failed.map(f => `${f.name}: ${f.message}`).join("; "), variant: "destructive",
            });
          }
        }
      }
      let fileNote;
      if (onsite !== null && res?.visit_id) {
        try {
          await setVisitOnsite(res.visit_id, onsite);
        } catch (e) {
          toast({ title: "The visit saved, but who was on site did not.", description: e?.message || String(e), variant: "destructive" });
        }
      }
      if (scanned.length && res?.visit_id) {
        const sc = await attachUploadedVisitFiles({ visitId: res.visit_id, uploads: scanned });
        if (sc.failed.length) {
          toast({ title: "The scanned report did not attach.", description: sc.failed.map(f => `${f.name}: ${f.message}`).join("; "), variant: "destructive" });
        }
      }
      if (files.length && res?.visit_id) {
        const up = await attachVisitFiles({ facilityId, visitId: res.visit_id, files });
        if (up.failed.length) {
          toast({
            title: `${up.failed.length} file(s) did not upload.`,
            description: up.failed.map(f => `${f.name}: ${f.message}`).join("; "),
            variant: "destructive",
          });
        }
        if (up.added) fileNote = `${up.added} file(s) attached.`;
      }
      const notes = [
        res?.leadership_alerts ? "Leadership was notified of the citation." : null,
        res?.repeat_citations ? `${res.repeat_citations} repeat citation(s): a repeat within ${repeatMonths} months brings an immediate civil penalty.` : null,
        res?.civil_penalty_id && !penalty ? "A task to watch the mail for the penalty invoice was created." : null,
        fileNote,
      ].filter(Boolean).join(" ");
      toast({ title: "Visit saved.", description: notes || undefined });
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
        <div className="rounded-lg border border-dashed p-3 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
          <div className="text-sm">
            <p className="font-medium flex items-center gap-1"><ScanLine className="w-4 h-4" /> Fill from a scanned report</p>
            <p className="text-xs text-muted-foreground">Scan or pick the licensing / ombudsman report. The CRM fills in what it can read; you check it and press Save. The report is attached to the visit.</p>
          </div>
          <div className="flex gap-2">
            <label className={`inline-flex items-center gap-1 rounded-md border bg-white px-3 h-8 text-sm ${scanning ? "opacity-50" : "cursor-pointer hover:bg-slate-50"}`}>
              <Camera className="w-4 h-4" /> {scanning ? "Reading..." : "Scan report"}
              <input type="file" accept="image/*" capture="environment" className="hidden" disabled={scanning} onChange={scanReport} />
            </label>
            <label className={`inline-flex items-center gap-1 rounded-md border bg-white px-3 h-8 text-sm ${scanning ? "opacity-50" : "cursor-pointer hover:bg-slate-50"}`}>
              <Paperclip className="w-4 h-4" /> Choose file
              <input type="file" accept="image/*,application/pdf" className="hidden" disabled={scanning} onChange={scanReport} />
            </label>
          </div>
          {scanned.length > 0 && (
            <p className="w-full text-xs text-muted-foreground">Will be attached: {scanned.map(f => f.name || "report").join(", ")}</p>
          )}
        </div>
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
              const taskDue = citationTaskDue(c.deficiency_type, c.poc_due_date);
              const chosen = respChoices.find(p => responsibleKey(p) === c.responsible);
              const taskTo = !c.responsible || c.responsible === "__typed__" || noLogin(c.responsible) || (chosen && chosen.takes_tasks === false)
                ? "the home's overseer (or the Home Director if the home has none taking tasks)" : "that person";
              const repeat = findRepeatCitation(c.violation, form.visit_date, visit?.id, earlier, repeatMonths);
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
                    {c.choice === OTHER_REASON && (
                      <Field label="Write in what it was cited for"><Input value={c.other} onChange={setC(i, "other")} /></Field>
                    )}
                    <Field label="Exact violation" className="sm:col-span-2">
                      <Input value={c.violation} onChange={setC(i, "violation")} list={`visit-violations-${i}`}
                        placeholder="For example: TB test missing" maxLength={300} />
                      <datalist id={`visit-violations-${i}`}>
                        {violationOptions.map(v => <option key={v} value={v} />)}
                      </datalist>
                      <span className="block mt-1 text-xs text-muted-foreground">
                        Repeats are found by this, not by the code section: the same violation again within {repeatMonths} months is a repeat.
                      </span>
                    </Field>
                    <Field label="Regulation section (optional)"><Input value={c.section_cited} onChange={setC(i, "section_cited")} placeholder="Filled in for known reasons" /></Field>
                    <Field label="What the citation said" className="sm:col-span-2">
                      <Textarea rows={2} value={c.deficiency_text} onChange={setC(i, "deficiency_text")} />
                    </Field>
                    <Field label="Plan of action" className="sm:col-span-2">
                      <Textarea rows={2} value={c.poc_text} onChange={setC(i, "poc_text")} />
                    </Field>
                    <Field label="Citation type">
                      <select className={selectCls} value={c.deficiency_type} onChange={setC(i, "deficiency_type")}>
                        <option value="">Choose...</option>
                        {CITATION_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                      </select>
                    </Field>
                    <Field label="Correction due date"><Input type="date" value={c.poc_due_date} onChange={setC(i, "poc_due_date")} /></Field>
                    <Field label="Who is responsible for the correction">
                      <select className={selectCls} value={c.responsible} onChange={setC(i, "responsible")}>
                        <option value="">Nobody chosen</option>
                        {respChoices.map(p => (
                          <option key={responsibleKey(p)} value={responsibleKey(p)}>
                            {p.display_name} ({p.role === "overseer" ? "Overseer" : "Administrator"}
                            {!p.user_id ? ", no CRM login" : p.takes_tasks === false ? ", not taking tasks yet" : ""})
                          </option>
                        ))}
                        {c.responsible === "__typed__" && <option value="__typed__">{c.responsible_name || "Typed name"} (typed earlier)</option>}
                      </select>
                      {respChoices.length === 0 && (
                        <span className="block mt-1 text-xs text-muted-foreground">No overseer or administrator is listed for this home yet, so the task goes to the Home Director.</span>
                      )}
                    </Field>
                    {editing && c.id && (
                      <Field label="Status">
                        <select className={selectCls} value={c.status} onChange={setC(i, "status")}>
                          {CITATION_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                        </select>
                      </Field>
                    )}
                  </div>
                  {repeat && (
                    <p className="flex items-start gap-1 rounded bg-amber-50 border border-amber-200 px-2 py-1 text-xs text-amber-900">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      Repeat of the same violation on {fmt(repeat.visit_date)}. A repeat within {repeatMonths} months brings an immediate civil penalty: answer the civil penalty question below.
                    </p>
                  )}
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      {!c.poc_due_date || !c.deficiency_type
                        ? "Pick the type and a correction due date to create a task."
                        : `A task goes to ${taskTo}, due ${fmt(taskDue)}${c.deficiency_type === "type_a" ? " (Type A: the same day)" : " (the day before)"}.`}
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

        {form.visit_agency === "licensing" && (
          <div className="space-y-2 rounded-lg border p-3">
            <h4 className="font-semibold text-sm flex items-center gap-1"><Gavel className="w-4 h-4" /> Civil penalty</h4>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Was a civil penalty imposed?">
                <select className={selectCls} value={pen.imposed} disabled={penaltyPaid}
                  onChange={(e) => { const value = e.target.value; setPen(p => ({ ...p, imposed: value })); }}>
                  <option value="">Choose...</option>
                  <option value="no" disabled={Boolean(penaltyLive) && !canRemove}>No</option>
                  <option value="yes">Yes</option>
                </select>
              </Field>
              {pen.imposed === "yes" && (
                <>
                  <Field label="Amount ($)">
                    <Input inputMode="decimal" value={pen.amount} disabled={penaltyPaid}
                      onChange={(e) => { const value = e.target.value; setPen(p => ({ ...p, amount: value })); }} placeholder="e.g. 150.00" />
                  </Field>
                  <Field label="Payment due date">
                    <Input type="date" value={pen.due_date} disabled={penaltyPaid}
                      onChange={(e) => { const value = e.target.value; setPen(p => ({ ...p, due_date: value })); }} />
                  </Field>
                  <Field label="Notes (optional)">
                    <Input value={pen.notes} disabled={penaltyPaid}
                      onChange={(e) => { const value = e.target.value; setPen(p => ({ ...p, notes: value })); }} />
                  </Field>
                </>
              )}
            </div>
            {pen.imposed === "yes" && (
              <div className="space-y-2">
                {penaltyLive && (
                  <div className="space-y-1">
                    <p className="text-xs"><Badge variant="outline">{PENALTY_STATUS_LABEL[penalty.status] || penalty.status}</Badge></p>
                    <PenaltyFileLinks files={penalty.files || []} />
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-sm">Penalty notice {hasNotice ? "(already attached; add more if needed)" : "(required: it shows where to mail the payment)"}</p>
                  <FilePickers photoLabel="Photo of notice" onAdd={(list) => setNoticeFiles(fs => [...fs, ...list])} />
                </div>
                <PickedFiles files={noticeFiles} onRemove={(i) => setNoticeFiles(fs => fs.filter((_, j) => j !== i))} />
                {penaltyLive && (
                  <>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <p className="text-sm">Penalty invoice (when it comes in the mail)</p>
                      <FilePickers photoLabel="Photo of invoice" onAdd={(list) => setInvoiceFiles(fs => [...fs, ...list])} />
                    </div>
                    <PickedFiles files={invoiceFiles} onRemove={(i) => setInvoiceFiles(fs => fs.filter((_, j) => j !== i))} />
                  </>
                )}
                <p className="text-xs text-muted-foreground">
                  After you save, the home's overseer gets a task to watch the mail for the invoice, due 30 days after the visit.
                  When she marks it done, accounting gets a task to pay it from the Civil Penalties page.
                </p>
              </div>
            )}
          </div>
        )}

        <div className="space-y-2">
          <h4 className="font-semibold text-sm">Who was on site during the visit</h4>
          {onsiteChoices.length === 0 ? (
            <p className="text-xs text-muted-foreground">No licensee, administrator or caregiver is listed as staff at this home yet.</p>
          ) : (
            <div className="grid gap-1 sm:grid-cols-2">
              {onsiteChoices.map(p => (
                <label key={p.staff_id} className="flex items-center gap-2 text-sm rounded border bg-white px-2 py-1">
                  <input type="checkbox" checked={onsiteIds.includes(p.staff_id)} onChange={() => toggleOnsite(p.staff_id)} />
                  <span className="truncate">{p.display_name}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{SHOWN_AS[p.shown_as] || ""}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {visit?.id && <VisitPocSection visitId={visit.id} />}

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h4 className="font-semibold text-sm">Photos and documents</h4>
            <FilePickers onAdd={(list) => setFiles(fs => [...fs, ...list])} />
          </div>
          <PickedFiles files={files} onRemove={(i) => setFiles(fs => fs.filter((_, j) => j !== i))}
            empty="The report, the citation letter, the plan of correction or photos. Take or add as many as you need; they are attached when you press Save." />
          {editing && (
            <FacilityDocuments facilityId={facilityId} entityType="licensing_visit" entityId={visit.id}
              title="Already attached" readOnly={!canDocs} emptyText="Nothing attached to this visit yet." />
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * One visit in the list. Collapsed: just the header line (date, agency, cited, citation count, penalty). A click on the
 * header shows everything: notes, evaluator, who was on site, each citation, the civil penalty and every file, each file
 * openable (private bucket, signed on click). Owner request 2026-12-29.
 */
export function VisitRow({ v, facilityId, today, penalty, nameById, earlier, canDocs, canDelete, expanded, onToggle, onEdit, onDelete }) {
  const cites = v.deficiencies || [];
  const openCount = cites.filter(c => !CLOSED_CITATION_STATUSES.includes(c.status)).length;
  const livePenalty = penalty && penalty.status !== "cancelled" ? penalty : null;
  const onsiteQ = useQuery({
    queryKey: ["facility-visit-onsite", v.id], enabled: expanded,
    queryFn: () => listVisitOnsite(v.id),
  });
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <div className="rounded-lg border bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 p-3">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex flex-1 min-w-0 flex-wrap items-center gap-2 text-left"
        >
          <Chevron className="w-4 h-4 shrink-0 text-muted-foreground" />
          <span className="font-medium">{fmt(v.visit_date)}</span>
          <Badge variant="outline">{agencyLabel(v.visit_agency)}</Badge>
          {v.cited === true && <Badge className="bg-red-100 text-red-800">Cited</Badge>}
          {v.cited === false && <Badge className="bg-emerald-100 text-emerald-800">Not cited</Badge>}
          {v.cited == null && <Badge variant="outline">Older entry</Badge>}
          {cites.length > 0 && (
            <span className="text-xs text-muted-foreground">
              {cites.length} citation{cites.length === 1 ? "" : "s"}{openCount ? ` · ${openCount} open` : ""}
            </span>
          )}
          {livePenalty && (
            <Badge className="bg-orange-100 text-orange-800">
              Civil penalty ${Number(livePenalty.amount).toFixed(2)} · {PENALTY_STATUS_LABEL[livePenalty.status] || livePenalty.status}
            </Badge>
          )}
        </button>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={onEdit}><Pencil className="w-4 h-4 mr-1" /> Edit</Button>
          {canDelete && (
            <Button size="sm" variant="ghost" className="text-red-700 hover:text-red-800" onClick={onDelete} aria-label="Delete visit">
              <Trash2 className="w-4 h-4" />
            </Button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="border-t p-3 space-y-3 text-sm">
          {v.notes && <p className="text-slate-600 whitespace-pre-line">{v.notes}</p>}
          <div className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
            {v.lpa_name && <p>Evaluator: <span className="text-slate-700">{v.lpa_name}</span></p>}
            <p>
              On site: <span className="text-slate-700">
                {onsiteQ.isLoading ? "..." : (onsiteQ.data || []).map(p => p.display_name).join(", ") || "Not recorded"}
              </span>
            </p>
          </div>

          {cites.length > 0 && (
            <div className="space-y-2">
              {cites.map(c => {
                const st = STATE_BADGE[citationState(c, today)];
                const who = nameById.get(c.responsible_user_id) || c.responsible_name || (c.responsible_user_id || c.responsible_staff_id ? "Assigned" : "Nobody yet");
                const typeLabel = citationTypeLabel(c.deficiency_type);
                const rep = c.repeat_of_deficiency_id ? earlier.find(e => e.id === c.repeat_of_deficiency_id) : null;
                return (
                  <div key={c.id} className="rounded-md bg-slate-50 p-2 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{c.regulation_title}</span>
                      {c.section_cited && <span className="text-xs text-muted-foreground">({c.section_cited})</span>}
                      {typeLabel && <Badge variant="outline">{typeLabel}</Badge>}
                      {c.repeat_of_deficiency_id && <Badge className="bg-amber-100 text-amber-900">Repeat{rep ? ` of ${fmt(rep.visit_date)}` : ""}</Badge>}
                      <Badge className={st.cls}>{st.text}</Badge>
                      {c.status !== "open" && <Badge variant="outline">{CITATION_STATUSES.find(s => s.value === c.status)?.label || c.status}</Badge>}
                    </div>
                    {c.violation && <p><span className="text-muted-foreground">Violation:</span> {c.violation}</p>}
                    {c.deficiency_text && <p className="text-slate-600">{c.deficiency_text}</p>}
                    {c.poc_text && <p><span className="text-muted-foreground">Plan:</span> {c.poc_text}</p>}
                    <p className="text-xs text-muted-foreground">
                      Correction due {c.poc_due_date ? fmt(c.poc_due_date) : "not set"} · Responsible: {who}
                      {c.task_id
                        ? <> · <Link className="underline" to={`/tasks?task=${c.task_id}`} target="_blank">Open task</Link></>
                        : <> · No task yet</>}
                    </p>
                    {visitTakesCorrectionEmail(v) && <CorrectionEmailPanel visit={v} citation={c} facilityId={facilityId} />}
                  </div>
                );
              })}
            </div>
          )}

          {livePenalty && (
            <div className="rounded-md bg-orange-50 p-2 space-y-1">
              <p className="font-medium flex items-center gap-1"><Gavel className="w-4 h-4" /> Civil penalty</p>
              <p className="text-xs text-muted-foreground">
                ${Number(livePenalty.amount).toFixed(2)} · due {livePenalty.due_date ? fmt(livePenalty.due_date) : "not set"} · {PENALTY_STATUS_LABEL[livePenalty.status] || livePenalty.status}
              </p>
              {livePenalty.notes && <p className="text-slate-600">{livePenalty.notes}</p>}
              <PenaltyFileLinks files={livePenalty.files || []} />
            </div>
          )}

          <div>
            <p className="text-xs font-medium text-muted-foreground mb-1">Report, photos and files</p>
            <FacilityDocuments facilityId={facilityId} entityType="licensing_visit" entityId={v.id} readOnly={!canDocs} />
          </div>
        </div>
      )}
    </div>
  );
}

export default function FacilityVisitsTab({ careHome }) {
  const facilityId = careHome?.facility_id || null;
  const { functionalRole } = useAuth();
  const qc = useQueryClient();
  const today = todayLA();
  const [dialog, setDialog] = useState(null); // { visit } | null
  const [openId, setOpenId] = useState(null); // the one visit shown in full
  const [deleting, setDeleting] = useState(null); // visit waiting for the delete confirm
  const [deletingBusy, setDeletingBusy] = useState(false);
  const { toast } = useToast();
  const canDocs = canAttachVisitDocuments(functionalRole);
  const canRemove = canRemoveCitation(functionalRole);

  const visitsQ = useQuery({ queryKey: ["facility-visits", facilityId], enabled: !!facilityId, queryFn: () => listVisitsForHome(facilityId) });
  const candQ = useQuery({ queryKey: ["facility-visit-candidates", facilityId], enabled: !!facilityId, queryFn: () => listResponsibleCandidates(facilityId) });
  const penaltiesQ = useQuery({ queryKey: ["facility-visit-penalties", facilityId], enabled: !!facilityId, queryFn: () => listPenaltiesForHome(facilityId) });
  const penaltyByVisit = useMemo(() => new Map((penaltiesQ.data || []).map(p => [p.visit_id, p])), [penaltiesQ.data]);
  const windowQ = useQuery({ queryKey: ["citation-repeat-window"], queryFn: fetchRepeatWindowMonths, staleTime: 5 * 60 * 1000 });
  const repeatMonths = repeatWindowMonths(windowQ.data);
  const onsiteCandQ = useQuery({ queryKey: ["facility-visit-onsite-candidates", facilityId], enabled: !!facilityId, queryFn: () => listOnsiteCandidates(facilityId) });
  const visits = useMemo(() => sortVisitsByDate(visitsQ.data || []), [visitsQ.data]);
  const candidates = candQ.data || [];
  const nameById = useMemo(() => new Map(candidates.filter(p => p.user_id).map(p => [p.user_id, p.display_name])), [candidates]);
  const summary = visitSummary(visits, today);
  const earlier = useMemo(() => visits.flatMap(v => (v.deficiencies || []).map(c => ({
    visit_id: v.id, visit_date: v.visit_date, regulation_title: c.regulation_title, violation: c.violation || "", id: c.id,
  }))), [visits]);

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeletingBusy(true);
    try {
      const r = await deleteVisit(deleting.id);
      if (!r?.ok) {
        toast({ title: "The visit was not deleted.", description: r?.error || "Try again in a moment.", variant: "destructive" });
        return;
      }
      toast({
        title: "Visit deleted.",
        description: [
          r.tasks_cancelled ? `${r.tasks_cancelled} open task${r.tasks_cancelled === 1 ? "" : "s"} cancelled.` : null,
          r.files_left ? `${r.files_left} file${r.files_left === 1 ? "" : "s"} could not be removed from storage; they stay private.` : null,
        ].filter(Boolean).join(" ") || undefined,
      });
      setDeleting(null);
      if (openId === deleting.id) setOpenId(null);
      qc.invalidateQueries({ queryKey: ["facility-visits", facilityId] });
      qc.invalidateQueries({ queryKey: ["facility-visit-penalties", facilityId] });
      qc.invalidateQueries({ queryKey: ["facility-documents"] });
      qc.invalidateQueries({ queryKey: ["tasks"] });
    } catch (e) {
      toast({ title: "The visit was not deleted.", description: e?.message || String(e), variant: "destructive" });
    } finally {
      setDeletingBusy(false);
    }
  };

  if (!facilityId) return <p className="text-sm text-muted-foreground py-6 text-center">This home is not linked to a facility.</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold flex items-center gap-2"><ClipboardList className="w-4 h-4" /> Licensing &amp; Ombudsman Visits</h3>
          <p className="text-xs text-muted-foreground">Log every visit. If the home is cited, each citation gets a person, a plan and a due date, and that person gets a task (Type A: due on the correction date; Type B and technical violations: the day before). Licensing visits also say whether a civil penalty was imposed.</p>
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

      <div className="space-y-2">
        {visits.map(v => (
          <VisitRow
            key={v.id}
            v={v}
            facilityId={facilityId}
            today={today}
            penalty={penaltyByVisit.get(v.id) || null}
            nameById={nameById}
            earlier={earlier}
            canDocs={canDocs}
            canDelete={canRemove}
            expanded={openId === v.id}
            onToggle={() => setOpenId(openId === v.id ? null : v.id)}
            onEdit={() => setDialog({ visit: v })}
            onDelete={() => setDeleting(v)}
          />
        ))}
      </div>

      <Dialog open={!!deleting} onOpenChange={(o) => { if (!o && !deletingBusy) setDeleting(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Delete this visit?</DialogTitle></DialogHeader>
          {deleting && (
            <p className="text-sm text-slate-700">
              The {agencyLabel(deleting.visit_agency)} visit on {fmt(deleting.visit_date)} will be removed with its
              {" "}{(deleting.deficiencies || []).length} citation{(deleting.deficiencies || []).length === 1 ? "" : "s"}, its files and any POC training recorded for it. A visit with a civil penalty can be deleted only after the penalty is taken off (answer No and save).
              Open correction tasks for it are cancelled. This cannot be undone.
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={deletingBusy} onClick={() => setDeleting(null)}>Keep it</Button>
            <Button variant="destructive" disabled={deletingBusy} onClick={confirmDelete}>
              <Trash2 className="w-4 h-4 mr-1" /> {deletingBusy ? "Deleting..." : "Delete visit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {dialog && (
        <VisitDialog
          key={dialog.visit?.id || "new"}
          open
          facilityId={facilityId}
          visit={dialog.visit}
          candidates={candidates}
          onsiteCandidates={onsiteCandQ.data || []}
          canRemove={canRemove}
          canDocs={canDocs}
          earlier={earlier}
          repeatMonths={repeatMonths}
          penalty={dialog.visit ? penaltyByVisit.get(dialog.visit.id) || null : null}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            qc.invalidateQueries({ queryKey: ["facility-visits", facilityId] });
            qc.invalidateQueries({ queryKey: ["facility-visit-penalties", facilityId] });
            qc.invalidateQueries({ queryKey: ["tasks"] });
          }}
        />
      )}
    </div>
  );
}
