import React, { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileUp, Check, X, ExternalLink } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { uploadAndReadList, fetchLists, decideLine, closeList, listFileUrl, medListReadEnabled } from "@/lib/medListImportApi";
import {
  ACTION_LABEL, SCOPES, canReviewMedList, canApplyLine, lineCheck, changedFields, fileProblem, lineCounts, readFailureText, sortLines,
} from "@/lib/medListReview";

// "Medication list" card on a resident's MAR tab (desktop and phone).
//
//  - People who can edit the MAR upload a photo / PDF of an updated list. The AI reads it and compares it with the MAR.
//  - Every proposed change shows the line from the sheet it came from and needs a person's Apply (or Reject). The AI never
//    changes the MAR itself. Lines marked "Needs a person" can only be rejected; change the MAR by hand for those.
//  - An Administrator Overseer sees the list for her homes' residents (read only).
// Gates use the REAL identity (actualUser / actualFunctionalRole), like the rest of the MAR tab. The database decides.

const ACTION_COLOR = {
  add: "bg-emerald-50 text-emerald-700 border-emerald-200",
  change: "bg-blue-50 text-blue-700 border-blue-200",
  discontinue: "bg-red-50 text-red-700 border-red-200",
  keep: "bg-gray-100 text-gray-600 border-gray-200",
  unclear: "bg-amber-50 text-amber-800 border-amber-200",
};

function LineRow({ line, canReview, busy, onDecide }) {
  const fields = line.action === "change" ? changedFields(line) : [];
  const check = lineCheck(line);
  return (
    <div className="rounded-md border p-3 text-sm space-y-1.5">
      <div className="flex items-center gap-2 flex-wrap">
        <Badge variant="outline" className={`text-xs ${ACTION_COLOR[line.action]}`}>{ACTION_LABEL[line.action]}</Badge>
        <span className="font-medium">{line.proposed_name || line.current_name || "(no name read)"}</span>
        {line.confidence !== "high" && <span className="text-xs text-amber-700">{line.confidence} confidence</span>}
        {line.decision === "applied" && <Badge className="text-xs bg-emerald-600">Applied</Badge>}
        {line.decision === "rejected" && <Badge variant="outline" className="text-xs">Rejected</Badge>}
      </div>
      {line.action === "add" && (
        <div className="text-xs text-muted-foreground">
          {[line.proposed_dosage, line.proposed_frequency, line.proposed_route].filter(Boolean).join(" · ") || "No details read"}
          {line.proposed_prescriber ? ` · Dr. ${line.proposed_prescriber}` : ""}
        </div>
      )}
      {fields.map((f) => (
        <div key={f.label} className="text-xs">
          <span className="text-muted-foreground">{f.label}: </span>
          <span className="line-through text-muted-foreground">{f.was}</span> → <span className="font-medium">{f.now}</span>
        </div>
      ))}
      {line.action === "discontinue" && line.current_dosage && (
        <div className="text-xs text-muted-foreground">On the MAR now: {[line.current_dosage, line.current_frequency].filter(Boolean).join(" · ")}</div>
      )}
      {check && <div className="text-xs rounded bg-amber-50 border border-amber-200 text-amber-800 px-2 py-1">Needs a call: {check}</div>}
      {line.note && <div className="text-xs text-muted-foreground">{line.note}</div>}
      {line.source_text && (
        <div className="text-xs rounded bg-muted px-2 py-1">
          <span className="text-muted-foreground">From the sheet{line.source_page ? ` (page ${line.source_page})` : ""}: </span>{line.source_text}
        </div>
      )}
      {canReview && line.decision === "pending" && (
        <div className="flex gap-2 pt-1">
          {canApplyLine(line) && (
            <Button size="sm" className="h-7 text-xs" disabled={busy} onClick={() => onDecide(line.id, "apply")}>
              <Check className="w-3 h-3 mr-1" />Apply to MAR
            </Button>
          )}
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy} onClick={() => onDecide(line.id, "reject")}>
            <X className="w-3 h-3 mr-1" />Reject
          </Button>
        </div>
      )}
    </div>
  );
}

export default function MedListImportCard({ residentId, variant = "desktop" }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualUser, actualFunctionalRole } = useAuth();
  const canReview = canReviewMedList(actualFunctionalRole, actualUser?.role);
  const fileRef = useRef(null);
  const [scope, setScope] = useState("complete");
  const [open, setOpen] = useState(false);
  const [showNoChange, setShowNoChange] = useState(false);

  const { data: lists = [] } = useQuery({
    queryKey: ["med-lists", residentId],
    queryFn: () => fetchLists(residentId),
    enabled: !!residentId,
    retry: false,
  });
  // Off until the owner switches AI list reading on. The server refuses too; a list already read can still be reviewed.
  const { data: readOn = false } = useQuery({ queryKey: ["med-list-read-enabled"], queryFn: medListReadEnabled, enabled: !!canReview, staleTime: 300000, retry: false });
  const canUpload = canReview && readOn;
  const current = lists.find((l) => l.status === "ready") || null;
  const last = lists[0] || null;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["med-lists", residentId] });
    qc.invalidateQueries({ queryKey: ["medications", residentId] });
  };

  const upload = useMutation({
    mutationFn: async (file) => {
      const problem = fileProblem(file);
      if (problem) return { ok: false, text: problem };
      const r = await uploadAndReadList(residentId, file, scope);
      return r.ok ? r : { ok: false, text: readFailureText(r.reason) };
    },
    onSuccess: (r) => {
      refresh();
      if (r.ok) { setOpen(true); toast({ title: "List read", description: "Review each proposed change below. Nothing has changed on the MAR yet." }); }
      else toast({ title: "Could not read the list", description: r.text, variant: "destructive" });
    },
    onError: (err) => toast({ title: "Upload failed", description: err.message, variant: "destructive" }),
  });

  const decide = useMutation({
    mutationFn: ({ id, decision }) => decideLine(id, decision),
    onSuccess: (r) => {
      refresh();
      if (r?.ok === false) toast({ title: "Not applied", description: r.error, variant: "destructive" });
      else toast({ title: r?.decision === "applied" ? "Applied to the MAR" : "Rejected" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const close = useMutation({
    mutationFn: (id) => closeList(id),
    onSuccess: () => { refresh(); toast({ title: "List closed" }); },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const viewFile = async (id) => {
    try { window.open(await listFileUrl(id), "_blank", "noopener"); }
    catch (err) { toast({ title: "Could not open the file", description: err.message, variant: "destructive" }); }
  };

  // Nothing to show: cannot upload (not an editor, or reading is switched off) and nothing waiting (the overseer only sees the card when a list is waiting for her home).
  if (!canUpload && !current) return null;

  const lines = current ? sortLines(current.lines) : [];
  const shown = lines.filter((l) => showNoChange || l.action !== "keep" || Boolean(lineCheck(l)));
  const counts = current ? lineCounts(current.lines) : null;
  const mobile = variant === "mobile";

  return (
    <Card className={mobile ? "rounded-xl" : ""}>
      <CardHeader className="pb-2 pt-4 px-4">
        <div className="flex items-center gap-2 flex-wrap">
          <FileUp className="w-4 h-4 text-muted-foreground" />
          <span className="font-semibold text-sm">Medication list</span>
          {counts && counts.pending > 0 && <Badge className="text-xs">{counts.pending} waiting for review</Badge>}
          <div className="ml-auto flex gap-2">
            {current && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</Button>}
            {canUpload && (
              <Button size="sm" variant="outline" className="h-7 text-xs" disabled={upload.isPending} onClick={() => fileRef.current?.click()}>
                {upload.isPending ? "Reading..." : "Upload updated list"}
              </Button>
            )}
          </div>
          <input ref={fileRef} type="file" accept="image/*,application/pdf" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload.mutate(f); }} />
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-4 space-y-3">
        {canUpload && (
          <div className="space-y-1">
            {SCOPES.map((s) => (
              <label key={s.value} className="flex items-start gap-2 text-xs cursor-pointer">
                <input type="radio" name={`med-list-scope-${residentId}`} className="mt-0.5" checked={scope === s.value} onChange={() => setScope(s.value)} />
                <span><span className="font-medium">{s.label}.</span> <span className="text-muted-foreground">{s.hint}</span></span>
              </label>
            ))}
            <p className="text-xs text-muted-foreground">The AI only proposes. Nothing changes on the MAR until you press Apply on a line.</p>
          </div>
        )}
        {upload.isPending && <p className="text-xs text-muted-foreground">Reading the list. This can take up to a minute.</p>}
        {!current && last?.status === "failed" && (
          <p className="text-xs text-amber-700">The last list could not be read: {readFailureText(last.failure_reason)}</p>
        )}
        {current && open && (
          <div className="space-y-2">
            <div className="text-xs text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 items-center">
              <span>{current.file_name || "Uploaded list"}{current.list_date ? ` · dated ${current.list_date}` : ""}</span>
              <span>{current.list_scope === "complete" ? "Whole list" : "Changes only"}</span>
              {canReview && (
                <button className="inline-flex items-center gap-1 underline" onClick={() => viewFile(current.id)}>
                  <ExternalLink className="w-3 h-3" />Open the file
                </button>
              )}
            </div>
            {shown.map((l) => (
              <LineRow key={l.id} line={l} canReview={canReview} busy={decide.isPending}
                onDecide={(id, decision) => decide.mutate({ id, decision })} />
            ))}
            {counts.no_change > 0 && (
              <button className="text-xs text-muted-foreground underline" onClick={() => setShowNoChange(!showNoChange)}>
                {showNoChange ? "Hide" : "Show"} {counts.no_change} that already match the MAR
              </button>
            )}
            {canReview && counts.pending > 0 && (
              <Button size="sm" variant="outline" className="h-7 text-xs" disabled={close.isPending}
                onClick={() => close.mutate(current.id)}>
                Reject everything still waiting and close this list
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
