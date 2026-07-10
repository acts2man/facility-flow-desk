import { useEffect, useRef } from "react";
import "./schedulerV7.css";
import * as schedApi from "@/lib/schedulerV7Data";
import { SHELL_HTML, initScheduler } from "./schedulerV7Core";

/**
 * SSC Care Scheduler (v7) — live board (React wrapper).
 *
 * Injects the verbatim v7 markup into a scoped root and runs the ported render
 * script against it (see schedulerV7Core.js), wired to live Supabase data via
 * schedulerV7Data.js. Styles are scoped under .ssc-sched-v7; the theme lives on
 * the root data-theme; document-level listeners are removed on unmount.
 */
export default function SchedulerV7() {
  const rootRef = useRef(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    root.innerHTML = SHELL_HTML;
    const cleanup = initScheduler(root, schedApi);
    return () => {
      if (typeof cleanup === "function") cleanup();
      root.innerHTML = "";
    };
  }, []);

  // data-theme defaults to "dark" to match the standalone file's initial state.
  return <div className="ssc-sched-v7" data-theme="dark" ref={rootRef} />;
}
