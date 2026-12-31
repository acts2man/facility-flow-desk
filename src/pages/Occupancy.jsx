import React, { useMemo, useState } from "react";
import { ALERT_TYPE_CONFIG } from "@/components/residents/ResidentAlertsTab";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Building2, BedDouble, MapPin, Phone, ExternalLink, User, ChevronDown, ChevronUp, Filter } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import PageHeader from "@/components/PageHeader";
import OccupancyBar from "@/components/facility/OccupancyBar";
import { getFlagColorClass } from "@/lib/healthFlags";
import { textureAlert } from "@/lib/residentDiet";
import { isASC, isILS, isKaiser, isMCRecup } from "@/lib/payerCanonical";
import { getBedStatusColor, OCCUPIED_STATUSES, BED_STATUS_META, isNotInUseBed } from "@/lib/bedStatusColor";
import { buildBillingReviewMap, BILLING_REVIEW_REASONS } from "@/lib/billingReview";
import { countBookableOpenings } from "@/lib/bookableOpenings";
import { roomTypeLabel, roomMismatches } from "@/lib/roomType";
import { canChangeRoomType } from "@/lib/permissions";
import { useAuth } from "@/lib/AuthContext";
import ChangeRoomTypeDialog from "@/components/vacancy/ChangeRoomTypeDialog";
import { todayLA } from "@/lib/dateLA";
import { indexTentativeHolds, countTentativeCards, cardPlaceText, cardPlaceTitle, TENTATIVE_STYLE } from "@/lib/tentativeHold";
import TentativeCard from "@/components/vacancy/TentativeCard";
import { fetchHoldLeads, HOLD_LEADS_QUERY_KEY } from "@/lib/tentativeHoldData";
import {
  TRACKER_QUERY_KEYS,
  fetchTrackerAssignments,
  fetchTrackerBeds,
  fetchTrackerBillingProfiles,
  fetchTrackerResidents,
  fetchTrackerRooms,
} from "@/lib/vacancyTrackerData";
import {
  VACANCY_FILTER_ALL,
  VACANCY_FILTER_HAS_VACANCY,
  VACANCY_FILTER_VACANCIES_ONLY,
  TENTATIVE_TILE,
  nextTile,
  isCardFilterOn,
  bedCardMatches,
  tentativeCardMatches,
  buildBedStatusMap,
  facilityHasMatchingCard,
} from "@/lib/vacancyTrackerFilters";
import SignedImage from "@/components/ui/SignedImage";

// Room-type pill colors, keyed by roomTypeLabel(...).tone.
const ROOM_TYPE_TONE_CLASS = {
  male:    "bg-sky-100 text-sky-800 border-sky-300",
  female:  "bg-pink-100 text-pink-800 border-pink-300",
  private: "bg-violet-100 text-violet-800 border-violet-300",
  staff:   "bg-slate-100 text-slate-700 border-slate-300",
  unset:   "bg-amber-100 text-amber-800 border-amber-400",
};

// One header row per room in the bed grid: plain-word type, a red Mismatch
// flag derived live from the room's current residents, and (for the four
// allowed roles) the Change type button.
function RoomHeader({ room, residents, canChange, onChangeType }) {
  const { label, tone } = roomTypeLabel(room.room_type);
  const mismatched = roomMismatches(room.room_type, residents);
  return (
    <div className="col-span-full flex flex-wrap items-center gap-2 pt-1">
      <span className="text-sm font-semibold text-foreground">Room {room.room_number}</span>
      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full border ${ROOM_TYPE_TONE_CLASS[tone]}`}>
        {label}
      </span>
      {mismatched.length > 0 && (
        <span
          className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-600 text-white"
          title={`Doesn't match: ${mismatched.map(r => `${r.first_name || ""} ${r.last_name || ""}`.trim()).join(", ")}`}
        >
          Mismatch
        </span>
      )}
      {canChange && (
        <button
          type="button"
          onClick={() => onChangeType(room)}
          className="text-xs font-medium text-primary hover:underline"
        >
          Change type
        </button>
      )}
    </div>
  );
}

function ResidentAvatar({ resident, size = "lg" }) {
  const imgUrl = resident?.profile_image_url;
  const sizeClass = size === "lg" ? "w-14 h-14" : "w-8 h-8";
  const iconSize = size === "lg" ? "w-6 h-6" : "w-4 h-4";

  if (imgUrl) {
    return (
      <SignedImage
        src={imgUrl}
        alt={`${resident.first_name} ${resident.last_name}`}
        className={`${sizeClass} rounded-full object-cover border-2 border-white/60 shadow`}
      />
    );
  }
  return (
    <div className={`${sizeClass} rounded-full bg-white/30 flex items-center justify-center border-2 border-white/40 shadow`}>
      <User className={`${iconSize} text-white`} />
    </div>
  );
}

export function BedCard({ bed, assignment, resident, roomLabel, isRecuperative, isOnHold, payerColor, payerLabel, residentAlerts, healthFlags, billingReview = null }) {
  // Color + status come from the shared helper so desktop and mobile can never
  // diverge, and every bed maps to one of the 8 legend states (no bg-card white
  // fall-through). cardStyle keeps the gradient look for occupied substates
  // (incl. the PR #363 blue/forest payer colors) and a flat fill for vacant
  // (red), reserved (cyan), and not-available (gray).
  const { status, cardStyle, textColor, label } = getBedStatusColor({
    bed, assignment, resident, isOnHold, isRecuperative, payerColor, billingReview,
  });
  // Grey "needs billing review" card: light background, so dark text. Its
  // status line reads the reason (Recup Ended / No Billing Profile) and keeps
  // the On Hold pill when that applies too.
  const review = status === "billing_review";

  // Show the full resident card only for an occupied substate WITH a resident
  // record. Non-assignment states (vacant/reserved/not-available) and the
  // active-but-missing-resident edge case (status 'filled', no resident) render
  // a plain colored state chip instead.
  const showResident = OCCUPIED_STATUSES.has(status) && !!resident;

  const Wrapper = showResident ? Link : "div";
  const wrapperProps = showResident ? { to: `/residents/${resident.id}` } : {};

  return (
    <Wrapper
      {...wrapperProps}
      className={`relative rounded-xl overflow-hidden border-2 transition-all block shadow-sm ${
        showResident ? "shadow-md hover:opacity-90 cursor-pointer" : ""
      }`}
      style={cardStyle}
    >
      {/* Room label pill — translucent so it stays legible on every state color. */}
      <div
        className="absolute top-2 left-2 text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
        style={{ background: "rgba(0,0,0,0.18)", color: textColor }}
      >
        Rm {roomLabel} · Bed {bed.bed_label}
      </div>

      <div className="flex flex-col items-center justify-center gap-2 px-3 pt-8 pb-4 min-h-[130px]">
        {showResident ? (
          <>
            <ResidentAvatar resident={resident} size="lg" />
            <div className="text-center">
              <p className={`${review ? "text-gray-900" : "text-white"} font-semibold text-sm leading-tight`}>
                {resident.first_name} {resident.last_name}
              </p>
              {resident.primary_diagnosis && (
                <p className={`${review ? "text-gray-700" : "text-white/70"} text-[11px] mt-0.5 leading-tight line-clamp-1`}>
                  {resident.primary_diagnosis}
                </p>
              )}
            </div>
            <div className="flex items-center gap-1 mt-0.5">
              <div className={`w-1.5 h-1.5 rounded-full ${review ? "bg-gray-700" : "bg-white/80"} animate-pulse`} />
              <span className={`${review ? "text-gray-800 font-bold" : "text-white/80 font-medium"} text-[10px] uppercase tracking-wide`}>
                {review ? label : isOnHold ? "On Hold" : isRecuperative ? "Recuperative" : "Occupied"}
              </span>
            </div>
            {isOnHold && billingReview && (
              <span className="text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-white/90 text-gray-800">
                {BILLING_REVIEW_REASONS[billingReview] || "Billing review"}
              </span>
            )}
            {textureAlert(resident?.food_texture) && (
              <span data-testid="texture-alert" className="w-full text-center text-[11px] font-extrabold tracking-wide px-1.5 py-0.5 mt-1 rounded bg-red-600 text-white ring-2 ring-white">
                {textureAlert(resident.food_texture)}
              </span>
            )}
            {healthFlags && healthFlags.length > 0 && (
              <div className="w-full mt-1 bg-black/30 rounded-md px-1.5 py-1 flex flex-wrap gap-1">
                {healthFlags.map((flag, i) => {
                  const colorClass = getFlagColorClass(flag);
                  return (
                    <span key={i} className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full leading-tight ring-1 ring-white/70 ${colorClass}`}>
                      {flag}
                    </span>
                  );
                })}
              </div>
            )}
            {residentAlerts && residentAlerts.length > 0 && (
              <div className="w-full mt-1.5 bg-black/40 rounded-md px-1.5 py-1 flex flex-wrap gap-1">
                {residentAlerts.map((alert, i) => {
                  const cfg = ALERT_TYPE_CONFIG[alert.alert_type] || { label: alert.alert_type, color: "bg-gray-500 text-white" };
                  return (
                    <span key={i} className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full leading-tight ${cfg.color}`}>
                      {alert.label.length > 18 ? alert.label.slice(0, 17) + "…" : alert.label}
                    </span>
                  );
                })}
              </div>
            )}
            {!isRecuperative && !isOnHold && payerLabel && (
              <div className="absolute top-2 right-2 bg-black/30 backdrop-blur-sm text-white text-[9px] font-bold px-1.5 py-0.5 rounded-full leading-tight max-w-[70px] truncate text-center">
                {payerLabel}
              </div>
            )}
          </>
        ) : (
          <>
            <div
              className="w-14 h-14 rounded-full flex items-center justify-center border-2 border-dashed"
              style={{ borderColor: textColor, background: "rgba(255,255,255,0.12)" }}
            >
              <BedDouble className="w-6 h-6" style={{ color: textColor, opacity: 0.85 }} />
            </div>
            <p className="text-sm font-semibold" style={{ color: textColor }}>{label}</p>
          </>
        )}
      </div>
    </Wrapper>
  );
}

function FacilityPanel({ facility, rooms, beds, activeAssignments, facilityIdByBedId, residentMap, recuperativeResidentIds, onHoldResidentIds, residentPayerColorMap = {}, residentPayerLabelMap, residentAlertsMap = {}, residentHealthFlagsMap = {}, canChangeType = false, holdIndex = null, billingReviewMap = null, statusByBedId = null, cardFilters = null }) {
  const [expanded, setExpanded] = useState(true);
  const [typeRoom, setTypeRoom] = useState(null);

  const facilityRoomIds = useMemo(() => new Set(rooms.map(r => r.id)), [rooms]);
  const facilityBeds    = useMemo(() => beds.filter(b => facilityRoomIds.has(b.room_id)), [beds, facilityRoomIds]);
  const bedIds          = useMemo(() => new Set(facilityBeds.map(b => b.id)), [facilityBeds]);

  const activeAssignmentByBed = useMemo(() => {
    const map = {};
    for (const a of activeAssignments) {
      if (bedIds.has(a.bed_id)) map[a.bed_id] = a;
    }
    return map;
  }, [activeAssignments, bedIds]);

  // Occupied is assignment-driven (resolve assignment -> bed -> facility) so the
  // header/bar reflect real occupancy even if a bed slice is incomplete.
  const occupied = useMemo(
    () => activeAssignments.filter(a => facilityIdByBedId.get(a.bed_id) === facility.id).length,
    [activeAssignments, facilityIdByBedId, facility.id],
  );
  const total    = facilityBeds.length;
  // "Vacant" = bookable openings only: a vacant bed in an active, resident-type
  // room. Empty caregiver/office beds are NOT openings (shared predicate).
  const roomById = useMemo(() => new Map(rooms.map(r => [r.id, r])), [rooms]);
  const vacant   = useMemo(() => countBookableOpenings(facilityBeds, roomById), [facilityBeds, roomById]);
  const pct      = total > 0 ? Math.round((occupied / total) * 100) : 0;

  const sortedRooms = useMemo(() =>
    [...rooms].sort((a, b) => a.room_number.localeCompare(b.room_number, undefined, { numeric: true })),
    [rooms]
  );

  // Build flat list of all bed cards sorted by room then bed
  const allBedCards = useMemo(() => {
    const cards = [];
    for (const room of sortedRooms) {
      const roomBeds = facilityBeds
        .filter(b => b.room_id === room.id)
        .sort((a, b) => a.bed_label.localeCompare(b.bed_label, undefined, { numeric: true }));
      for (const bed of roomBeds) {
        const assignment = activeAssignmentByBed[bed.id];
        const resident   = assignment ? residentMap[assignment.resident_id] : null;
        cards.push({ bed, assignment, resident, room, payerLabel: resident ? (residentPayerLabelMap[resident.id] || "") : "" });
      }
    }
    return cards;
  }, [sortedRooms, facilityBeds, activeAssignmentByBed, residentMap, residentPayerLabelMap]);

  // Bed cards grouped under their room, and each room's CURRENT residents
  // (active assignment -> bed -> room) for the room-type Mismatch flag.
  const cardsByRoom = useMemo(() => {
    const map = new Map(sortedRooms.map(r => [r.id, []]));
    for (const c of allBedCards) map.get(c.room.id)?.push(c);
    return map;
  }, [sortedRooms, allBedCards]);
  const residentsByRoom = useMemo(() => {
    const map = new Map();
    for (const [roomId, cards] of cardsByRoom) map.set(roomId, cards.map(c => c.resident).filter(Boolean));
    return map;
  }, [cardsByRoom]);

  // Colour tile / "Vacancies Only": only matching cards show, and a room with
  // none loses its header too. The numbers above still count every bed.
  const cardFilterOn = !!cardFilters && isCardFilterOn(cardFilters);
  const visibleRooms = useMemo(() => sortedRooms.map(room => {
    const cards = cardsByRoom.get(room.id) || [];
    const holds = holdIndex?.byRoom.get(room.id) || [];
    if (!cardFilterOn) return { room, cards, holds };
    return {
      room,
      cards: cards.filter(c => bedCardMatches(statusByBedId?.get(c.bed.id), room, cardFilters)),
      holds: tentativeCardMatches(cardFilters) ? holds : [],
    };
  }).filter(v => !cardFilterOn || v.cards.length > 0 || v.holds.length > 0),
  [sortedRooms, cardsByRoom, holdIndex, cardFilterOn, statusByBedId, cardFilters]);

  const statusColor =
    pct >= 95 ? "bg-red-100 text-red-700 border-red-300" :
    pct >= 80 ? "bg-amber-100 text-amber-700 border-amber-300" :
                "bg-emerald-100 text-emerald-700 border-emerald-300";

  return (
    <Card className="overflow-hidden shadow-sm">
      {/* Facility Header */}
      <div className="bg-gradient-to-r from-slate-800 to-slate-700 px-6 py-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <Building2 className="w-4 h-4 text-slate-300 shrink-0" />
              <h3 className="text-white font-bold text-lg leading-tight">{facility.name}</h3>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4 mt-1">
              {facility.administrator_contact && (
                <div className="flex items-center gap-1.5 text-slate-300 text-sm">
                  <Phone className="w-3.5 h-3.5 shrink-0" />
                  <span>{facility.administrator_contact}</span>
                </div>
              )}
              {facility.address && (
                <div className="flex items-center gap-1.5 text-slate-300 text-sm">
                  <MapPin className="w-3.5 h-3.5 shrink-0" />
                  <span>{facility.address}</span>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className={`text-xs px-2.5 py-1 rounded-full border font-bold ${statusColor}`}>
              {pct}% Full
            </span>
            <Link
              to={`/facilities/${facility.id}`}
              className="text-slate-300 hover:text-white"
              title="View facility"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>

        {/* Stats + progress */}
        <div className="flex items-center gap-5 mt-3">
          <div className="text-center">
            <p className="text-white font-bold text-xl">{occupied}</p>
            <p className="text-slate-400 text-xs">Occupied</p>
          </div>
          <div className="text-center">
            <p className="text-emerald-400 font-bold text-xl">{vacant}</p>
            <p className="text-slate-400 text-xs">Vacant</p>
          </div>
          <div className="text-center">
            <p className="text-slate-300 font-bold text-xl">{total}</p>
            <p className="text-slate-400 text-xs">Total Beds</p>
          </div>
          <div className="flex-1 max-w-xs">
            <OccupancyBar total={total} occupied={occupied} showCounts={false} />
          </div>
        </div>
      </div>

      {/* Toggle button */}
      <button
        onClick={() => setExpanded(v => !v)}
        className="w-full flex items-center justify-center gap-1.5 py-2 bg-muted/40 hover:bg-muted/70 transition-colors text-xs text-muted-foreground font-medium border-b border-border"
      >
        {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        {expanded ? "Collapse" : `Show ${allBedCards.length} beds`}
      </button>

      {/* Bed Grid */}
      {expanded && (
        <CardContent className="p-4">
          {allBedCards.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">No beds configured for this facility.</p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
              {visibleRooms.map(({ room, cards, holds }) => (
                <React.Fragment key={room.id}>
                  <RoomHeader
                    room={room}
                    residents={residentsByRoom.get(room.id) || []}
                    canChange={canChangeType}
                    onChangeType={setTypeRoom}
                  />
                  {cards.map(({ bed, assignment, resident, payerLabel }) => (
                  <BedCard
                    key={bed.id}
                    bed={bed}
                    assignment={assignment}
                    resident={resident}
                    roomLabel={room.room_number}
                    isRecuperative={!!(resident && recuperativeResidentIds.has(resident.id))}
                    isOnHold={!!(resident && onHoldResidentIds.has(resident.id))}
                    payerColor={resident ? (residentPayerColorMap[resident.id] || null) : null}
                    payerLabel={payerLabel}
                    residentAlerts={resident ? (residentAlertsMap[resident.id] || []) : []}
                    healthFlags={resident ? (residentHealthFlagsMap[resident.id] || []) : []}
                    billingReview={resident ? (billingReviewMap?.get(resident.id) || null) : null}
                  />
                  ))}
                  {holds.map(hold => (
                    <TentativeCard
                      key={`tentative-${hold.leadId}`}
                      hold={hold}
                      placeText={cardPlaceText(hold, room.room_number)}
                      placeTitle={cardPlaceTitle(hold, facilityBeds)}
                    />
                  ))}
                </React.Fragment>
              ))}
            </div>
          )}
        </CardContent>
      )}
      {canChangeType && (
        <ChangeRoomTypeDialog
          open={!!typeRoom}
          onOpenChange={(v) => { if (!v) setTypeRoom(null); }}
          room={typeRoom}
          facilityName={facility.name}
          residents={typeRoom ? (residentsByRoom.get(typeRoom.id) || []) : []}
        />
      )}
    </Card>
  );
}

// The colour legend, as filter tiles: click one to show only its cards, click
// it again to clear. The selected tile is ringed and the others dimmed.
export function LegendTiles({ items, selected = null, onSelect }) {
  return (
    <div className="flex flex-wrap gap-2 mb-4">
      {items.map(({ key, label, color, text, dashed }) => {
        const isSelected = selected === key;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={isSelected}
            data-tile={key}
            title={isSelected ? "Click again to show every card" : `Show only ${label} cards`}
            onClick={() => onSelect(nextTile(selected, key))}
            className={`flex-1 min-w-[120px] flex items-center justify-center py-2 px-3 rounded font-bold text-xs tracking-widest uppercase cursor-pointer transition-opacity ${
              isSelected ? "ring-2 ring-offset-2 ring-foreground" : selected ? "opacity-40 hover:opacity-70" : ""
            }`}
            style={{ backgroundColor: color, color: text, ...(dashed ? { border: `2px dashed ${dashed}` } : {}) }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

// `initialFilters` only seeds the filter state (tests); the page passes none.
export default function Occupancy({ initialFilters = {} } = {}) {
  const { functionalRole } = useAuth();
  const canChangeType = canChangeRoomType(functionalRole);
  const { data: facilities = [],  isLoading: loadingF } = useQuery({ queryKey: ["facilities"],  queryFn: () => base44.entities.Facility.list() });
  const { data: rooms = [],       isLoading: loadingR } = useQuery({ queryKey: TRACKER_QUERY_KEYS.rooms,       queryFn: fetchTrackerRooms });
  const { data: beds = [],        isLoading: loadingB } = useQuery({ queryKey: TRACKER_QUERY_KEYS.beds,        queryFn: fetchTrackerBeds });
  const { data: assignments = [], isLoading: loadingA } = useQuery({ queryKey: TRACKER_QUERY_KEYS.assignments, queryFn: fetchTrackerAssignments });
  const { data: residents = [] }        = useQuery({ queryKey: TRACKER_QUERY_KEYS.residents,       queryFn: fetchTrackerResidents });
  const { data: billingProfiles = [] }  = useQuery({ queryKey: TRACKER_QUERY_KEYS.billingProfiles, queryFn: fetchTrackerBillingProfiles });
  const { data: activeHoldEvents = [] } = useQuery({ queryKey: ["all-active-holds"],  queryFn: () => base44.entities.ResidentHoldEvent.filter({ status: "active" }) });
  const { data: allResidentAlerts = [] } = useQuery({ queryKey: ["all-resident-alerts"], queryFn: () => base44.entities.ResidentAlert.filter({ is_active: true }) });
  const { data: allHealthFlags = [] } = useQuery({ queryKey: ["all-resident-health-flags"], queryFn: () => base44.entities.ResidentHealthFlag.list() });
  // PayerAlias is the canonical source for payer dispatch. It's needed to color
  // ASC cards: ASC has NO distinct payer_type (its canonical 'asc' stores
  // payer_type='Other'), so only PayerAlias.canonical identifies it. This is a
  // read-only, display-only fetch and is intentionally NOT part of `isLoading`
  // (payer colors are an enhancement; the board renders without waiting on it).
  const { data: payerAliases = [] } = useQuery({ queryKey: ["payer-aliases"], queryFn: () => base44.entities.PayerAlias.list() });
  // Tentative holds from leads (lead.target_room_id / target_bed_id). Display
  // only, NOT part of isLoading, and never fed into Occupied / Vacant /
  // openings / Mismatch: each hold is its own card plus the header counter.
  const { data: holdLeads = [] } = useQuery({ queryKey: HOLD_LEADS_QUERY_KEY, queryFn: fetchHoldLeads });
  const holdIndex = useMemo(() => indexTentativeHolds(holdLeads, todayLA()), [holdLeads]);

  const isLoading = loadingF || loadingR || loadingB || loadingA;

  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);

  // Bed-lease facilities (facility_type === 'bed_lease') are outside homes we
  // rent beds in; they must NOT appear in the vacancy tracker or count toward
  // occupancy. Restrict facilities — and their rooms/beds — to main care homes.
  const mainFacilities = useMemo(() => facilities.filter(f => f.facility_type === "main"), [facilities]);
  const mainFacilityIds = useMemo(() => new Set(mainFacilities.map(f => f.id)), [mainFacilities]);
  const mainRooms = useMemo(() => rooms.filter(r => mainFacilityIds.has(r.facility_id)), [rooms, mainFacilityIds]);
  const mainRoomIds = useMemo(() => new Set(mainRooms.map(r => r.id)), [mainRooms]);
  const mainBeds = useMemo(() => beds.filter(b => mainRoomIds.has(b.room_id)), [beds, mainRoomIds]);

  const activeAssignments = useMemo(() => assignments.filter(a => a.status === "active"), [assignments]);
  const residentMap       = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);

  // Recuperative → pink. Recuperative is stored under two different payer_type
  // strings across the app ("MasterCare_Recoup" via BillingProfileAudit,
  // "MasterCare_Recuperative" via BillingProfileSection/import), and the
  // canonical source of truth is PayerAlias.canonical === 'mastercare_recuperative'.
  // Match all three so every recuperative resident is colored (the original
  // check only caught "MasterCare_Recoup").
  const recuperativeResidentIds = useMemo(() => {
    const ids = new Set();
    for (const p of billingProfiles) {
      if (p.status !== "active") continue;
      if (
        p.payer_type === "MasterCare_Recoup" ||
        p.payer_type === "MasterCare_Recuperative" ||
        isMCRecup(aliasMap[p.payer_alias_id])
      ) {
        ids.add(p.resident_id);
      }
    }
    return ids;
  }, [billingProfiles, aliasMap]);

  // Payer color buckets for PRESENT residents who are neither on hold nor
  // recuperative (those take precedence in BedCard). ILS + Kaiser share blue;
  // ASC is forest green. Detection prefers the canonical PayerAlias, falling
  // back to the exact stored payer_type strings for ILS/Kaiser (ASC has none).
  // Primary profile wins when a resident has multiple active payers.
  const residentPayerColorMap = useMemo(() => {
    const map = {};
    for (const p of billingProfiles) {
      if (p.status !== "active" || !p.resident_id) continue;
      const alias = aliasMap[p.payer_alias_id];
      let bucket = null;
      if (isASC(alias)) bucket = "forest";
      else if (isILS(alias) || isKaiser(alias) || p.payer_type === "ILS" || p.payer_type === "Kaiser") bucket = "blue";
      if (!bucket) continue;
      if (!map[p.resident_id] || p.is_primary) map[p.resident_id] = bucket;
    }
    return map;
  }, [billingProfiles, aliasMap]);

  const onHoldResidentIds = useMemo(() => {
    return new Set(activeHoldEvents.map(h => h.resident_id));
  }, [activeHoldEvents]);

  const residentAlertsMap = useMemo(() => {
    const map = {};
    for (const a of allResidentAlerts) {
      if (!map[a.resident_id]) map[a.resident_id] = [];
      map[a.resident_id].push(a);
    }
    return map;
  }, [allResidentAlerts]);

  const residentHealthFlagsMap = useMemo(() => {
    const map = {};
    for (const f of allHealthFlags) {
      if (!map[f.resident_id]) map[f.resident_id] = [];
      map[f.resident_id].push(f.health_flag_name || "");
    }
    return map;
  }, [allHealthFlags]);

  const residentPayerLabelMap = useMemo(() => {
    const map = {};
    for (const p of billingProfiles) {
      if (p.status === "active" && p.resident_id) {
        // prefer primary, but take any active if no primary set yet
        if (!map[p.resident_id] || p.is_primary) {
          map[p.resident_id] = p.payer_name || p.payer_type || "";
        }
      }
    }
    return map;
  }, [billingProfiles]);

  // Resolve every bed to its facility along the room chain
  // (assignment -> bed -> room -> facility), built from the FULL bed/room sets.
  // Occupancy is derived from the assignment join itself, so restricting the
  // tracker to main facilities scopes WHICH homes are shown — it must not zero
  // out the assignment-based occupied count (the bug fixed here: intersecting
  // assignments with the pre-filtered `mainBeds` array returned 0 occupied).
  const facilityIdByBedId = useMemo(() => {
    const facilityByRoom = new Map(rooms.map(r => [r.id, r.facility_id]));
    const map = new Map();
    for (const b of beds) map.set(b.id, facilityByRoom.get(b.room_id));
    return map;
  }, [beds, rooms]);

  // Occupied = active assignments whose bed belongs to a MAIN facility.
  const occupiedBeds = useMemo(
    () => activeAssignments.filter(a => mainFacilityIds.has(facilityIdByBedId.get(a.bed_id))).length,
    [activeAssignments, facilityIdByBedId, mainFacilityIds],
  );
  const totalBeds    = mainBeds.length;
  // Grey "needs billing review" (src/lib/billingReview.js) for residents placed
  // in MAIN homes. Colour/label only: it never touches the counts above/below.
  const billingReviewMap = useMemo(() => {
    const placedIds = activeAssignments
      .filter(a => mainFacilityIds.has(facilityIdByBedId.get(a.bed_id)))
      .map(a => a.resident_id);
    return buildBillingReviewMap(placedIds, billingProfiles, aliasMap);
  }, [activeAssignments, facilityIdByBedId, mainFacilityIds, billingProfiles, aliasMap]);
  // The slate "Not in use" legend chip shows only when a bed has that status.
  const hasNotInUseBed = useMemo(() => mainBeds.some(isNotInUseBed), [mainBeds]);
  // Summary "Vacant" = bookable openings only (vacant bed + active room +
  // resident-type room_type). Excludes empty caregiver/office beds so the total
  // matches the per-facility breakdown, which uses the same predicate.
  const roomById     = useMemo(() => new Map(mainRooms.map(r => [r.id, r])), [mainRooms]);
  const vacantBeds   = useMemo(() => countBookableOpenings(mainBeds, roomById), [mainBeds, roomById]);
  const pct          = totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0;
  // "Tentative move-ins N": the Tentative cards on the board (rooms of main
  // homes, same scope as the numbers above). Separate from Occupied / Vacant.
  const tentative    = useMemo(() => countTentativeCards(holdIndex, mainRooms.map(r => r.id)), [holdIndex, mainRooms]);

  const roomsByFacility = useMemo(() => {
    const map = {};
    for (const f of mainFacilities) map[f.id] = [];
    for (const r of mainRooms) { if (map[r.facility_id]) map[r.facility_id].push(r); }
    return map;
  }, [mainFacilities, mainRooms]);

  // Sort facilities alphabetically by care home name (strip leading #N prefix)
  const sortedFacilities = useMemo(() => {
    const stripNum = (name) => name.replace(/^#\d+\s*/, "");
    return [...mainFacilities].sort((a, b) => stripNum(a.name).localeCompare(stripNum(b.name)));
  }, [mainFacilities]);

  // Filter state
  const [filterFacility, setFilterFacility] = useState(initialFilters.facility ?? "all");
  const [filterVacancy, setFilterVacancy]   = useState(initialFilters.vacancy ?? VACANCY_FILTER_ALL);
  const [filterTile, setFilterTile]         = useState(initialFilters.tile ?? null);
  const cardFilters = useMemo(() => ({ vacancy: filterVacancy, tile: filterTile }), [filterVacancy, filterTile]);

  // Each bed's colour key (same inputs as its BedCard) for the card filters.
  const statusByBedId = useMemo(() => buildBedStatusMap(mainBeds, activeAssignments, residentMap, {
    onHoldResidentIds, recuperativeResidentIds, residentPayerColorMap, billingReviewMap,
  }), [mainBeds, activeAssignments, residentMap, onHoldResidentIds, recuperativeResidentIds, residentPayerColorMap, billingReviewMap]);

  // Build per-facility vacancy map for filtering
  const facilityVacancyMap = useMemo(() => {
    const map = {};
    for (const f of mainFacilities) {
      const fRooms   = roomsByFacility[f.id] || [];
      const fRoomIds = new Set(fRooms.map(r => r.id));
      const fBeds    = mainBeds.filter(b => fRoomIds.has(b.room_id));
      // Occupied is assignment-driven (resolve assignment -> bed -> facility),
      // not an intersection with the facility's bed slice, so it stays correct.
      const fOccupied = activeAssignments.filter(a => facilityIdByBedId.get(a.bed_id) === f.id).length;
      // vacant = bookable openings only, so "Homes with Vacancies Only" hides
      // homes whose only empty beds are caregiver/office/inactive rooms.
      map[f.id] = { total: fBeds.length, occupied: fOccupied, vacant: countBookableOpenings(fBeds, roomById) };
    }
    return map;
  }, [mainFacilities, roomsByFacility, mainBeds, activeAssignments, facilityIdByBedId, roomById]);

  const filteredFacilities = useMemo(() => {
    return sortedFacilities.filter(f => {
      if (filterFacility !== "all" && f.id !== filterFacility) return false;
      if (filterVacancy === VACANCY_FILTER_HAS_VACANCY && (facilityVacancyMap[f.id]?.vacant || 0) === 0) return false;
      // Tile / Vacancies Only: a home shows only if at least one card matches.
      if (isCardFilterOn(cardFilters) && !facilityHasMatchingCard({
        rooms: roomsByFacility[f.id] || [], beds: mainBeds, statusByBedId, holdIndex,
      }, cardFilters)) return false;
      return true;
    });
  }, [sortedFacilities, filterFacility, filterVacancy, facilityVacancyMap, cardFilters, roomsByFacility, mainBeds, statusByBedId, holdIndex]);

  return (
    <div>
      <PageHeader
        title="Vacancy Tracker"
        description="Real-time bed availability across all facilities — derived from active assignments."
      />

      {/* System-wide summary */}
      <Card className="mb-6">
        <CardContent className="p-4">
          <div className="flex flex-wrap items-center gap-6 mb-3">
            <div className="text-center">
              <p className="text-2xl font-bold text-foreground">{mainFacilities.length}</p>
              <p className="text-xs text-muted-foreground">Facilities</p>
            </div>
            <div className="text-center">
              <p className="text-2xl font-bold text-foreground">{totalBeds}</p>
              <p className="text-xs text-muted-foreground">Total Beds</p>
            </div>
            <div className="text-center">
              <p className="text-2xl font-bold text-primary">{occupiedBeds}</p>
              <p className="text-xs text-muted-foreground">Occupied</p>
            </div>
            <div className="text-center">
              <p className="text-2xl font-bold text-emerald-600">{vacantBeds}</p>
              <p className="text-xs text-muted-foreground">Vacant</p>
            </div>
            <div className="text-center">
              <p className={`text-2xl font-bold ${pct >= 95 ? "text-red-600" : pct >= 80 ? "text-amber-600" : "text-emerald-600"}`}>{pct}%</p>
              <p className="text-xs text-muted-foreground">Occupancy</p>
            </div>
            <div className="text-center">
              <p className="text-2xl font-bold" style={{ color: TENTATIVE_STYLE.text }}>{tentative.total}</p>
              <p className="text-xs text-muted-foreground">Tentative move-ins</p>
              {tentative.total > 0 && (
                <p className="text-[10px] text-muted-foreground">{tentative.withDate} with a date</p>
              )}
            </div>
          </div>
          <OccupancyBar total={totalBeds} occupied={occupiedBeds} />
        </CardContent>
      </Card>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="flex items-center gap-1.5 text-sm text-muted-foreground font-medium">
          <Filter className="w-4 h-4" />
          Filter:
        </div>
        <Select value={filterFacility} onValueChange={setFilterFacility}>
          <SelectTrigger className="w-52">
            <SelectValue placeholder="All Facilities" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {sortedFacilities.map(f => (
              <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filterVacancy} onValueChange={setFilterVacancy}>
          <SelectTrigger className="w-52">
            <SelectValue placeholder="All Homes" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Homes</SelectItem>
            <SelectItem value={VACANCY_FILTER_HAS_VACANCY}>Homes with Vacancies Only</SelectItem>
            <SelectItem value={VACANCY_FILTER_VACANCIES_ONLY}>Vacancies Only</SelectItem>
          </SelectContent>
        </Select>
        {(filterFacility !== "all" || filterVacancy !== VACANCY_FILTER_ALL || filterTile) && (
          <button
            onClick={() => { setFilterFacility("all"); setFilterVacancy(VACANCY_FILTER_ALL); setFilterTile(null); }}
            className="text-xs text-muted-foreground hover:text-foreground underline"
          >
            Clear filters
          </button>
        )}
      </div>

      {/* Color Legend (each tile filters to its own colour; key = bed status) */}
      <LegendTiles
        selected={filterTile}
        onSelect={setFilterTile}
        items={[
          { label: "FILLED", key: "filled",                        color: "#00ff00", text: "#000" },
          { label: "VACANT", key: "vacant",                        color: "#ff0000", text: "#fff" },
          { label: "RESERVED", key: "reserved",                    color: "#00ffff", text: "#000" },
          { label: "ON HOLD", key: "on_hold",                      color: "#f97316", text: "#fff" },
          { label: "RECUPERATIVE", key: "recuperative",            color: "#ff00ff", text: "#000" },
          { label: "ILS / KAISER", key: "ils_kaiser",              color: "#3b82f6", text: "#fff" },
          { label: "ASC", key: "asc",                              color: "#228B22", text: "#fff" },
          { label: "NEEDS BILLING REVIEW", key: "billing_review",  color: BED_STATUS_META.billing_review.color, text: BED_STATUS_META.billing_review.fg },
          ...(hasNotInUseBed ? [{ label: "NOT IN USE", key: "not_available", color: BED_STATUS_META.not_available.color, text: BED_STATUS_META.not_available.fg }] : []),
          // Not a bed status: a lead's hold, drawn as its own dashed card.
          { label: "Tentative (not moved in, own card)", key: TENTATIVE_TILE, color: TENTATIVE_STYLE.background, text: TENTATIVE_STYLE.text, dashed: TENTATIVE_STYLE.border },
        ]}
      />

      {isLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : (
        <div className="space-y-4">
          {filteredFacilities.length === 0 && (
            <Card><CardContent className="py-10 text-center text-muted-foreground text-sm">No facilities match the current filters.</CardContent></Card>
          )}
          {filteredFacilities.map(facility => (
            <FacilityPanel
              key={facility.id}
              facility={facility}
              rooms={roomsByFacility[facility.id] || []}
              beds={mainBeds}
              activeAssignments={activeAssignments}
              facilityIdByBedId={facilityIdByBedId}
              residentMap={residentMap}
              recuperativeResidentIds={recuperativeResidentIds}
              onHoldResidentIds={onHoldResidentIds}
              residentPayerColorMap={residentPayerColorMap}
              residentPayerLabelMap={residentPayerLabelMap}
              residentAlertsMap={residentAlertsMap}
              residentHealthFlagsMap={residentHealthFlagsMap}
              canChangeType={canChangeType}
              holdIndex={holdIndex}
              billingReviewMap={billingReviewMap}
              statusByBedId={statusByBedId}
              cardFilters={cardFilters}
            />
          ))}
        </div>
      )}
    </div>
  );
}