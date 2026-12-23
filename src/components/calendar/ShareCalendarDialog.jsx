// Sharing between people in the same group (overseers, placement, office) (calendar_share_set). Leadership always sees every overseer's calendar; another overseer sees
// hers only while she turns it on here, and never her tasks or residents she cannot open herself.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { calendarShareList, calendarShareSet } from "@/lib/calendarApi";
import { useState } from "react";

export default function ShareCalendarDialog({ open, onOpenChange }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["calendar-share-list"], queryFn: calendarShareList, enabled: open });
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const list = q.data?.overseers || [];

  const toggle = async (userId, on) => {
    setBusy(userId); setError(null);
    try {
      await calendarShareSet(userId, on);
      await qc.invalidateQueries({ queryKey: ["calendar-share-list"] });
      await qc.invalidateQueries({ queryKey: ["calendar-people"] });
    } catch (e) { setError(e.message); }
    finally { setBusy(null); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Share my calendar</DialogTitle>
          <DialogDescription>
            Executives and leadership always see your calendar. Turn a name on to let a teammate in your group see it too (your tasks stay private).
          </DialogDescription>
        </DialogHeader>
        {q.isLoading ? (
          <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
        ) : list.length === 0 ? (
          <p className="text-sm text-muted-foreground">There is nobody else in your group.</p>
        ) : (
          <ul className="divide-y">
            {list.map((p) => (
              <li key={p.user_id} className="flex items-center justify-between py-2">
                <div>
                  <div className="text-sm font-medium">{p.name}</div>
                  {p.i_can_see && <div className="text-xs text-muted-foreground">Shares hers with you</div>}
                </div>
                <Switch checked={!!p.can_see_mine} disabled={busy === p.user_id}
                  onCheckedChange={(v) => toggle(p.user_id, v)} aria-label={`Share with ${p.name}`} />
              </li>
            ))}
          </ul>
        )}
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
