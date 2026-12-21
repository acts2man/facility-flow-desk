import { useEffect, useState } from "react";
import { isRepairTask } from "@/lib/repairTaskIds";

/** true once the server says this walkthrough task is a repair; false until then, and for every other task. */
export function useIsRepairTask(task) {
  const id = task?.task_type === "walkthrough_item" ? task.id : null;
  const [yes, setYes] = useState(false);
  useEffect(() => {
    let live = true;
    setYes(false);
    if (id) isRepairTask(id).then((v) => { if (live) setYes(v); });
    return () => { live = false; };
  }, [id]);
  return yes;
}
