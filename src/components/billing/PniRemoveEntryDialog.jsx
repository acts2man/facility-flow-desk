import React, { useState, useEffect } from "react";
import { supabase } from "@/lib/supabaseClient";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle, Ban, Trash2 } from "lucide-react";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/**
 * Remove a PNI transaction entry — Void or (soft) Delete.
 *
 * Routes through the deployed Postgres function:
 *   pni_transaction_void_or_delete(p_txn_id, p_action, p_reason, p_actor_email)
 *
 * - Void  (any entry, reason REQUIRED): sets voided_at/voided_by/void_reason.
 * - Delete (soft, optional note): allowed ONLY for entries that never touched
 *   money and are not on a sent statement. When not allowed the function returns
 *   { ok:false, must_void:true, error, touched_money, on_sent_statement } and
 *   changes nothing — we surface the error and steer the user to Void.
 *
 * On success ({ ok:true, action, affected_draft_statements:[...] }) we hand the
 * affected draft-statement list back to the parent so it can prompt a regenerate.
 *
 * This is a separate, additional action from the reimbursable/write-off control,
 * which is left untouched.
 */
export default function PniRemoveEntryDialog({ open, onOpenChange, entry, actorEmail, onDone }) {
  const [action, setAction] = useState("void"); // 'void' | 'delete'
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  // Set once a delete attempt comes back must_void — locks the choice to Void.
  const [voidOnly, setVoidOnly] = useState(false);

  useEffect(() => {
    if (open) {
      setAction("void");
      setReason("");
      setError(null);
      setSubmitting(false);
      setVoidOnly(false);
    }
  }, [open, entry?.id]);

  if (!entry) return null;

  const amt = Number(entry.amount) || 0;
  const isVoid = action === "void";

  const handleSubmit = async () => {
    setError(null);
    const trimmed = reason.trim();
    if (isVoid && !trimmed) {
      setError("A reason is required to void an entry.");
      return;
    }
    setSubmitting(true);
    try {
      const { data, error: rpcErr } = await supabase.rpc("pni_transaction_void_or_delete", {
        p_txn_id: entry.id,
        p_action: action,
        p_reason: trimmed ? trimmed : null,
        p_actor_email: actorEmail || null,
      });
      if (rpcErr) {
        setError(rpcErr.message);
        return;
      }
      if (data && data.ok === false) {
        // Delete not permitted (touched money / on a sent statement). Steer to Void.
        if (data.must_void) {
          setVoidOnly(true);
          setAction("void");
        }
        setError(
          data.error ||
            "This entry can't be deleted — it has affected money or a sent statement. Void it instead.",
        );
        return;
      }
      const affected = (data && data.affected_draft_statements) || [];
      onDone?.({ action: data?.action || action, affectedDraftStatements: affected });
      onOpenChange(false);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const ActionTab = ({ value, icon: Icon, label, disabled }) => (
    <button
      type="button"
      disabled={disabled || submitting}
      onClick={() => { setAction(value); setError(null); }}
      className={`flex-1 flex items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium transition-colors ${
        action === value
          ? "border-indigo-400 bg-indigo-50 text-indigo-800"
          : "border-border bg-background text-muted-foreground hover:bg-muted"
      } ${disabled ? "opacity-40 cursor-not-allowed" : ""}`}
    >
      <Icon className="w-4 h-4" />{label}
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Remove PNI entry</DialogTitle>
        </DialogHeader>

        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {entry.txn_type === "deposit" ? "Deposit" : "Purchase"} · {USD.format(amt)}
            {entry.description ? <> · {entry.description}</> : null}
          </p>

          {/* Void vs Delete */}
          <div className="flex gap-2">
            <ActionTab value="void" icon={Ban} label="Void" />
            <ActionTab value="delete" icon={Trash2} label="Delete" disabled={voidOnly} />
          </div>

          <p className="text-xs text-muted-foreground">
            {isVoid
              ? "Void keeps the entry for audit (struck-through with its reason) and removes it from all balances. Allowed for any entry."
              : "Delete hides the entry from the ledger. Allowed only for entries that never touched money and aren't on a sent statement — otherwise you'll be asked to Void instead."}
          </p>

          <div>
            <Label className="text-sm">
              {isVoid ? "Reason " : "Note "}
              {isVoid ? <span className="text-red-500">*</span> : <span className="text-muted-foreground">(optional)</span>}
            </Label>
            <Textarea
              rows={3}
              className="mt-1"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={isVoid ? "Why is this entry being voided?" : "Optional note for the audit trail"}
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-sm text-red-800">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>Cancel</Button>
          <Button
            onClick={handleSubmit}
            disabled={submitting || (isVoid && !reason.trim())}
            className={isVoid ? "bg-slate-700 hover:bg-slate-800 text-white" : "bg-red-600 hover:bg-red-700 text-white"}
          >
            {submitting ? "Working…" : isVoid ? "Void entry" : "Delete entry"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
