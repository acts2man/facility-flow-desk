import React, { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Camera } from "lucide-react";
import { taskPhotos, signPhotoPaths } from "@/lib/overseerMaintenanceApi";

/**
 * The walkthrough photos behind a walkthrough repair task (and the finished-fix photo once closed).
 * `auto`: load at once (task detail). Otherwise a "Show photos" button loads them on tap (task cards), so a long list
 * does not sign every photo. The database decides who may list them (walkthrough_task_photos) and storage who may open each.
 */
export default function WalkthroughTaskPhotos({ task, auto = false }) {
  const [state, setState] = useState(auto ? "loading" : "idle");
  const [items, setItems] = useState([]);

  async function load() {
    setState("loading");
    const res = await taskPhotos(task.id);
    if (!res.ok) { setState(res.notAvailable ? "hidden" : "error"); return; }
    const paths = [...(res.photo_paths || []), ...(res.closed_photo_path ? [res.closed_photo_path] : [])];
    if (!paths.length) { setItems([]); setState("none"); return; }
    const urls = await signPhotoPaths(paths);
    setItems(paths.map((p) => ({ path: p, url: urls[p], closed: p === res.closed_photo_path })).filter((x) => x.url));
    setState("ready");
  }

  useEffect(() => { if (auto && task?.id) load(); }, [auto, task?.id]);

  if (!task || task.task_type !== "walkthrough_item" || state === "hidden") return null;
  if (state === "idle") {
    return (
      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs gap-1 mt-1" onClick={(e) => { e.stopPropagation(); load(); }}>
        <Camera className="w-3.5 h-3.5" /> Show photos
      </Button>
    );
  }
  if (state === "loading") return <p className="text-xs text-muted-foreground mt-1">Loading photos...</p>;
  if (state === "error") return <p className="text-xs text-muted-foreground mt-1">Photos could not be loaded.</p>;
  if (state === "none") {
    return <p className="text-xs text-muted-foreground mt-1" data-testid="walkthrough-no-photos">No photos were taken for this item.</p>;
  }
  return (
    <div className="flex gap-2 flex-wrap mt-1" data-testid="walkthrough-task-photos">
      {items.map((x) => (
        <a key={x.path} href={x.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
          <img src={x.url} alt={x.closed ? "Photo of the finished fix" : "Walkthrough photo"} loading="lazy"
            className="h-20 w-20 object-cover rounded border" />
        </a>
      ))}
    </div>
  );
}
