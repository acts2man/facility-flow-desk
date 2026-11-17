import React, { useEffect, useState } from "react";
import { Loader2, Shuffle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { pickSpotChecks, markSpotCheck, signedProofUrl } from "@/lib/weeklyInsuranceCheckApi";
import { explainCheckError, OUTCOME_LABELS } from "@/lib/weeklyInsuranceCheck";
import { formatPacific } from "@/components/insurancecheck/CheckRow";

function SpotItem({ item, onDone }) {
  const [url, setUrl] = useState(null);
  const [imgError, setImgError] = useState(null);
  const [wrongOpen, setWrongOpen] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  useEffect(() => {
    let cancelled = false;
    signedProofUrl(item.screenshot_path)
      .then((u) => { if (!cancelled) setUrl(u); })
      .catch((e) => { if (!cancelled) setImgError(explainCheckError(e)); });
    return () => { cancelled = true; };
  }, [item.screenshot_path]);

  const mark = async (value) => {
    if (value === "wrong" && !note.trim()) { setError("Write a note saying what is wrong."); return; }
    setSaving(true);
    setError(null);
    try {
      await markSpotCheck({ checkId: item.id, result: value, note: value === "wrong" ? note.trim() : null });
      setResult(value);
      onDone?.();
    } catch (e) {
      setError(explainCheckError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-lg border p-3 space-y-2">
      <div className="flex flex-wrap justify-between gap-2">
        <div>
          <div className="font-medium">{item.resident_name}</div>
          <div className="text-sm text-muted-foreground">
            {OUTCOME_LABELS[item.outcome] || item.outcome} · checked by {item.checked_by_name || "a staff member"} on {formatPacific(item.checked_at)}
          </div>
          {item.note && <div className="text-sm text-muted-foreground">Note: {item.note}</div>}
        </div>
      </div>
      {imgError && <p className="text-sm text-red-600">{imgError}</p>}
      {url ? (
        <a href={url} target="_blank" rel="noreferrer noopener">
          <img src={url} alt={`${item.resident_name}: screenshot`} className="max-h-72 w-full rounded border object-contain" />
        </a>
      ) : !imgError && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading screenshot...</div>
      )}
      {result ? (
        <p className={`text-sm font-medium ${result === "ok" ? "text-green-700" : "text-red-700"}`}>
          {result === "ok" ? "Marked: looks right" : "Marked: wrong. The resident is back on the list."}
        </p>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => mark("ok")} disabled={saving}>Looks right</Button>
            <Button type="button" size="sm" variant="destructive" onClick={() => (wrongOpen ? mark("wrong") : setWrongOpen(true))} disabled={saving}>
              {wrongOpen ? "Confirm wrong" : "Wrong"}
            </Button>
            {saving && <Loader2 className="w-4 h-4 animate-spin self-center" />}
          </div>
          {wrongOpen && (
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="What is wrong? (required)" className="min-h-[60px]" />
          )}
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}

/**
 * "Review 10 at random" — only rendered for the listed spot checkers (the
 * database refuses everyone else too). Each open draws a fresh sample of up to
 * 10 completed, unreviewed checks for the week, never the reviewer's own.
 */
export default function SpotCheckDialog({ weekStart, onChanged }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const start = async () => {
    setOpen(true);
    setItems([]);
    setError(null);
    setLoading(true);
    try {
      setItems(await pickSpotChecks(weekStart));
    } catch (e) {
      setError(explainCheckError(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Button type="button" variant="outline" onClick={start} disabled={!weekStart}>
        <Shuffle className="w-4 h-4 mr-1" /> Review 10 at random
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Spot check</DialogTitle>
            <DialogDescription>Up to 10 random checks from this week that nobody has reviewed. A note is required for Wrong.</DialogDescription>
          </DialogHeader>
          {loading && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Picking checks...</div>}
          {error && <p className="text-sm text-red-600">{error}</p>}
          {!loading && !error && items.length === 0 && (
            <p className="text-sm text-muted-foreground">Nothing to review: no completed checks this week that someone else recorded.</p>
          )}
          <div className="space-y-3">
            {items.map((it) => <SpotItem key={it.id} item={it} onDone={onChanged} />)}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
