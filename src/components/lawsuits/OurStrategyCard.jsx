import React, { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { formatPacificDateTime } from "@/lib/auditHistory";
import { STRATEGY_MAX_CHARS, canSaveStrategy } from "@/lib/legalCases";
import { setStrategy } from "@/lib/legalCasesData";
import { useLegalAuthorLabel } from "@/components/lawsuits/useLegalAuthors";

const LEAVE_WARNING = "You have unsaved changes to Our strategy. Leave without saving?";

/**
 * "Our strategy" — the owner's plan for this case, at the top of the case page
 * (every case, resolved included). Read mode keeps line breaks; Edit saves only
 * through legal_case_set_strategy (setStrategy). Last save wins.
 *
 * @param {{ legalCase: {id, our_strategy, strategy_updated_at, strategy_updated_by} }} props
 */
export default function OurStrategyCard({ legalCase }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const saved = legalCase?.our_strategy ?? "";
  const authorLabel = useLegalAuthorLabel(legalCase?.strategy_updated_by ? [legalCase.strategy_updated_by] : []);
  const dirty = editing && draft.trim() !== saved.trim();
  const over = draft.length > STRATEGY_MAX_CHARS;

  // Leaving with unsaved text: the browser asks on reload / tab close, and an
  // in-app link click asks before React Router navigates away.
  useEffect(() => {
    if (!dirty) return undefined;
    const onBeforeUnload = (e) => { e.preventDefault(); e.returnValue = ""; };
    const onClick = (e) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!a || a.target === "_blank" || e.defaultPrevented) return;
      if (!window.confirm(LEAVE_WARNING)) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);

  const save = useMutation({
    mutationFn: () => setStrategy({ caseId: legalCase.id, strategy: draft }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["lawsuit", legalCase.id] });
      setEditing(false);
      toast({ title: "Strategy saved" });
    },
    onError: (e) => toast({ title: "Could not save the strategy", description: e.message, variant: "destructive" }),
  });

  const startEdit = () => { setDraft(saved); setEditing(true); };
  const cancel = () => {
    if (dirty && !window.confirm("Discard your changes to Our strategy?")) return;
    setEditing(false);
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
        <CardTitle className="text-base">Our strategy</CardTitle>
        {!editing && (
          <Button variant="outline" className="gap-1.5 h-10 sm:h-9" onClick={startEdit}>
            <Pencil className="w-4 h-4" /> Edit
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        {editing ? (
          <>
            <Textarea
              aria-label="Our strategy"
              className="w-full min-h-[10rem] text-base sm:text-sm"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="What we plan to do with this lawsuit, and why."
              autoFocus
            />
            <p className={`text-xs text-right ${over ? "text-red-600 font-medium" : "text-muted-foreground"}`}>
              {draft.length.toLocaleString()} / {STRATEGY_MAX_CHARS.toLocaleString()}
              {over ? " — too long" : ""}
            </p>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <Button variant="outline" className="h-11 sm:h-9 w-full sm:w-auto" onClick={cancel} disabled={save.isPending}>
                Cancel
              </Button>
              <Button className="h-11 sm:h-9 w-full sm:w-auto"
                disabled={!canSaveStrategy(draft, saved) || save.isPending}
                onClick={() => save.mutate()}>
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            </div>
          </>
        ) : (
          <>
            {saved.trim() ? (
              <p className="text-sm whitespace-pre-wrap break-words">{saved}</p>
            ) : (
              <p className="text-sm text-muted-foreground">No strategy written yet. Click Edit to add one.</p>
            )}
            {legalCase?.strategy_updated_at && (
              <p className="text-xs text-muted-foreground">
                Last updated by {authorLabel(legalCase.strategy_updated_by)} on {formatPacificDateTime(legalCase.strategy_updated_at)}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
