import React, { useMemo, useState } from "react";
import { Coffee, Loader2, Plus, Trash2, AlertTriangle } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { applyBreaksToPeriod } from "@/lib/schedulingData";

const toTimeInput = (v) => (v ? String(v).slice(0, 5) : "");
const fromTimeInput = (v) => (v && v.trim() ? v.trim() : null);

// The table stores only break_1 and break_2. Windows beyond that are supported
// in the UI (add/remove up to 4) but cannot persist until break_3_/break_4_
// columns exist. STORABLE_WINDOWS gates what actually writes.
const MAX_WINDOWS = 4;
const STORABLE_WINDOWS = 2;

/**
 * Break windows panel (BUILD 4). Bulk-applies break windows to shifts in the
 * current period, scoped to the whole board, one LLC, or one home. Supports
 * up to 4 windows with add/remove; defaults come from pay-cycle settings.
 */
export default function BreakWindowsPanel({
  open,
  onOpenChange,
  defaults,
  period,
  homes = [],
  llcOptions = [],
  caps = { canManage: false },
  onApplied,
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState("board"); // 'board' | 'llc' | 'home'
  const [llcId, setLlcId] = useState("");
  const [homeId, setHomeId] = useState("");
  const [windows, setWindows] = useState(null); // [{start,end}, …]

  // Seed the two default windows from pay-cycle settings the first time.
  const seed = () => ([
    {
      start: toTimeInput(defaults?.default_break_1_start) || "11:00",
      end: toTimeInput(defaults?.default_break_1_end) || "12:00",
    },
    {
      start: toTimeInput(defaults?.default_break_2_start) || "14:00",
      end: toTimeInput(defaults?.default_break_2_end) || "15:00",
    },
  ]);
  const list = windows || seed();

  const setWin = (i, patch) => {
    const next = list.map((w, idx) => (idx === i ? { ...w, ...patch } : w));
    setWindows(next);
  };
  const addWin = () => setWindows([...list, { start: "", end: "" }]);
  const removeWin = (i) => setWindows(list.filter((_, idx) => idx !== i));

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

  const hasUnstorable = list.length > STORABLE_WINDOWS;

  const applyBulk = async () => {
    if (!period?.period_start || !period?.period_end || !scopeReady) return;
    setBusy(true);
    try {
      // Only windows 1-2 map to real columns; extras are dropped (flagged in UI).
      const breaks = {
        break_1_start: fromTimeInput(list[0]?.start),
        break_1_end: fromTimeInput(list[0]?.end),
        break_2_start: fromTimeInput(list[1]?.start),
        break_2_end: fromTimeInput(list[1]?.end),
      };
      const n = await applyBreaksToPeriod(
        period.period_start,
        period.period_end,
        breaks,
        facilityIds,
      );
      toast({
        title: `Breaks applied to ${n} shift${n === 1 ? "" : "s"}`,
        description: hasUnstorable
          ? "Windows 1–2 saved. Windows 3–4 were not stored (no DB columns yet)."
          : undefined,
      });
      if (onApplied) await onApplied();
      onOpenChange(false);
    } catch (err) {
      console.error("[Scheduling] bulk break apply failed:", err);
      toast({
        variant: "destructive",
        title: "Apply failed",
        description: err?.message || err?.details || String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const scopeLabel =
    scope === "board" ? "every shift in this period"
      : scope === "llc" ? "every shift for the chosen LLC"
        : "every shift at the chosen home";

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Coffee className="h-5 w-5" /> Break windows
          </DialogTitle>
          <DialogDescription>
            Defaults come from the pay-cycle settings. Choose a scope, adjust the
            windows, and apply to {scopeLabel}.
          </DialogDescription>
        </DialogHeader>

        {/* Scope */}
        <div className="space-y-3">
          <div>
            <Label className="text-xs text-muted-foreground">Scope</Label>
            <Select value={scope} onValueChange={setScope} disabled={busy}>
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
              <Select value={llcId} onValueChange={setLlcId} disabled={busy}>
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
              <Select value={homeId} onValueChange={setHomeId} disabled={busy}>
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

        {/* Windows */}
        <div className="space-y-2">
          {list.map((w, i) => {
            const storable = i < STORABLE_WINDOWS;
            return (
              <div key={i} className="rounded-md border border-border p-2">
                <div className="mb-1 flex items-center justify-between">
                  <Label className="text-xs text-muted-foreground">
                    Break {i + 1}
                    {!storable && (
                      <span className="ml-2 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                        <AlertTriangle className="h-3 w-3" /> not stored yet
                      </span>
                    )}
                  </Label>
                  <Button
                    type="button" variant="ghost" size="icon" className="h-6 w-6 text-red-600"
                    disabled={!caps.canManage || busy}
                    onClick={() => removeWin(i)}
                    aria-label={`Remove break ${i + 1}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <Input type="time" value={w.start} disabled={!caps.canManage || busy}
                    onChange={(e) => setWin(i, { start: e.target.value })} className="w-[130px]" />
                  <span>–</span>
                  <Input type="time" value={w.end} disabled={!caps.canManage || busy}
                    onChange={(e) => setWin(i, { end: e.target.value })} className="w-[130px]" />
                </div>
              </div>
            );
          })}

          {list.length < MAX_WINDOWS && (
            <Button
              type="button" variant="outline" size="sm"
              disabled={!caps.canManage || busy}
              onClick={addWin}
            >
              <Plus className="mr-1 h-4 w-4" /> Add break window
            </Button>
          )}
        </div>

        {hasUnstorable && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800">
            The schedule currently stores only 2 break windows. Windows 3–4 are
            editable here but will not be saved until the
            {" "}<code>break_3_/break_4_</code> columns are added (a separate migration).
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={applyBulk} disabled={!caps.canManage || busy || !scopeReady}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
