import React, { useMemo, useState } from "react";
import { CopyPlus, Loader2, ArrowRight } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { copyWeekScoped } from "@/lib/schedulingData";
import { format, parseISO } from "date-fns";

// Shift a YYYY-MM-DD by N days in UTC calendar arithmetic (no DST slip).
function shiftISO(iso, days) {
  const [Y, M, D] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + days));
  const mm = `${dt.getUTCMonth() + 1}`.padStart(2, "0");
  const dd = `${dt.getUTCDate()}`.padStart(2, "0");
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

const fmt = (iso) => {
  try { return format(parseISO(iso), "MMM d"); } catch { return iso; }
};

/**
 * Copy last week (BUILD 1). Copies Week 1 of the current pay period forward
 * exactly 7 days into Week 2, scoped to the whole board, one LLC, or one home.
 * The engine (copyWeekScoped) is time-faithful and idempotent, so re-running is
 * a no-op — a repeat click or a page refresh can never double-insert.
 */
export default function CopyLastWeekDialog({
  open,
  onOpenChange,
  period,
  homes = [],
  llcOptions = [],
  caps = { canManage: false },
  onDone,
}) {
  const { toast } = useToast();
  const [scope, setScope] = useState("board"); // 'board' | 'llc' | 'home'
  const [llcId, setLlcId] = useState("");
  const [homeId, setHomeId] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { copied, skipped } | null

  // Source = Week 1, target = Week 2 (+7 days), both inside the visible period.
  const windows = useMemo(() => {
    if (!period?.period_start || !period?.period_end) return null;
    const week2Start = period.week2_start || shiftISO(period.period_start, 7);
    const sourceStart = period.week1_start || period.period_start;
    const sourceEnd = shiftISO(week2Start, -1);
    const targetStart = week2Start;
    const targetEnd = period.period_end;
    return { sourceStart, sourceEnd, targetStart, targetEnd };
  }, [period]);

  // Facility-id filter for the chosen scope. null → entire board.
  const facilityIds = useMemo(() => {
    if (scope === "board") return null;
    if (scope === "llc") return homes.filter((h) => h.llc_id === llcId).map((h) => h.id);
    if (scope === "home") return homeId ? [homeId] : [];
    return null;
  }, [scope, llcId, homeId, homes]);

  const scopeReady =
    scope === "board" ||
    (scope === "llc" && !!llcId) ||
    (scope === "home" && !!homeId);

  const reset = () => {
    setResult(null);
    setBusy(false);
  };

  const run = async () => {
    if (!windows || !scopeReady || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await copyWeekScoped(
        windows.sourceStart,
        windows.sourceEnd,
        windows.targetStart,
        windows.targetEnd,
        facilityIds,
      );
      setResult(r);
      toast({
        title: "Copy complete",
        description: `${r.copied} shift${r.copied === 1 ? "" : "s"} copied, ${r.skipped} skipped (already scheduled).`,
      });
      if (onDone) await onDone();
    } catch (err) {
      console.error("[Scheduling] copy last week failed:", err);
      toast({
        variant: "destructive",
        title: "Copy failed",
        description: err?.message || err?.details || String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => { if (!busy) { onOpenChange(o); if (!o) reset(); } }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CopyPlus className="h-5 w-5" /> Copy last week
          </DialogTitle>
          <DialogDescription>
            Copies Week 1 of this pay period forward 7 days into Week 2. Shifts
            already scheduled in Week 2 are kept — re-running only fills gaps.
          </DialogDescription>
        </DialogHeader>

        {windows && (
          <div className="flex items-center justify-center gap-3 rounded-md bg-muted/60 p-2 text-sm">
            <span className="font-medium">
              Week 1: {fmt(windows.sourceStart)} – {fmt(windows.sourceEnd)}
            </span>
            <ArrowRight className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">
              Week 2: {fmt(windows.targetStart)} – {fmt(windows.targetEnd)}
            </span>
          </div>
        )}

        <div className="space-y-3">
          <div>
            <Label className="text-xs text-muted-foreground">Scope</Label>
            <Select value={scope} onValueChange={(v) => { setScope(v); setResult(null); }} disabled={busy}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="board">Entire board</SelectItem>
                <SelectItem value="llc">One LLC</SelectItem>
                <SelectItem value="home">One home</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {scope === "llc" && (
            <div>
              <Label className="text-xs text-muted-foreground">LLC</Label>
              <Select value={llcId} onValueChange={(v) => { setLlcId(v); setResult(null); }} disabled={busy}>
                <SelectTrigger><SelectValue placeholder="Choose an LLC…" /></SelectTrigger>
                <SelectContent>
                  {llcOptions.map((o) => (
                    <SelectItem key={o.llc_id} value={o.llc_id}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {scope === "home" && (
            <div>
              <Label className="text-xs text-muted-foreground">Home</Label>
              <Select value={homeId} onValueChange={(v) => { setHomeId(v); setResult(null); }} disabled={busy}>
                <SelectTrigger><SelectValue placeholder="Choose a home…" /></SelectTrigger>
                <SelectContent>
                  {homes.map((h) => (
                    <SelectItem key={h.id} value={h.id}>H{h.home_number} — {h.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {result && (
          <div className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">
            <span className="font-semibold">{result.copied}</span> shift
            {result.copied === 1 ? "" : "s"} copied,{" "}
            <span className="font-semibold">{result.skipped}</span> skipped
            (already scheduled).
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => { onOpenChange(false); reset(); }} disabled={busy}>
            {result ? "Close" : "Cancel"}
          </Button>
          <Button onClick={run} disabled={!caps.canManage || !scopeReady || busy || !windows}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {result ? "Copy again" : "Copy Week 1 → Week 2"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
