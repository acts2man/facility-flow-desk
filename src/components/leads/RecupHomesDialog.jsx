import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, FileText, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import {
  homesOverview, saveHome, addHomeDocument, addInspection, saveCorrectiveAction, uploadHomeFile, openHomeFile,
} from "@/lib/recupTrackApi";
import { HOME_DOC_KINDS, explainRecupError } from "@/lib/recupTrack";

// Outside subcontracted Recuperative Care homes: license, MOU, inspections and corrective action notices.
// A member staying in one of these homes is not a resident and never counts toward occupancy.

const selectClass = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
const fmt = (d) => (d ? String(d).slice(0, 10) : "-");
const blankHome = { name: "", address: "", phone: "", contact_name: "", contact_email: "", license_number: "",
  licensed_capacity: "", license_expires_on: "", mou_signed_on: "", status: "active", notes: "" };

export default function RecupHomesDialog({ open, onOpenChange }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = ["recup-homes"];
  const q = useQuery({ queryKey: key, queryFn: homesOverview, enabled: !!open });
  const [edit, setEdit] = useState(null);
  const [openId, setOpenId] = useState(null);
  const run = useMutation({
    mutationFn: (fn) => fn(),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast({ title: "Not saved", description: explainRecupError(e), variant: "destructive" }),
  });
  const homes = q.data?.homes || [];
  const today = q.data?.today;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Outside Recuperative Care homes</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">Subcontracted homes that are not ours. Members here are not residents and are not counted in occupancy.</p>
        {q.isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
        {q.isError && <p className="text-sm text-red-700">{explainRecupError(q.error)}</p>}
        {!edit && <Button size="sm" onClick={() => setEdit({ ...blankHome })}>Add home</Button>}
        {edit && <HomeForm f={edit} setF={setEdit} busy={run.isPending}
          onSave={() => run.mutate(async () => { await saveHome(edit); setEdit(null); })} />}
        <div className="space-y-3">
          {homes.map((h) => (
            <div key={h.id} className="border rounded-md p-3 text-sm space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <b>{h.name}</b>
                {h.status !== "active" && <Badge variant="outline">Inactive</Badge>}
                <span className="text-xs text-muted-foreground">License {h.license_number || "not entered"}{h.license_expires_on ? `, expires ${fmt(h.license_expires_on)}` : ""}</span>
                {h.license_expires_on && today && h.license_expires_on < today && <Badge className="bg-red-100 text-red-800">License expired</Badge>}
                {!h.mou_signed_on && <Badge className="bg-amber-100 text-amber-800">No signed MOU date</Badge>}
                {(h.corrective_actions || []).some((c) => c.status === "open") && <Badge className="bg-amber-100 text-amber-800">Open corrective action</Badge>}
                <span className="text-xs text-muted-foreground">{h.members_in_stay} in stay</span>
                <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => setEdit(Object.fromEntries(Object.entries({ ...blankHome, ...h }).map(([k, v]) => [k, v ?? ""])))}>Edit</Button>
                <Button size="sm" variant="ghost" className="h-7" onClick={() => setOpenId(openId === h.id ? null : h.id)}>{openId === h.id ? "Hide" : "Records"}</Button>
              </div>
              {openId === h.id && <HomeRecords home={h} today={today} busy={run.isPending} run={run.mutate} toast={toast} />}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function HomeForm({ f, setF, busy, onSave }) {
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const field = (k, label, type = "text") => (
    <div><Label className="text-xs">{label}</Label><Input type={type} value={f[k] ?? ""} onChange={set(k)} /></div>
  );
  return (
    <div className="border rounded-md p-3 space-y-2 bg-slate-50">
      <div className="grid grid-cols-2 gap-2">
        {field("name", "Name")}{field("license_number", "License number")}
        {field("address", "Address")}{field("licensed_capacity", "Licensed capacity", "number")}
        {field("phone", "Phone")}{field("license_expires_on", "License expires", "date")}
        {field("contact_name", "Contact")}{field("contact_email", "Contact email", "email")}
        {field("mou_signed_on", "MOU signed on", "date")}
        <div><Label className="text-xs">Status</Label>
          <select className={selectClass} value={f.status} onChange={set("status")}><option value="active">Active</option><option value="inactive">Inactive</option></select></div>
      </div>
      <Textarea rows={2} placeholder="Notes" value={f.notes ?? ""} onChange={set("notes")} />
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !String(f.name || "").trim()} onClick={onSave}>Save home</Button>
        <Button size="sm" variant="ghost" onClick={() => setF(null)}>Cancel</Button>
      </div>
    </div>
  );
}

function FilePick({ onFile, label = "Upload" }) {
  return (
    <label className="inline-flex items-center gap-1 text-xs cursor-pointer border rounded px-2 py-1 hover:bg-slate-50">
      <Upload className="w-3 h-3" />{label}
      <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" className="hidden" onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ""; if (x) onFile(x); }} />
    </label>
  );
}

function DocLink({ path, label, toast }) {
  return (
    <button type="button" className="inline-flex items-center gap-1 text-xs text-blue-700 underline"
      onClick={() => openHomeFile(path).catch((e) => toast({ title: "Could not open", description: explainRecupError(e), variant: "destructive" }))}>
      <FileText className="w-3 h-3" />{label}
    </button>
  );
}

function HomeRecords({ home, today, busy, run, toast }) {
  const [docKind, setDocKind] = useState("mou");
  const [insp, setInsp] = useState({ inspected_on: "", inspector: "", result: "passed", notes: "" });
  const [ca, setCa] = useState({ issued_on: "", due_on: "", finding: "" });
  const [close, setClose] = useState({});
  return (
    <div className="space-y-3 pt-1">
      <div className="space-y-1">
        <p className="font-medium text-xs">Documents</p>
        <div className="flex flex-wrap gap-2 items-center">
          {(home.documents || []).map((d) => <DocLink key={d.id} path={d.path} label={`${HOME_DOC_KINDS[d.kind]} (${fmt(d.uploaded_at)})`} toast={toast} />)}
          <select className="h-7 rounded border px-1 text-xs" value={docKind} onChange={(e) => setDocKind(e.target.value)}>
            {Object.entries(HOME_DOC_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <FilePick onFile={(file) => run(async () => addHomeDocument(home.id, docKind, await uploadHomeFile(home.id, docKind, file)))} />
        </div>
      </div>

      <div className="space-y-1">
        <p className="font-medium text-xs">Inspections</p>
        {(home.inspections || []).map((i) => (
          <div key={i.id} className="text-xs flex gap-2 items-center">
            <span>{fmt(i.inspected_on)}</span><Badge variant="outline">{i.result === "passed" ? "Passed" : "Findings"}</Badge>
            <span className="text-muted-foreground">{i.inspector}{i.notes ? `: ${i.notes}` : ""}</span>
            {i.document_path && <DocLink path={i.document_path} label="Report" toast={toast} />}
          </div>
        ))}
        <div className="flex flex-wrap gap-2 items-end">
          <Input type="date" className="w-36 h-8" max={today || undefined} value={insp.inspected_on} onChange={(e) => setInsp({ ...insp, inspected_on: e.target.value })} />
          <Input className="w-36 h-8" placeholder="Inspector" value={insp.inspector} onChange={(e) => setInsp({ ...insp, inspector: e.target.value })} />
          <select className="h-8 rounded border px-1 text-xs" value={insp.result} onChange={(e) => setInsp({ ...insp, result: e.target.value })}>
            <option value="passed">Passed</option><option value="findings">Findings</option>
          </select>
          <Input className="flex-1 h-8 min-w-[8rem]" placeholder="Notes" value={insp.notes} onChange={(e) => setInsp({ ...insp, notes: e.target.value })} />
          <Button size="sm" variant="outline" disabled={busy || !insp.inspected_on}
            onClick={() => run(async () => { await addInspection(home.id, insp); setInsp({ inspected_on: "", inspector: "", result: "passed", notes: "" }); })}>Add inspection</Button>
        </div>
      </div>

      <div className="space-y-1">
        <p className="font-medium text-xs">Corrective action notices</p>
        {(home.corrective_actions || []).map((c) => (
          <div key={c.id} className="text-xs border rounded px-2 py-1 space-y-1">
            <div className="flex gap-2 items-center flex-wrap">
              <Badge className={c.status === "open" ? (today && c.due_on < today ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800") : "bg-green-100 text-green-800"}>
                {c.status === "open" ? (today && c.due_on < today ? "Overdue" : "Open") : "Closed"}
              </Badge>
              <span>{c.finding}</span>
              <span className="text-muted-foreground">issued {fmt(c.issued_on)}, due {fmt(c.due_on)}{c.closed_on ? `, closed ${fmt(c.closed_on)}` : ""}</span>
              {c.document_path && <DocLink path={c.document_path} label="Notice" toast={toast} />}
            </div>
            {c.status === "open" && (
              <div className="flex gap-2">
                <Input type="date" className="w-36 h-7" max={today || undefined} value={close[c.id]?.closed_on || ""} onChange={(e) => setClose({ ...close, [c.id]: { ...close[c.id], closed_on: e.target.value } })} />
                <Input className="flex-1 h-7" placeholder="What was fixed" value={close[c.id]?.closed_note || ""} onChange={(e) => setClose({ ...close, [c.id]: { ...close[c.id], closed_note: e.target.value } })} />
                <Button size="sm" variant="outline" className="h-7" disabled={busy || !close[c.id]?.closed_on || !close[c.id]?.closed_note?.trim()}
                  onClick={() => run(() => saveCorrectiveAction(home.id, { id: c.id, ...close[c.id] }))}>Close</Button>
              </div>
            )}
          </div>
        ))}
        <div className="flex flex-wrap gap-2 items-end">
          <div><Label className="text-xs">Issued</Label><Input type="date" className="w-36 h-8" value={ca.issued_on} onChange={(e) => setCa({ ...ca, issued_on: e.target.value })} /></div>
          <div><Label className="text-xs">Due</Label><Input type="date" className="w-36 h-8" value={ca.due_on} onChange={(e) => setCa({ ...ca, due_on: e.target.value })} /></div>
          <Input className="flex-1 h-8 min-w-[8rem]" placeholder="Finding" value={ca.finding} onChange={(e) => setCa({ ...ca, finding: e.target.value })} />
          <Button size="sm" variant="outline" disabled={busy || !ca.issued_on || !ca.due_on || !ca.finding.trim()}
            onClick={() => run(async () => { await saveCorrectiveAction(home.id, ca); setCa({ issued_on: "", due_on: "", finding: "" }); })}>Issue notice</Button>
        </div>
      </div>
    </div>
  );
}
