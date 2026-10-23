import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { telHref } from "@/lib/telHref";
import {
  TRACKER_QUERY_KEYS,
  fetchTrackerAssignments, fetchTrackerBeds, fetchTrackerBillingProfiles, fetchTrackerResidents, fetchTrackerRooms,
} from "@/lib/vacancyTrackerData";
import { SNAPSHOT_VIEWS, vacantBedsByFacility, filterSnapshotHomes } from "@/lib/snapshotVacancies";
import {
  isMCRecup, isMCLongTerm, isMasterCare, isASC, isILS, isKaiser, isAlta, isPrivatePay,
} from "@/lib/payerCanonical";

/**
 * Resident Snapshot — live-data port of the approved premium mockup.
 *
 * DATA (all live, no hardcoded roster):
 *   • Facilities, rooms, beds, assignments and residents come from the SAME
 *     reads and query keys as the Business Vacancy Tracker (Occupancy.jsx):
 *     ["facilities"] plus the complete reads in vacancyTrackerData.js, so both
 *     tabs see the same rows (source of truth: Assignment → Bed → Room →
 *     Facility). The name on each row links to /residents/:id.
 *   • Red "open bed" cards: snapshotVacancies.js, using isBookableOpening()
 *     exactly as the tracker does, so their count is the tracker's Vacant.
 *   • Payer per resident derived through the canonical PayerAlias helpers
 *     (payerCanonical.js) off the resident's active BillingProfile — same
 *     precedence rule Occupancy.jsx uses (primary profile wins).
 *   • Flags derived ONLY from signals that cleanly exist today:
 *       - "Shared"       ← the resident's room is a shared room (room_type shared_*)
 *       - "LOA"          ← an active ResidentHoldEvent for the resident
 *       - "Pending wrap" ← wrap_packet_submitted_at != null AND
 *                          wrap_packet_resolved_at == null (submitted, unresolved)
 *     Moving / Conserved / Eviction / date flags are intentionally NOT emitted —
 *     no clean data source yet (see the build report). We never fabricate a flag.
 *
 * THEME: self-themed light/dark via a scoped data-theme on the wrapper (local
 * state, default "dark"), exactly like SchedulerV7. All styles live in
 * src/pages/vacancyTracker.css, scoped under .vt-snapshot.
 */

// Mockup payer codes → display names. "-" = no/unknown payer (neutral row).
const PAYER_NAME = { MC: "Master Care", REC: "Recuperative", ILS: "ILS", ASC: "ASC", KAI: "Kaiser", ALT: "Alta", PP: "Private Pay" };
// Filter chips (code, label) in mockup order.
const PAYER_CHIPS = [
  ["MC", "Master Care"], ["REC", "Recuperative"], ["ILS", "ILS"],
  ["ASC", "ASC"], ["KAI", "Kaiser"], ["ALT", "Alta"], ["PP", "Private Pay"],
];

// Classify a resident's payer into a mockup code from the canonical PayerAlias
// (preferred) with the same stored-string fallbacks Occupancy.jsx relies on.
// Recuperative is checked before generic MasterCare so REC never collapses to MC.
function payerCodeFor(alias, payerType) {
  const pt = payerType || "";
  if (isMCRecup(alias) || pt === "MasterCare_Recoup" || pt === "MasterCare_Recuperative") return "REC";
  if (isMCLongTerm(alias) || isMasterCare(alias) || /master\s*care/i.test(pt)) return "MC";
  if (isASC(alias)) return "ASC";
  if (isILS(alias) || pt === "ILS") return "ILS";
  if (isKaiser(alias) || pt === "Kaiser") return "KAI";
  if (isAlta(alias) || /alta/i.test(pt)) return "ALT";
  if (isPrivatePay(alias) || /private/i.test(pt)) return "PP";
  return null;
}

// Facility name without the UI-only "#NN " prefix (per CLAUDE.md §8).
function cleanFacilityName(name) {
  return (name || "").replace(/^#\d+\s*/, "").trim();
}

// Single-line street / city / state / zip for the card header. Any missing
// part is skipped so a facility with only a city still renders cleanly. State
// falls back to CA (the org is California-only, mirroring the prior "city, CA").
function facilityAddress(f) {
  const cityState = f.city ? `${f.city}, ${f.state || "CA"}` : (f.state || "");
  return [f.address, cityState, f.zip].filter(Boolean).join(" · ");
}

function initials(name) {
  const parts = (name || "").trim().split(/\s+/);
  const first = (parts[0] || "")[0] || "";
  const last = (parts[parts.length - 1] || "")[0] || "";
  return (first + last).toUpperCase();
}

// Mirror of the mockup's flagClass(): date-like → date, evict → red, everything
// else (shared/loa/pending/conserved/moving) → soft. Kept general so future
// flag sources drop in without a style change.
function flagClass(f) {
  if (/evict/i.test(f)) return "flag";
  if (/^\d/.test(f)) return "flag date";
  return "flag soft";
}

// Case-insensitive first-match highlight as React nodes (no innerHTML).
function Highlighted({ text, q }) {
  if (!q) return text;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

const SunIcon = () => (
  <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
);
const MoonIcon = () => (
  <svg viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
);
const SearchIcon = () => (
  <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
);

function Header({ theme, setTheme, totalPlaced }) {
  return (
    <div className="head">
      <div>
        <div className="eyebrow">Client Vacancy Tracker · 2026</div>
        <h1>Resident <em>Snapshot</em></h1>
        <div className="sub">Find any resident in seconds — search by name, home, or payer. Every bed at a glance, color-coded to the master tracker.</div>
      </div>
      <div className="head-right">
        <div className="toggle">
          <button type="button" className={theme === "light" ? "on" : ""} title="Light" onClick={() => setTheme("light")}><SunIcon /></button>
          <button type="button" className={theme === "dark" ? "on" : ""} title="Dark" onClick={() => setTheme("dark")}><MoonIcon /></button>
        </div>
        <div className="stat"><div className="n">{totalPlaced == null ? "—" : totalPlaced}</div><div className="l">Residents Placed</div></div>
      </div>
    </div>
  );
}

// The initial* props only set the starting filters (the tab mounts with none:
// All homes, payer All, empty search). Tests use them to render each view.
export default function ResidentSnapshot({ initialView = "all", initialPayer = "ALL", initialQuery = "" } = {}) {
  const [theme, setTheme] = useState("dark");
  const [query, setQuery] = useState(initialQuery);
  const [payer, setPayer] = useState(initialPayer);
  const [view, setView] = useState(initialView);

  // ── Live reads ────────────────────────────────────────────────────────────
  // Same query keys as Occupancy.jsx so both tabs share one cache and read the
  // same rows. Beds, rooms, assignments, residents and billing profiles use the
  // tracker's complete reads (every row, not the first 1,000).
  const facilitiesQ  = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const roomsQ       = useQuery({ queryKey: TRACKER_QUERY_KEYS.rooms,       queryFn: fetchTrackerRooms });
  const bedsQ        = useQuery({ queryKey: TRACKER_QUERY_KEYS.beds,        queryFn: fetchTrackerBeds });
  const assignmentsQ = useQuery({ queryKey: TRACKER_QUERY_KEYS.assignments, queryFn: fetchTrackerAssignments });
  const residentsQ   = useQuery({ queryKey: TRACKER_QUERY_KEYS.residents,   queryFn: fetchTrackerResidents });
  const billingQ = useQuery({ queryKey: TRACKER_QUERY_KEYS.billingProfiles, queryFn: fetchTrackerBillingProfiles });
  const aliasesQ = useQuery({ queryKey: ["payer-aliases"], queryFn: () => base44.entities.PayerAlias.list() });
  const holdsQ = useQuery({ queryKey: ["all-active-holds"], queryFn: () => base44.entities.ResidentHoldEvent.filter({ status: "active" }) });

  const facilities = facilitiesQ.data || [];
  const rooms = roomsQ.data || [];
  const beds = bedsQ.data || [];
  const assignments = assignmentsQ.data || [];
  const residents = residentsQ.data || [];
  const billingProfiles = billingQ.data || [];
  const payerAliases = aliasesQ.data || [];
  const activeHolds = holdsQ.data || [];

  // ── Derivations ───────────────────────────────────────────────────────────
  const activeAssignments = useMemo(() => assignments.filter((a) => a.status === "active"), [assignments]);
  const residentMap = useMemo(() => Object.fromEntries(residents.map((r) => [r.id, r])), [residents]);
  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map((a) => [a.id, a])), [payerAliases]);
  const bedById = useMemo(() => new Map(beds.map((b) => [b.id, b])), [beds]);
  const roomById = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms]);
  // facility id → { occupied, total } for the "N/M" pill: total = beds in the
  // home's rooms, occupied = active assignments on those beds (same math the
  // occupancy hook used for this pill).
  const perFacilityById = useMemo(() => {
    const facilityByRoom = new Map(rooms.map((r) => [r.id, r.facility_id]));
    const facilityByBed = new Map();
    const m = {};
    for (const f of facilities) m[f.id] = { occupied: 0, total: 0 };
    for (const b of beds) {
      const fid = facilityByRoom.get(b.room_id);
      if (!fid || !m[fid]) continue;
      facilityByBed.set(b.id, fid);
      m[fid].total++;
    }
    for (const a of activeAssignments) {
      const fid = facilityByBed.get(a.bed_id);
      if (fid) m[fid].occupied++;
    }
    return m;
  }, [facilities, rooms, beds, activeAssignments]);

  // resident_id → payer code, primary profile preferred (same rule as Occupancy).
  const payerByResident = useMemo(() => {
    const map = {};
    for (const p of billingProfiles) {
      if (p.status !== "active" || !p.resident_id) continue;
      const code = payerCodeFor(aliasMap[p.payer_alias_id], p.payer_type);
      if (!code) continue;
      if (!map[p.resident_id] || p.is_primary) map[p.resident_id] = code;
    }
    return map;
  }, [billingProfiles, aliasMap]);

  const onHold = useMemo(() => new Set(activeHolds.map((h) => h.resident_id)), [activeHolds]);

  // Main care homes only (exclude bed_lease facilities), sorted by home number.
  const mainFacilities = useMemo(
    () => facilities
      .filter((f) => f.facility_type === "main")
      .sort((a, b) => (Number(a.home_number) || 0) - (Number(b.home_number) || 0)),
    [facilities],
  );

  // facility id → [{ id, name, code, flags }] from active assignments.
  const residentsByFacility = useMemo(() => {
    const map = {};
    for (const a of activeAssignments) {
      const resident = residentMap[a.resident_id];
      if (!resident) continue;
      const bed = bedById.get(a.bed_id);
      const room = bed ? roomById.get(bed.room_id) : null;
      const facilityId = room && room.facility_id;
      if (!facilityId) continue;

      const flags = [];
      if (room && typeof room.room_type === "string" && room.room_type.startsWith("shared")) flags.push("Shared");
      if (onHold.has(resident.id)) flags.push("LOA");
      // "Pending wrap" = wrap packet submitted but not yet resolved. Real columns
      // wrap_packet_submitted_at + wrap_packet_resolved_at both exist (written in
      // WrapPacketSection.jsx). Never flags a never-submitted resident, so legacy
      // rows with null wrap fields are not false-positived.
      if (resident.wrap_packet_submitted_at != null && resident.wrap_packet_resolved_at == null) flags.push("Pending wrap");

      const name = `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || resident.name || "Unknown";
      if (!map[facilityId]) map[facilityId] = [];
      map[facilityId].push({ id: resident.id, name, code: payerByResident[resident.id] || "-", flags });
    }
    for (const k of Object.keys(map)) map[k].sort((x, y) => x.name.localeCompare(y.name));
    return map;
  }, [activeAssignments, residentMap, bedById, roomById, payerByResident, onHold]);

  // facility id → open beds (red cards), ordered by room then bed.
  const vacantByFacility = useMemo(
    () => vacantBedsByFacility(mainFacilities, rooms, beds),
    [mainFacilities, rooms, beds],
  );

  const totalPlaced = useMemo(
    () => Object.values(residentsByFacility).reduce((s, l) => s + l.length, 0),
    [residentsByFacility],
  );

  const reads = [facilitiesQ, roomsQ, bedsQ, assignmentsQ, residentsQ, billingQ, aliasesQ];
  const isLoading = reads.some((r) => r.isLoading);
  const isError = reads.some((r) => r.isError);

  // ── Filter for render ─────────────────────────────────────────────────────
  // Residents filter exactly as before (payer chip, then search on name / home
  // / payer). Red cards: hidden by any payer chip other than All, shown in a
  // search only when it matches the home's name. "Vacancies Only" shows red
  // cards alone and ignores the payer chips.
  const q = query.trim().toLowerCase();
  const payersIgnored = view === "vacancies_only";
  const cards = [];
  let shown = 0;
  if (!isLoading && !isError) {
    const homes = filterSnapshotHomes({
      facilities: mainFacilities.map((f) => ({ facility: f, facName: cleanFacilityName(f.name) })),
      residentsByFacility,
      vacantByFacility,
      view,
      payer,
      q,
      matchResident: (r, facName) =>
        (payer === "ALL" || r.code === payer) &&
        (!q ||
          r.name.toLowerCase().includes(q) ||
          facName.toLowerCase().includes(q) ||
          (PAYER_NAME[r.code] || "").toLowerCase().includes(q)),
    });
    for (const h of homes) {
      shown += h.list.length + h.vacant.length;
      const pf = perFacilityById[h.facility.id];
      const occLabel = pf ? `${pf.occupied}/${pf.total}` : `${h.list.length}`;
      cards.push({ ...h, occLabel });
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="vt-snapshot" data-theme={theme}>
      <div className="shell">
        <Header theme={theme} setTheme={setTheme} totalPlaced={isLoading ? null : totalPlaced} />

        <div className="searchwrap">
          <input
            className="search"
            placeholder="Search a resident, facility, or payer…"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <SearchIcon />
        </div>

        <div className="filters">
          <span className="fl">Show</span>
          {SNAPSHOT_VIEWS.map(([value, label]) => (
            <span key={value} className={`chip ${view === value ? "on" : ""}`} onClick={() => setView(value)}>{label}</span>
          ))}
        </div>

        {/* In "Vacancies Only" the payer chips are greyed out and ignored. */}
        <div className={`filters ${payersIgnored ? "off" : ""}`} aria-disabled={payersIgnored || undefined}>
          <span className="fl">Payer</span>
          <span className={`chip ${payer === "ALL" ? "on" : ""}`} onClick={() => !payersIgnored && setPayer("ALL")}>All</span>
          {PAYER_CHIPS.map(([code, label]) => (
            <span key={code} className={`chip ${payer === code ? "on" : ""}`} onClick={() => !payersIgnored && setPayer(code)}>
              <span className="swatch" style={{ background: `var(--${code.toLowerCase()})` }} />
              {label}
            </span>
          ))}
        </div>

        {isError ? (
          <div className="empty">
            <div className="big">Couldn’t load residents</div>
            There was a problem reading the live tracker. Refresh to try again.
          </div>
        ) : isLoading ? (
          <div className="grid">
            {Array.from({ length: 6 }).map((_, i) => (
              <div className="sk-card" key={i}>
                <div className="sk-h sk-shimmer" />
                {Array.from({ length: 4 }).map((__, j) => (
                  <div className="sk-row sk-shimmer" key={j} />
                ))}
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="grid">
              {cards.map(({ facility, facName, list, vacant, occLabel }, i) => (
                <div className="fac" key={facility.id} style={{ animationDelay: `${i * 30}ms` }}>
                  <div className="fac-h">
                    <div className="fac-id">
                      <div className="num">HOME #{facility.home_number}</div>
                      <div className="fn">{facName}</div>
                      <div className="loc">{facilityAddress(facility) || " "}</div>
                      {facility.phone && (
                        telHref(facility.phone)
                          ? <a className="tel" href={telHref(facility.phone)}>{facility.phone}</a>
                          : <div className="tel">{facility.phone}</div>
                      )}
                    </div>
                    <div className="occ">{occLabel}</div>
                  </div>
                  <div className="beds">
                    {list.map((r) => (
                      <div className={`bed b-${r.code}`} key={r.id}>
                        <div className="avatar">{initials(r.name)}</div>
                        {/* Only the name is the click target — the card body and
                            chips stay non-interactive. Same route the Residents
                            list / Occupancy grid use (/residents/:id), via the
                            router so it stays in-app, same tab. */}
                        <Link className="vt-nm" to={`/residents/${r.id}`}><Highlighted text={r.name} q={q} /></Link>
                        <div className="vt-chips">
                          {r.flags.map((fl, k) => (
                            <span className={flagClass(fl)} key={k}>{fl}</span>
                          ))}
                          {PAYER_NAME[r.code] && <span className="py">{PAYER_NAME[r.code]}</span>}
                        </div>
                      </div>
                    ))}
                    {/* Open beds: red, not clickable. Same beds the Business
                        Vacancy Tracker counts as Vacant. */}
                    {vacant.map((v) => (
                      <div className="bed vacant" key={v.id} data-vacant-bed="">
                        <div className="avatar">{v.bedLabel}</div>
                        <div className="vt-nm">Room {v.roomNumber} · Bed {v.bedLabel}</div>
                        <div className="vt-chips">
                          <span className="flag">Vacant</span>
                          <span className="py">{v.typeLabel}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            {shown === 0 && (
              <div className="empty">
                <div className="big">No matches</div>
                Try a different name, clear the payer filter, or switch to All homes.
              </div>
            )}
            <div className="foot">
              Live data from the occupancy tracker (Assignment → Bed → Room → Facility).
              Flags shown: Shared room, LOA (active hold), Pending wrap. Other statuses are hidden until a data source exists.
              Red cards are open beds, the same beds the Business Vacancy Tracker counts as Vacant.
            </div>
          </>
        )}
      </div>
    </div>
  );
}
