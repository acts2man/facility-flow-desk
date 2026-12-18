import { useEffect, useRef } from "react";
import { setupRowNames } from "@/lib/walkthroughSections";

/**
 * Room items that are asked once per room (hot water at each bathroom, each caregiver room locked) start with one row per
 * room from the home's Home Setup: "Bathroom 1", "Bathroom 2", ... (owner decision 2026-12-18). Setup not filled in = one row.
 * `setup` undefined = still reading, wait; null = nothing to read (practice, or unreadable), use one row each.
 * An item that already has rows (a restored draft, or rows she removed) is never filled again.
 */
export default function useSeedSetupRows({ items, answers, seedRows, setup, enabled }) {
  const seeded = useRef(new Set());
  useEffect(() => {
    if (!enabled || setup === undefined || !Array.isArray(items)) return;
    for (const it of items) {
      if (seeded.current.has(it.id)) continue;
      const names = setupRowNames(it, setup);
      if (!names) continue;
      seeded.current.add(it.id);
      const has = Object.values(answers || {}).some((a) => a && a.item_id === it.id && a.row_id);
      if (!has && names.length) seedRows(it.id, names);
    }
  }, [enabled, items, setup, answers, seedRows]);
}
