// App-wide "a task was assigned to you" pop-up, like the new-email toast.
// Mounted once in Layout. Rides the SAME ["tasks"] query the sidebar badge and
// the Tasks page use (row security decides what the login can read; the rules
// in src/lib/newTaskPopups.js keep it to the person's OWN tasks), re-read every
// minute and when the tab regains focus, so it fires when they open the CRM and
// as tasks arrive through the day. Never throws into the app.
import React, { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { listAll } from "@/lib/paginatedFetch";
import { useAuth } from "@/lib/AuthContext";
import { toast } from "@/components/ui/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { selectNewTasks, popupPlan, readSeenTaskIds, writeSeenTaskIds } from "@/lib/newTaskPopups";
import { readSoundMuted } from "@/lib/newEmailAlerts";
import { playChimeUnlessMuted } from "@/lib/newEmailChime";

export default function NewTaskPopups() {
  // The REAL login: a "view as" session must not pop up (or mark seen) the
  // viewed person's tasks.
  const { actualUser, isAuthReady } = useAuth();
  const uid = actualUser?.id || null;
  const navigate = useNavigate();
  const navRef = useRef(navigate);
  navRef.current = navigate;

  const { data: tasks } = useQuery({
    queryKey: ["tasks"],
    queryFn: async () => {
      const rows = await listAll("Task", "-created_at");
      return Array.isArray(rows) ? rows : [];
    },
    enabled: !!(isAuthReady && uid),
    staleTime: 5000,
    refetchInterval: 60000,
  });

  useEffect(() => {
    if (!uid || !tasks) return undefined;
    const run = () => {
      if (typeof document !== "undefined" && document.hidden) return; // wait until they are looking
      try {
        const seen = readSeenTaskIds(uid);
        const fresh = selectNewTasks(tasks, uid, seen);
        const plan = popupPlan(fresh);
        if (plan.kind === "none") return;
        const open = (
          <ToastAction onClick={() => navRef.current?.("/tasks")} className="cursor-pointer">
            Open
          </ToastAction>
        );
        if (plan.kind === "single") {
          plan.items.forEach((i) => toast({ title: i.title, description: i.description, action: open, duration: 20000 }));
        } else {
          toast({ title: plan.title, description: plan.description, action: open, duration: 20000 });
        }
        playChimeUnlessMuted(readSoundMuted(uid));
        writeSeenTaskIds(uid, [...seen, ...fresh.map((t) => t.id)]);
      } catch (e) {
        console.warn("new-task popup failed", e?.message || e);
      }
    };
    run();
    document.addEventListener("visibilitychange", run);
    return () => document.removeEventListener("visibilitychange", run);
  }, [tasks, uid]);

  return null;
}
