import { useEffect, useRef } from "react";
import { marCheckHomeResidents } from "@/lib/overseerMarCheckApi";
import { isResidentItem } from "@/lib/walkthroughResidents";

/**
 * Resident Check and Resident Care list every active resident of the home by name, so the overseer never types them.
 * Reads the home's residents once (the same read the MAR check uses), then fills each person item that has no rows yet.
 * An item that already has rows (a restored draft, or one she removed) is never filled again.
 * Employee-file rows (F02) and bathroom rows (P21B) are not residents and are never filled with resident names.
 */
export default function useSeedResidentRows({ items, answers, seedRows, facilityId, isPractice, enabled }) {
  const names = useRef(null); // null = not read yet; [] = read, nobody
  const asked = useRef(false);
  const seeded = useRef(new Set());
  const latest = useRef({});
  latest.current = { items, answers, seedRows };
  const fill = () => {
    const { items: its, answers: ans, seedRows: seed } = latest.current;
    for (const it of its || []) {
      if (!isResidentItem(it) || seeded.current.has(it.id)) continue;
      seeded.current.add(it.id);
      const has = Object.values(ans || {}).some((a) => a && a.item_id === it.id && a.row_id);
      if (!has && names.current.length) seed(it.id, names.current);
    }
  };
  useEffect(() => {
    if (!enabled || !Array.isArray(items) || !items.length) return;
    if (names.current) { fill(); return; }
    if (asked.current) return;
    asked.current = true;
    marCheckHomeResidents(isPractice ? null : facilityId).then((r) => {
      names.current = r?.ok && Array.isArray(r.residents) ? r.residents.map((x) => x.name).filter(Boolean) : [];
      fill();
    }).catch(() => { names.current = []; });
  }, [enabled, items, facilityId, isPractice]);
}
