import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useOccupancyData } from "@/hooks/useOccupancyData";
import { telHref } from "@/lib/telHref";
import { TRACKER_QUERY_KEYS, fetchTrackerBillingProfiles } from "@/lib/vacancyTrackerData";
import {
  isMCRecup, isMCLongTerm, isMasterCare, isASC, isILS, isKaiser, isAlta, isPrivatePay,
} from "@/lib/payerCanonical";

/**
 * Resident Snapshot — live-data port of the approved premium mockup.
 *
 * DATA (all live, no hardcoded roster):
 *   • useOccupancyData() → facilities / rooms / beds / activeAssignments /
 *     perFacility (source of truth: Assignment → Bed → Room → Facility).
 *   • Residents fetched by id via base44.entities.Resident.filter({ id:{ $in } })
 *     (select * — id is included; the name on each row links to /residents/:id)
 *     built from the active assignments (mirrors FinanceCollections.jsx:63-71).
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

export default function ResidentSnapshot() {
  const [theme, setTheme] = useState("dark");
  const [query, setQuery] = useState("");
  const [payer, setPayer] = useState("ALL");

  // ── Live reads ────────────────────────────────────────────────────────────
  const occ = useOccupancyData();
  const { facilities, rooms, beds, activeAssignments, perFacility } = occ;

  const residentIds = useMemo(
    () => Array.from(new Set(activeAssignments.map((a) => a.resident_id).filter(Boolean))),
    [activeAssignments],
  );

  // Residents by id (mirrors FinanceCollections.jsx:63-71). Explicit limit so a
  // ~200-resident roster is never clipped by a default page cap.
  const residentsQ = useQuery({
    queryKey: ["snapshot-residents", residentIds.length],
    queryFn: () => (residentIds.length ? base44.entities.Resident.filter({ id: { $in: residentIds } }, null, residentIds.length) : []),
    enabled: residentIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  // Shared query keys with Occupancy.jsx so the React Query cache is reused.
  // Billing profiles use the tracker's complete read (every row, not 1,000).
  const billingQ = useQuery({ queryKey: TRACKER_QUERY_KEYS.billingProfiles, queryFn: fetchTrackerBillingProfiles });
  const aliasesQ = useQuery({ queryKey: ["payer-aliases"], queryFn: () => base44.entities.PayerAlias.list() });
  const holdsQ = useQuery({ queryKey: ["all-active-holds"], queryFn: () => base44.entities.ResidentHoldEvent.filter({ status: "active" }) });

  const residents = residentsQ.data || [];
  const billingProfiles = billingQ.data || [];
  const payerAliases = aliasesQ.data || [];
  const activeHolds = holdsQ.data || [];

  // ── Derivations ───────────────────────────────────────────────────────────
  const residentMap = useMemo(() => Object.fromEntries(residents.map((r) => [r.id, r])), [residents]);
  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map((a) => [a.id, a])), [payerAliases]);
  const bedById = useMemo(() => new Map(beds.map((b) => [b.id, b])), [beds]);
  const roomById = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms]);
  const perFacilityById = useMemo(() => {
    const m = {};
    for (const pf of perFacility) m[pf.facility.id] = pf;
    return m;
  }, [perFacility]);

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

  const totalPlaced = useMemo(
    () => Object.values(residentsByFacility).reduce((s, l) => s + l.length, 0),
    [residentsByFacility],
  );

  const isLoading = occ.isLoading || residentsQ.isLoading || billingQ.isLoading || aliasesQ.isLoading;
  const isError = occ.isError || residentsQ.isError || billingQ.isError || aliasesQ.isError;

  // ── Filter for render ─────────────────────────────────────────────────────
  const q = query.trim().toLowerCase();
  const cards = [];
  let shown = 0;
  if (!isLoading && !isError) {
    mainFacilities.forEach((f) => {
      let list = residentsByFacility[f.id] || [];
      if (payer !== "ALL") list = list.filter((r) => r.code === payer);
      const facName = cleanFacilityName(f.name);
      if (q) {
        list = list.filter((r) =>
          r.name.toLowerCase().includes(q) ||
          facName.toLowerCase().includes(q) ||
          (PAYER_NAME[r.code] || "").toLowerCase().includes(q));
      }
      if (!list.length) return;
      shown += list.length;
      const pf = perFacilityById[f.id];
      const occLabel = pf ? `${pf.occupied}/${pf.total}` : `${list.length}`;
      cards.push({ facility: f, facName, list, occLabel });
    });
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
          <span className="fl">Payer</span>
          <span className={`chip ${payer === "ALL" ? "on" : ""}`} onClick={() => setPayer("ALL")}>All</span>
          {PAYER_CHIPS.map(([code, label]) => (
            <span key={code} className={`chip ${payer === code ? "on" : ""}`} onClick={() => setPayer(code)}>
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
              {cards.map(({ facility, facName, list, occLabel }, i) => (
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
                  </div>
                </div>
              ))}
            </div>
            {shown === 0 && (
              <div className="empty">
                <div className="big">No matches</div>
                Try a different name or clear the payer filter.
              </div>
            )}
            <div className="foot">
              Live data from the occupancy tracker (Assignment → Bed → Room → Facility).
              Flags shown: Shared room, LOA (active hold), Pending wrap. Other statuses are hidden until a data source exists.
            </div>
          </>
        )}
      </div>
    </div>
  );
}
