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

// Inclusive day-span of [startISO, endISO] (a 7/25–8/7 period → 14).
function inclusiveDays(startISO, endISO) {
  const [Y1, M1, D1] = startISO.split("-").map(Number);
  const [Y2, M2, D2] = endISO.split("-").map(Number);
  return Math.round((Date.UTC(Y2, M2 - 1, D2) - Date.UTC(Y1, M1 - 1, D1)) / 86400000) + 1;
}

const fmt = (iso) => {
  try { return format(parseISO(iso), "MMM d"); } catch { return iso; }
};

/**
 * Copy last week (BUILD 1). Copies the PREVIOUS pay period forward into the
 * period currently on the board (offset = the period length, ~14 days), scoped
 * to the whole board, one LLC, or one home. This is how the next period is
 * scaffolded: the target is normally empty, so nothing is skipped and every
 * source shift is copied. The engine (copyWeekScoped) is time-faithful (source
 * shift times shifted by the period length, preserving 07:00 → next-day 06:59)
 * and idempotent — its skip check compares against the TARGET only, so a repeat
 * click or a page refresh can never double-insert.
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
  const [result, setResult] = useState(null); // { copied, skipped, found } | null

  // Target = the pay period on the board; source = the period immediately before
  // it, shifted forward by the period's own length. period_end is inclusive, so
  // a 7/25–8/7 period is 14 days and the source is 7/11–7/24. The engine derives
  // the day offset from sourceStart → targetStart, so times land correctly even
  // if a period is ever a non-standard length.
  const windows = useMemo(() => {
    if (!period?.period_start || !period?.period_end) return null;
    const periodLen = inclusiveDays(period.period_start, period.period_end);
    const targetStart = period.period_start;
    const targetEnd = period.period_end;
    const sourceStart = shiftISO(period.period_start, -periodLen);
    const sourceEnd = shiftISO(period.period_end, -periodLen);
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
      const found = r.found ?? r.copied + r.skipped;
      // Never echo an llc_id or a legal entity name on this screen — the LLC
      // branch stays generic; homes are named by their (hash-stripped) home name.
      const scopeLabel =
        scope === "board"
          ? "the whole board"
          : scope === "llc"
          ? "the selected LLC"
          : (homes.find((h) => h.id === homeId)?.name || "the selected home");
      toast({
        title: found === 0 ? "Nothing to copy" : "Copy complete",
        description:
          `${r.copied} shift${r.copied === 1 ? "" : "s"} copied, ` +
          `${r.skipped} skipped (already scheduled), ` +
          `${found} source shift${found === 1 ? "" : "s"} found — ${scopeLabel}.`,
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
            Copies the previous pay period forward into the period on the board,
            keeping each shift's time of day. Shifts already scheduled in the
            target period are kept — re-running only fills gaps.
          </DialogDescription>
        </DialogHeader>

        {windows && (
          <div className="flex items-center justify-center gap-3 rounded-md bg-muted/60 p-2 text-sm">
            <span className="font-medium">
              Last period: {fmt(windows.sourceStart)} – {fmt(windows.sourceEnd)}
            </span>
            <ArrowRight className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">
              This period: {fmt(windows.targetStart)} – {fmt(windows.targetEnd)}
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

        {result && (() => {
          const found = result.found ?? result.copied + result.skipped;
          const nothing = found === 0;
          return (
            <div
              className={
                nothing
                  ? "rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
                  : "rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"
              }
            >
              <span className="font-semibold">{result.copied}</span> shift
              {result.copied === 1 ? "" : "s"} copied,{" "}
              <span className="font-semibold">{result.skipped}</span> skipped
              (already scheduled),{" "}
              <span className="font-semibold">{found}</span> source shift
              {found === 1 ? "" : "s"} found.
              {nothing && (
                <span className="mt-1 block text-xs">
                  Nothing was scheduled in the previous period for this scope, so
                  there was nothing to copy.
                </span>
              )}
            </div>
          );
        })()}

        <DialogFooter>
          <Button variant="outline" onClick={() => { onOpenChange(false); reset(); }} disabled={busy}>
            {result ? "Close" : "Cancel"}
          </Button>
          <Button onClick={run} disabled={!caps.canManage || !scopeReady || busy || !windows}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {result ? "Copy again" : "Copy last period → this period"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
