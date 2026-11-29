import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { LogOut, Pencil } from "lucide-react";
import { format, parseISO } from "date-fns";
import { useAuth } from "@/lib/AuthContext";
import { getResidentStatus } from "@/lib/residentStatus";
import { supabase } from "@/lib/supabaseClient";

// Lifecycle statuses that mean the resident is no longer actively placed.
// Mirrors DISCHARGE_STATUSES in ResidentEditDialog. The discharge RPC maps
// these down to status 'discharged'/'deceased', but we key off the broader set
// so the banner is robust to whichever value lands on resident.status.
const DISCHARGE_STATUSES = new Set(["discharged", "deceased", "voluntary_left", "evicted"]);

// discharge_type is the value sent to discharge_resident's p_discharge_type
// param — a SEPARATE vocabulary from resident.status / RESIDENT_STATUSES, so it
// is humanized as a plain string here, NOT routed through getResidentStatus.
function humanizeDischargeType(value) {
  if (!value) return null;
  return String(value)
    .split("_")
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function EditDischargeComment({ resident }) {
  const { actualUser, isReadOnly } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState(null);
  const [comment, setComment] = useState("");
  const canEdit = useQuery({
    queryKey: ["edit-discharge-comment-permission", actualUser?.id],
    enabled: !!actualUser?.id && !isReadOnly,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("can_edit_resident_discharge_comment");
      if (error) throw error;
      return data === true;
    },
  });
  const save = useMutation({
    mutationFn: async ({ residentId, expected, next }) => {
      const { data, error } = await supabase.rpc("edit_resident_discharge_comment", {
        p_resident_id: residentId, p_expected_comment: expected, p_comment: next,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (saved, { residentId }) => {
      queryClient.setQueryData(["residents", "by-id", residentId], (record) =>
        record ? { ...record, discharge_reason: saved } : record);
      queryClient.invalidateQueries({ queryKey: ["residents"] });
      queryClient.invalidateQueries({ queryKey: ["placement-report-former-residents"] });
      setOpen(false);
      toast({ title: "Discharge comment saved" });
    },
  });

  if (!actualUser?.id || isReadOnly || !canEdit.data) return null;

  const openEditor = () => {
    const current = resident.discharge_reason ?? null;
    setOriginal(current);
    setComment(current ?? "");
    save.reset();
    setOpen(true);
  };
  const canSave = !save.isPending && (comment.trim() || null) !== original;

  return (
    <>
      <Button type="button" size="sm" variant="outline" className="mt-2" onClick={openEditor}>
        <Pencil className="mr-1 h-3 w-3" />Edit comment
      </Button>
      <Dialog open={open} onOpenChange={(next) => { if (!save.isPending) setOpen(next); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit discharge comment</DialogTitle>
            <DialogDescription>Only the comment changes. Clear the field to remove it.</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            if (canSave) save.mutate({ residentId: resident.id, expected: original, next: comment });
          }}>
            <Label htmlFor="discharge-comment-edit">Discharge comment</Label>
            <Textarea id="discharge-comment-edit" maxLength={2000} value={comment}
              onChange={(event) => setComment(event.target.value)} disabled={save.isPending} />
            {save.isError && <p role="alert" className="text-sm text-destructive">{save.error?.message || "Could not save the comment."}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={save.isPending}>Cancel</Button>
              <Button type="submit" disabled={!canSave}>{save.isPending ? "Saving…" : "Save comment"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default function DischargedResidentBanner({ resident }) {
  if (!resident || !DISCHARGE_STATUSES.has(resident.status)) return null;

  const isDeceased = resident.status === "deceased";
  // STATUS label/color comes from getResidentStatus (correct vocabulary).
  const statusLabel = getResidentStatus(resident.status).label;
  const typeLabel = humanizeDischargeType(resident.discharge_type);
  const dateStr = resident.discharge_date
    ? format(parseISO(resident.discharge_date), "MMM d, yyyy")
    : null;

  // Bold, impossible-to-miss status header. Discharge/voluntary/evicted read as
  // a high-visibility RED alert; deceased uses a somber, dignified dark zinc
  // (red would be the wrong tone) — equally prominent. Both use a thick left
  // accent, heavy padding, a bold title, and clearly readable body text.
  const toneClass = isDeceased
    ? "border-l-4 border-zinc-700 bg-zinc-100"
    : "border-l-4 border-red-600 bg-red-50";
  const iconToneClass = isDeceased ? "!text-zinc-700" : "!text-red-600";
  const titleToneClass = isDeceased ? "text-zinc-900" : "text-red-800";
  const descToneClass = isDeceased ? "text-zinc-800" : "text-red-900";

  return (
    <Alert className={`mb-4 w-full px-5 py-4 ${toneClass}`}>
      <LogOut className={`h-5 w-5 ${iconToneClass}`} />
      <AlertTitle className={`text-base font-bold ${titleToneClass}`}>
        {statusLabel}
        {dateStr ? ` · ${dateStr}` : ""}
      </AlertTitle>
      <AlertDescription className={`text-sm font-medium ${descToneClass}`}>
        {typeLabel && typeLabel !== statusLabel && <span>Type: {typeLabel}. </span>}
        {resident.discharge_reason
          ? resident.discharge_reason
          : "This resident has been discharged and has no active placement."}
      </AlertDescription>
      <EditDischargeComment key={resident.id} resident={resident} />
    </Alert>
  );
}
