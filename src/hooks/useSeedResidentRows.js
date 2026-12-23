import { useEffect, useRef, useState } from "react";
import { marCheckHomeResidents } from "@/lib/overseerMarCheckApi";
import { caregiverFilePeople } from "@/lib/caregiverFileApi";
import { isResidentItem, isCaregiverFileItem } from "@/lib/walkthroughResidents";
import { residentFormDatesApiRead } from "@/lib/walkthroughFormDatesApi";
import { isDatedForm, datesByName, expiredPatches } from "@/lib/walkthroughFormDates";
import { todayLA } from "@/lib/dateLA";

/**
 * Resident Check, Resident Care and the residents' files list every active resident of the home by name, so the overseer never
 * types them. Reads the home's residents once (the same read the MAR check uses), then fills each person item that has no rows yet.
 * Caregiver files (F02-...) are filled with who is on shift at the home today plus 2 picked at random (owner rule 2026-12-18).
 * An item that already has rows (a restored draft, or one she removed) is never filled again.
 * Bathroom rows (P21B) and caregiver-room rows (SR02) are not people and are never filled here.
 * LIC 602 / 603A / 625 read each resident's expiration date from the CRM (owner rule 2026-12-18): a form the CRM shows as expired
 * starts marked Out of date (its task says to renew it in the Compliance tab). Only rows filled here start answered; a draft's rows never change.
 * Returns the dates by name ({ [code]: { [name]: ymd|null } }, or null before / without them) for the form sheet's CRM line.
 */
export default function useSeedResidentRows({ items, answers, seedRows, facilityId, isPractice, walkthroughId, enabled }) {
  const names = useRef({ resident: null, caregiver: null }); // null = not read yet; [] = read, nobody
  const formDates = useRef(null);
  const [dates, setDates] = useState(null);
  const asked = useRef({ resident: false, caregiver: false });
  const seeded = useRef(new Set());
  const latest = useRef({});
  latest.current = { items, answers, seedRows };
  const fill = (kind) => {
    const { items: its, answers: ans, seedRows: seed } = latest.current;
    const list = names.current[kind];
    if (!list) return;
    const match = kind === "caregiver" ? isCaregiverFileItem : isResidentItem;
    for (const it of its || []) {
      if (!match(it) || seeded.current.has(it.id)) continue;
      seeded.current.add(it.id);
      const has = Object.values(ans || {}).some((a) => a && a.item_id === it.id && a.row_id);
      if (!has && list.length) seed(it.id, list, kind === "resident" ? expiredPatches(it, formDates.current, todayLA()) : undefined);
    }
  };
  useEffect(() => {
    if (!enabled || !Array.isArray(items) || !items.length) return;
    if (items.some(isResidentItem)) {
      if (names.current.resident) fill("resident");
      else if (!asked.current.resident) {
        asked.current.resident = true;
        marCheckHomeResidents(isPractice ? null : facilityId).then(async (r) => {
          const roster = r?.ok && Array.isArray(r.residents) ? r.residents : [];
          if (!isPractice && items.some(isDatedForm) && roster.length) {
            const byTable = await residentFormDatesApiRead(roster.map((x) => x.id)).catch(() => null);
            if (byTable) { formDates.current = datesByName(roster, byTable); setDates(formDates.current); }
          }
          names.current.resident = roster.map((x) => x.name).filter(Boolean);
          fill("resident");
        }).catch(() => { names.current.resident = []; });
      }
    }
    if (items.some(isCaregiverFileItem)) {
      if (names.current.caregiver) fill("caregiver");
      else if (!asked.current.caregiver) {
        asked.current.caregiver = true;
        (isPractice ? Promise.resolve([]) : caregiverFilePeople(facilityId, walkthroughId)).then((list) => {
          names.current.caregiver = Array.isArray(list) ? list : [];
          fill("caregiver");
        }).catch(() => { names.current.caregiver = []; });
      }
    }
  }, [enabled, items, facilityId, isPractice, walkthroughId]);
  return dates;
}
