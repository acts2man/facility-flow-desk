// "Phone notifications" on the calendar and Tasks pages: turn this phone on or off, send a test. The server (calendar-push)
// sends them: calendar reminders the morning of an activity and one hour before it, and a general sentence for each task
// alert ("You have 2 tasks due today. Open the CRM."). One switch covers both. hideWhenOn: the Tasks page shows the card
// only to offer it, and drops it once this phone is on (it is turned off again on the calendar page).
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { devicesLabel, pushSupport, readEnv, SUPPORT_MESSAGE, testSentMessage } from "@/lib/calendarPush";
import { currentSubscription, pushStatus, sendTestNotification, turnOffNotifications, turnOnNotifications } from "@/lib/calendarPushApi";

const HIDE_KEY = "calendar-push-card-hidden";

export default function PhoneNotificationsCard({ disabled = false, hideWhenOn = false }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [env] = useState(() => readEnv());
  const support = pushSupport(env);
  const [busy, setBusy] = useState(null);
  const [hereOn, setHereOn] = useState(null); // does THIS phone have a subscription
  const [hidden, setHidden] = useState(() => {
    try { return window.localStorage.getItem(HIDE_KEY) === "1"; } catch { return false; }
  });

  const statusQ = useQuery({ queryKey: ["calendar-push-status"], queryFn: pushStatus, staleTime: 60_000, retry: false });
  const devices = statusQ.data?.devices ?? 0;

  useEffect(() => {
    let alive = true;
    currentSubscription().then((s) => { if (alive) setHereOn(!!s); }).catch(() => { if (alive) setHereOn(false); });
    return () => { alive = false; };
  }, [devices]);

  // the database refused (not a calendar seat) or the migration is not live yet: show nothing
  if (statusQ.isError) return null;
  if (hideWhenOn && (statusQ.isLoading || hereOn === null || (hereOn && devices > 0))) return null;
  if (hidden && !hereOn) {
    return (
      <button type="button" className="text-xs text-muted-foreground underline" onClick={() => { setHidden(false); try { window.localStorage.removeItem(HIDE_KEY); } catch { /* ignore */ } }}>
        Phone notifications
      </button>
    );
  }

  async function run(kind, fn, okText) {
    setBusy(kind);
    try {
      const out = await fn();
      if (okText) {
        const m = okText(out);
        toast(typeof m === "string" ? { title: m } : m);
      }
      await qc.invalidateQueries({ queryKey: ["calendar-push-status"] });
      setHereOn(!!(await currentSubscription().catch(() => null)));
    } catch (e) {
      toast({ title: "That did not work", description: e.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-lg border bg-card p-3 text-sm space-y-2" data-testid="calendar-push-card">
      <div className="flex items-start gap-2">
        <Bell className="w-4 h-4 mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="font-medium">Phone notifications</div>
          <div className="text-muted-foreground">
            A notification at the top of your phone when you have tasks waiting, and before each calendar activity you are
            on. It never shows a resident's name or what a task says. {statusQ.isSuccess && <span>({devicesLabel(devices)})</span>}
          </div>
        </div>
        {!hereOn && (
          <button type="button" aria-label="Hide" className="text-muted-foreground hover:text-foreground"
            onClick={() => { setHidden(true); try { window.localStorage.setItem(HIDE_KEY, "1"); } catch { /* ignore */ } }}>
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {!support.ok && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">{SUPPORT_MESSAGE[support.reason]}</p>}

      <div className="flex flex-wrap gap-2">
        {support.ok && !hereOn && (
          <Button size="sm" disabled={disabled || !!busy || statusQ.isLoading}
            onClick={() => run("on", turnOnNotifications, () => "Notifications are on for this phone")}>
            {busy === "on" ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Bell className="w-4 h-4 mr-1" />}Turn on for this phone
          </Button>
        )}
        {devices > 0 && (
          <Button size="sm" variant="outline" disabled={disabled || !!busy}
            onClick={() => run("test", sendTestNotification, testSentMessage)}>
            {busy === "test" && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Send a test
          </Button>
        )}
        {hereOn && (
          <Button size="sm" variant="ghost" disabled={disabled || !!busy}
            onClick={() => run("off", turnOffNotifications, () => "Notifications are off for this phone")}>
            {busy === "off" ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <BellOff className="w-4 h-4 mr-1" />}Turn off for this phone
          </Button>
        )}
      </div>
    </div>
  );
}
