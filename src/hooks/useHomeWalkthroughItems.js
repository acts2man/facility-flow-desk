import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { base44 } from "@/api/base44Client";
import { bedCount, bedroomCount, fireExtinguisherOnFile, itemsForHome, setupCount } from "@/lib/walkthroughSections";
import { todayLA } from "@/lib/dateLA";

/**
 * The walkthrough items for ONE home, shared by the plain walkthrough (WalkthroughForm) and the guided visit (GuidedVisit) so both
 * show the same list (owner decisions 2026-12-18):
 *   - bedroom sections follow the home's own room list (the Vacancy Tracker's rooms);
 *   - Home Setup: two or more living rooms draw the second one from the start; the caregiver-room count gives the caregiver-room rows;
 *   - "+ Add a second living room" draws it later (setLivingRoom2), and a restored draft that answered it draws it too;
 *   - the fire extinguisher service-date item (KD07) is left out while the CRM has a current expiration date for the home (2026-12-29);
 *   - the food supply item (P25) adds this home's meal numbers from its bed count (2026-12-29).
 * rawItems: walkthrough_items_list's items (null while loading). Practice and "no home" read nothing and use the defaults.
 * Returns { items, knownItems, setup, bedrooms, livingRoom2, setLivingRoom2 }.
 *   items      null until the room list has answered; the list never waits for Home Setup (only the room rows do: useSeedSetupRows).
 *   knownItems every item this home can have (Living Room 2 included): what the answer hook may keep from a restored draft.
 *   setup      undefined = still reading; null = nothing to read (practice, unreadable, or 8 seconds without an answer).
 */
export default function useHomeWalkthroughItems({ rawItems, facilityId, isPractice, answers }) {
  const noHome = isPractice || !facilityId;
  const [bedrooms, setBedrooms] = useState(noHome ? null : undefined);
  const [beds, setBeds] = useState(null);
  const [livingRoom2, setLivingRoom2] = useState(false);
  const [setup, setSetup] = useState(noHome ? null : undefined);

  useEffect(() => {
    if (noHome) return undefined;
    let live = true;
    (async () => {
      try {
        const rooms = await base44.entities.Room.filter({ facility_id: facilityId });
        if (!live) return;
        setBedrooms(bedroomCount(rooms));
        setBeds(bedCount(rooms));
        // The bed rows give the real count (two homes' room capacity is higher than their beds, read 2026-12-30); unreadable keeps the capacity.
        const roomIds = (rooms || []).map((r) => r.id).filter(Boolean);
        if (roomIds.length) {
          try {
            const bedRows = await base44.entities.Bed.filter({ room_id: { $in: roomIds } });
            if (live) setBeds(bedCount(rooms, bedRows));
          } catch { /* keep the capacity count */ }
        }
      } catch { if (live) setBedrooms(null); } // unreadable: the default count, never a blank walkthrough
    })();
    return () => { live = false; };
  }, [facilityId, noHome]);

  useEffect(() => {
    if (noHome) return undefined;
    let live = true;
    // A read that never answers must not hold the room rows forever: after 8 seconds use the defaults (one row each).
    const giveUp = setTimeout(() => { if (live) setSetup((cur) => (cur === undefined ? null : cur)); }, 8000);
    (async () => {
      try {
        const { data, error } = await supabase.rpc("home_setup_read", { p_facility_id: facilityId });
        if (!live) return;
        setSetup(!error && data && typeof data === "object" ? data : null);
        if (!error && setupCount(data?.living_rooms) >= 2) setLivingRoom2(true);
      } catch { if (live) setSetup(null); }
    })();
    return () => { live = false; clearTimeout(giveUp); };
  }, [facilityId, noHome]);

  // A second living room is drawn once she adds it, or when it already has an answer (a restored draft).
  useEffect(() => {
    if (livingRoom2 || !rawItems) return;
    if (rawItems.some((i) => i.section === "living_room_2" && answers?.[i.id]?.status)) setLivingRoom2(true);
  }, [rawItems, answers, livingRoom2]);

  const knownItems = useMemo(
    () => (rawItems && bedrooms !== undefined ? itemsForHome(rawItems, { bedrooms, livingRoom2: true }) : null),
    [rawItems, bedrooms],
  );
  const items = useMemo(
    () => (rawItems && bedrooms !== undefined
      ? itemsForHome(rawItems, {
        bedrooms, livingRoom2, caregiverRooms: setupCount(setup?.staff_rooms), fireExtinguisherOnFile: fireExtinguisherOnFile(setup, todayLA()), beds,
      })
      : null),
    [rawItems, bedrooms, livingRoom2, setup, beds],
  );
  return { items, knownItems, setup, bedrooms, livingRoom2, setLivingRoom2 };
}
