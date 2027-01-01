import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useFacilityAccess } from "@/lib/facilityAccess";
import { canAccess } from "@/lib/permissions";
import { navHardGate } from "@/lib/navConfig";
import { listAll } from "@/lib/paginatedFetch";
import { STAGE_MAP } from "@/lib/assessmentPipeline";
import { residentFullName, residentNameCandidates } from "@/lib/residentName";
import { SEARCHABLE_PAGES, fuzzyScore, bestScore } from "@/lib/searchablePages";
import { isPhoneQuery, phoneMatches, lookupWanted, mergeById } from "@/lib/globalSearchLookup";
import {
  lookupInvoices,
  lookupPayments,
  lookupChecks,
  lookupResidentParties,
  lookupResidentContacts,
  lookupBillingContacts,
  lookupLeadContacts,
} from "@/lib/globalSearchLookupApi";

const MAX_PER_CATEGORY = 5;
const ENTITY_FETCH_LIMIT = 300;
const STALE_MS = 60 * 1000;

const DOCUMENTS_STORAGE_KEY = "saved_documents";

function loadLocalDocuments() {
  try {
    const raw = localStorage.getItem(DOCUMENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const LOOKUP_DEBOUNCE_MS = 250;

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function rankAndCap(items, query, getCandidates, getKey) {
  const seen = new Set();
  const scored = [];
  for (const item of items) {
    const candidates = getCandidates(item).filter(Boolean);
    const score = bestScore(query, candidates);
    if (score > 0) {
      const key = getKey ? getKey(item) : item.id;
      if (!seen.has(key)) {
        seen.add(key);
        scored.push({ item, score });
      }
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, MAX_PER_CATEGORY).map((s) => s.item);
}

/**
 * Main global-search hook.
 *
 * Returns:
 *   {
 *     isLoading: boolean,
 *     groups: [{ key, label, icon, results: [{ id, label, sublabel, path }] }]
 *   }
 *
 * RBAC:
 *   - Pages: filtered via canAccess() against current functional role.
 *   - Residents / Facilities / Rooms / Staff / BillingProfiles: filtered to the
 *     user's allowedFacilityIds when facility-scoped (caregiver, home_admin,
 *     home_director). Other roles see everything.
 *   - Entity-type visibility additionally gated by whether the user can reach
 *     the corresponding listing page (e.g. /billing-profiles for billing
 *     profiles), so a caregiver never sees billing data in search.
 *
 * Queries are only fired when `enabled` is true (typically when the search
 * panel is open) and reuse the same TanStack query keys as the underlying
 * pages, so navigating between the page and the search shares cache.
 */
export function useGlobalSearch(query, { enabled = false } = {}) {
  const { functionalRole, user: authUser, additionalRoles = [], tabAccess = [] } = useAuth();
  const { allowedFacilityIds, isReady } = useFacilityAccess();
  // Don't search until auth bootstrap finished — otherwise facility-scoped
  // filtering runs against allowedFacilityIds=null and either over-shares (a
  // caregiver briefly sees portfolio results) or, once scope resolves to [],
  // results blank in place.
  const searchEnabled = enabled && isReady;

  const platformRole = authUser?.role;

  const canSearchEntity = (path) => canAccess(functionalRole, platformRole, path, additionalRoles, tabAccess);

  const wantResidents = canSearchEntity("/residents");
  // Leads: anyone who can open the placement pipeline.
  const wantLeads = canSearchEntity("/pipeline");
  const wantFacilities = canSearchEntity("/facilities");
  const wantRooms = wantFacilities;
  const wantStaff = canSearchEntity("/staff");
  const wantBillingProfiles = canSearchEntity("/billing-profiles");
  // Invoices and payments piggy-back on billing-profiles access — same finance/accounting RBAC scope.
  const wantInvoices = wantBillingProfiles;
  const wantPayments = wantBillingProfiles;
  const wantIncidents = canSearchEntity("/daily-operations") || canSearchEntity("/");
  // Database lookups (older invoice numbers, check numbers, phone numbers, responsible parties). Each is asked for
  // only when the role can open the page that data lives on; row security still applies on top.
  const wantChecks = canSearchEntity("/check-register");
  const wantBillingContacts = canSearchEntity("/billing-contacts");

  const queryActive = Boolean(query && query.trim().length > 0);

  const residentsQ = useQuery({
    queryKey: ["residents"],
    queryFn: () => listAll("Resident", "-created_date"),
    // Also fire when invoice/payment search is enabled — those groups need the
    // resident-resolution map to filter out orphans (records whose resident_id
    // doesn't resolve to any loaded Resident), otherwise a billing-access-but-
    // no-resident-access role would get empty invoice/payment results.
    enabled: searchEnabled && (wantResidents || wantInvoices || wantPayments),
    staleTime: STALE_MS,
  });

  const leadsQ = useQuery({
    // Nested under the pipeline's ["leads"] key so any lead save refreshes it.
    queryKey: ["leads", "global-search"],
    queryFn: () => listAll("Lead", "-created_date"),
    enabled: searchEnabled && wantLeads,
    // Read fresh every time the search opens (the lead list is small). With the shared 60-second cache, a lead another
    // agent had just added did not show for an agent who had searched a minute earlier (Dec 28 training).
    staleTime: 0,
  });

  const facilitiesQ = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: searchEnabled && (wantFacilities || wantResidents || wantRooms || wantStaff),
    staleTime: STALE_MS,
  });

  const roomsQ = useQuery({
    queryKey: ["all-rooms"],
    queryFn: () => base44.entities.Room.list(),
    enabled: searchEnabled && wantRooms,
    staleTime: STALE_MS,
  });

  const bedsQ = useQuery({
    queryKey: ["all-beds"],
    queryFn: () => base44.entities.Bed.list(),
    enabled: searchEnabled && wantResidents,
    staleTime: STALE_MS,
  });

  const assignmentsQ = useQuery({
    queryKey: ["all-assignments"],
    queryFn: () => base44.entities.Assignment.list(""),
    enabled: searchEnabled && wantResidents,
    staleTime: STALE_MS,
  });

  const staffQ = useQuery({
    queryKey: ["staff"],
    queryFn: () => base44.entities.Staff.list(),
    enabled: searchEnabled && wantStaff,
    staleTime: STALE_MS,
  });

  const billingProfilesQ = useQuery({
    queryKey: ["billing-profiles"],
    queryFn: () => base44.entities.BillingProfile.list("-created_date"),
    enabled: searchEnabled && wantBillingProfiles,
    staleTime: STALE_MS,
  });

  const invoicesQ = useQuery({
    queryKey: ["global-search", "accounting-invoices"],
    queryFn: () => base44.entities.AccountingInvoice.list("-date", ENTITY_FETCH_LIMIT),
    enabled: searchEnabled && wantInvoices,
    staleTime: STALE_MS,
  });

  const paymentsQ = useQuery({
    queryKey: ["global-search", "accounting-payments"],
    queryFn: () => base44.entities.AccountingPayment.list("-payment_date", ENTITY_FETCH_LIMIT),
    enabled: searchEnabled && wantPayments,
    staleTime: STALE_MS,
  });

  const incidentsQ = useQuery({
    queryKey: ["global-search", "incident-reports"],
    queryFn: async () => {
      try {
        return await base44.entities.IncidentReport.list("-reported_at", ENTITY_FETCH_LIMIT);
      } catch {
        return [];
      }
    },
    enabled: searchEnabled && wantIncidents,
    staleTime: STALE_MS,
  });

  // ── Database lookups, debounced ────────────────────────────────────────────
  const lookupText = useDebounced(query ? query.trim() : "", LOOKUP_DEBOUNCE_MS);
  const lookupOn = searchEnabled && lookupWanted(lookupText);
  const lookupOpts = (key, fn, want) => ({
    queryKey: ["global-search", "lookup", key, lookupText],
    queryFn: () => fn(lookupText).catch(() => []),
    enabled: lookupOn && want,
    staleTime: STALE_MS,
  });
  const invoiceLookupQ = useQuery(lookupOpts("invoices", lookupInvoices, wantInvoices));
  const paymentLookupQ = useQuery(lookupOpts("payments", lookupPayments, wantPayments));
  const checkLookupQ = useQuery(lookupOpts("checks", lookupChecks, wantChecks));
  const partyLookupQ = useQuery(lookupOpts("parties", lookupResidentParties, wantResidents));
  const contactLookupQ = useQuery(lookupOpts("contacts", lookupResidentContacts, wantResidents));
  const leadContactLookupQ = useQuery(lookupOpts("lead-contacts", lookupLeadContacts, wantLeads));
  const billingContactLookupQ = useQuery(lookupOpts("billing-contacts", lookupBillingContacts, wantBillingContacts));

  const isLoading =
    (leadsQ.isLoading && wantLeads) ||
    (residentsQ.isLoading && wantResidents) ||
    (facilitiesQ.isLoading && wantFacilities) ||
    (roomsQ.isLoading && wantRooms) ||
    (staffQ.isLoading && wantStaff) ||
    (billingProfilesQ.isLoading && wantBillingProfiles) ||
    (invoicesQ.isLoading && wantInvoices) ||
    (paymentsQ.isLoading && wantPayments) ||
    (incidentsQ.isLoading && wantIncidents) ||
    (lookupOn &&
      (invoiceLookupQ.isLoading ||
        paymentLookupQ.isLoading ||
        checkLookupQ.isLoading ||
        partyLookupQ.isLoading ||
        contactLookupQ.isLoading ||
        leadContactLookupQ.isLoading ||
        billingContactLookupQ.isLoading));

  const facilityMap = useMemo(() => {
    const map = {};
    for (const f of facilitiesQ.data || []) map[f.id] = f;
    return map;
  }, [facilitiesQ.data]);

  const roomMap = useMemo(() => {
    const map = {};
    for (const r of roomsQ.data || []) map[r.id] = r;
    return map;
  }, [roomsQ.data]);

  const bedMap = useMemo(() => {
    const map = {};
    for (const b of bedsQ.data || []) map[b.id] = b;
    return map;
  }, [bedsQ.data]);

  const activeAssignmentByResident = useMemo(() => {
    const map = {};
    for (const a of assignmentsQ.data || []) {
      if (a.status === "active" && a.resident_id && !map[a.resident_id]) {
        map[a.resident_id] = a;
      }
    }
    return map;
  }, [assignmentsQ.data]);

  // Strip the "#23" prefix used in UI labels — per CLAUDE.md it's UI-only.
  const cleanFacilityName = (f) => (f?.name ? f.name.replace(/^#\d+\s*/, "").trim() : "");

  const facilityNameWithPrefix = (f) => {
    if (!f) return "";
    if (f.home_number != null) return `#${f.home_number} ${cleanFacilityName(f)}`;
    return cleanFacilityName(f);
  };

  // Map a resident → { facility, room } using Assignment → Bed → Room → Facility,
  // falling back to the denormalized assigned_facility_id only when no active
  // assignment exists. The architecture rule is that placement is derived from
  // Assignment; the fallback is for display only when a resident has no current
  // assignment row (e.g. just created).
  const getResidentPlacement = (resident) => {
    const a = activeAssignmentByResident[resident.id];
    if (a) {
      const bed = bedMap[a.bed_id];
      const room = bed ? roomMap[bed.room_id] : null;
      const facility = room ? facilityMap[room.facility_id] : null;
      return { facility, room };
    }
    const facility = resident.assigned_facility_id ? facilityMap[resident.assigned_facility_id] : null;
    return { facility, room: null };
  };

  // Returns the facility_id that scopes this resident, derived first from the
  // active assignment (canonical), then from the denormalized field.
  const getResidentFacilityId = (resident) => {
    const placement = getResidentPlacement(resident);
    return placement.facility?.id || resident.assigned_facility_id || null;
  };

  const groups = useMemo(() => {
    if (!queryActive) return [];
    const q = query.trim();
    const allowedSet = allowedFacilityIds ? new Set(allowedFacilityIds) : null;
    const facilityAllowed = (id) => !allowedSet || (id && allowedSet.has(id));

    const out = [];

    // ── Residents ────────────────────────────────────────────────────────────
    if (wantResidents) {
      const visible = (residentsQ.data || []).filter((r) => facilityAllowed(getResidentFacilityId(r)));
      const matched = rankAndCap(
        visible,
        q,
        residentNameCandidates,
        (r) => r.id,
      );
      if (matched.length) {
        out.push({
          key: "residents",
          label: "Residents",
          results: matched.map((r) => {
            const { facility, room } = getResidentPlacement(r);
            const parts = [cleanFacilityName(facility), room?.room_number || room?.name].filter(Boolean);
            return {
              id: `resident-${r.id}`,
              label: residentFullName(r) || "(unnamed resident)",
              sublabel: parts.length ? parts.join(" · ") : "No active placement",
              path: `/residents/${r.id}`,
            };
          }),
        });
      }
    }

    // ── Leads (placement side; not facility-scoped, a lead has no home yet) ──
    if (wantLeads) {
      const openLeads = (leadsQ.data || []).filter((l) => !l.converted_resident_id && !l.is_deleted);
      const matched = rankAndCap(
        openLeads,
        q,
        (l) => [`${l.first_name || ""} ${l.last_name || ""}`.trim(), l.first_name, l.last_name, l.preferred_name],
        (l) => l.id,
      );
      if (matched.length) {
        out.push({
          key: "leads",
          label: "Leads",
          results: matched.map((l) => ({
            id: `lead-${l.id}`,
            label: `${l.first_name || ""} ${l.last_name || ""}`.trim() || "(unnamed lead)",
            sublabel: STAGE_MAP[l.status]?.label || "Lead",
            path: `/leads/${l.id}`,
          })),
        });
      }
    }

    // ── Pages ────────────────────────────────────────────────────────────────
    const pageMatches = [];
    for (const p of SEARCHABLE_PAGES) {
      const basePath = p.path.split("?")[0];
      if (!canAccess(functionalRole, platformRole, basePath, additionalRoles, tabAccess)) continue;
      // Same per-page rules as the sidebar (Check Deposits, Lawsuits, Licensing, ...): a refusal there is a refusal here.
      if (navHardGate(basePath, functionalRole, platformRole, additionalRoles) === false) continue;
      const candidates = [p.label, p.section, ...(p.keywords || [])];
      const score = bestScore(q, candidates);
      if (score > 0) pageMatches.push({ page: p, score });
    }
    pageMatches.sort((a, b) => b.score - a.score);
    if (pageMatches.length) {
      out.push({
        key: "pages",
        label: "Pages",
        results: pageMatches.slice(0, MAX_PER_CATEGORY).map((m) => ({
          id: `page-${m.page.path}`,
          label: m.page.label,
          sublabel: m.page.section,
          path: m.page.path,
        })),
      });
    }

    // ── Facilities ───────────────────────────────────────────────────────────
    if (wantFacilities) {
      const visible = (facilitiesQ.data || []).filter((f) => facilityAllowed(f.id));
      const matched = rankAndCap(
        visible,
        q,
        (f) => [f.name, cleanFacilityName(f), facilityNameWithPrefix(f), f.address, f.city],
        (f) => f.id,
      );
      if (matched.length) {
        out.push({
          key: "facilities",
          label: "Facilities",
          results: matched.map((f) => ({
            id: `facility-${f.id}`,
            label: facilityNameWithPrefix(f),
            sublabel: [f.city, f.state].filter(Boolean).join(", ") || "Care home",
            path: `/facilities/${f.id}`,
          })),
        });
      }
    }

    // ── Rooms ────────────────────────────────────────────────────────────────
    if (wantRooms) {
      const visible = (roomsQ.data || []).filter((r) => facilityAllowed(r.facility_id));
      const matched = rankAndCap(
        visible,
        q,
        (r) => [r.name, r.room_number, `Room ${r.room_number || ""}`],
        (r) => r.id,
      );
      if (matched.length) {
        out.push({
          key: "rooms",
          label: "Rooms",
          results: matched.map((r) => {
            const f = facilityMap[r.facility_id];
            return {
              id: `room-${r.id}`,
              label: r.name || (r.room_number ? `Room ${r.room_number}` : "Room"),
              sublabel: f ? cleanFacilityName(f) : "Room",
              path: `/rooms/${r.id}`,
            };
          }),
        });
      }
    }

    // ── Staff ────────────────────────────────────────────────────────────────
    if (wantStaff) {
      const visible = (staffQ.data || []).filter((s) => {
        if (!allowedSet) return true;
        const ids = s.assigned_facility_ids || (s.assigned_facility_id ? [s.assigned_facility_id] : []);
        if (!ids.length) return false;
        return ids.some((id) => allowedSet.has(id));
      });
      const staffPhoneQuery = isPhoneQuery(q);
      const matched = rankAndCap(
        visible,
        q,
        (s) => [
          `${s.first_name || ""} ${s.last_name || ""}`.trim(),
          s.first_name,
          s.last_name,
          s.email,
          s.contact_email,
          s.role,
          s.title,
          // a phone typed in any format finds the stored number
          staffPhoneQuery && (phoneMatches(s.contact_phone, q) || phoneMatches(s.phone, q)) ? q : null,
        ],
        (s) => s.id,
      );
      if (matched.length) {
        out.push({
          key: "staff",
          label: "Staff / Contractors",
          results: matched.map((s) => {
            const ids = s.assigned_facility_ids || (s.assigned_facility_id ? [s.assigned_facility_id] : []);
            const homeNames = ids.map((id) => cleanFacilityName(facilityMap[id])).filter(Boolean);
            return {
              id: `staff-${s.id}`,
              label: `${s.first_name || ""} ${s.last_name || ""}`.trim() || s.email || "(unnamed staff)",
              sublabel: [s.role || s.title, homeNames[0]].filter(Boolean).join(" · ") || "Staff",
              path: `/staff/${s.id}`,
            };
          }),
        });
      }
    }

    // ── Incident Reports ────────────────────────────────────────────────────
    if (wantIncidents) {
      const visible = (incidentsQ.data || []).filter((i) => {
        const fid = i.facility_id || i.care_home_id;
        return facilityAllowed(fid);
      });
      const matched = rankAndCap(
        visible,
        q,
        (i) => [i.incident_type, i.description, i.summary, i.title],
        (i) => i.id,
      );
      if (matched.length) {
        out.push({
          key: "incidents",
          label: "Incident Reports",
          results: matched.map((i) => {
            const fid = i.facility_id || i.care_home_id;
            const f = fid ? facilityMap[fid] : null;
            const dateStr = i.reported_at || i.incident_date || i.created_date;
            const date = dateStr ? new Date(dateStr).toLocaleDateString() : null;
            const sub = [cleanFacilityName(f), date].filter(Boolean).join(" · ") || (i.incident_type || "Incident");
            return {
              id: `incident-${i.id}`,
              label: i.incident_type || i.title || "Incident",
              sublabel: sub,
              path: i.care_home_id ? `/facilities/${i.care_home_id}` : "/daily-operations",
            };
          }),
        });
      }
    }

    // ── Billing Profiles ─────────────────────────────────────────────────────
    if (wantBillingProfiles) {
      const residentNameById = {};
      for (const r of residentsQ.data || []) {
        residentNameById[r.id] = residentFullName(r);
      }
      const visible = (billingProfilesQ.data || []).filter((p) => {
        if (!allowedSet) return true;
        const fid = p.facility_id || (p.resident_id ? getResidentFacilityId({ id: p.resident_id, assigned_facility_id: null }) : null);
        return facilityAllowed(fid);
      });
      const matched = rankAndCap(
        visible,
        q,
        (p) => [p.payer_name, p.profile_name, p.alias, residentNameById[p.resident_id]],
        (p) => p.id,
      );
      if (matched.length) {
        out.push({
          key: "billing_profiles",
          label: "Billing Profiles",
          results: matched.map((p) => {
            const resName = residentNameById[p.resident_id] || "Unknown resident";
            const payer = p.payer_name || p.alias || "Payer";
            return {
              id: `billing-${p.id}`,
              label: `${resName} — ${payer}`,
              sublabel: p.profile_name || "Billing profile",
              path: p.resident_id ? `/residents/${p.resident_id}` : "/billing-profiles",
            };
          }),
        });
      }
    }

    // ── Invoices ─────────────────────────────────────────────────────────────
    // Match incrementally on invoice.number (raw query) and on invoice.total /
    // invoice.balance (normalized query — leading "$" and commas stripped, same
    // normalization the Payments group uses). Best of the two scores wins per
    // row so number search and dollar-amount search both surface invoices.
    if (wantInvoices) {
      const residentNameById = {};
      for (const r of residentsQ.data || []) {
        residentNameById[r.id] = residentFullName(r);
      }
      const amountQuery = q.replace(/^\$/, "").replace(/,/g, "");
      // Defensive filter: skip soft-deleted invoices and any whose resident_id
      // doesn't resolve to a loaded Resident (orphan from a hard-deleted test
      // resident). Prevents "Unknown resident" dead-end search results.
      const visible = (invoicesQ.data || []).filter((inv) => {
        if (inv.is_soft_deleted) return false;
        if (!facilityAllowed(inv.facility_id)) return false;
        if (!inv.resident_id) return false;
        if (!(inv.resident_id in residentNameById)) return false;
        return true;
      });
      // Older invoices than the 300 loaded above: found by number in the database.
      const loadedIds = new Set(visible.map((i) => i.id));
      const fromLookup = (invoiceLookupQ.data || []).filter(
        (inv) => !loadedIds.has(inv.id) && !inv.is_soft_deleted && facilityAllowed(inv.facility_id),
      );
      const scored = [];
      const seen = new Set();
      for (const inv of [...visible, ...fromLookup]) {
        const textCandidates = [inv.number, inv.legacy_qb_invoice_number].filter(Boolean);
        const amountCandidates = [];
        if (inv.total != null) amountCandidates.push(String(inv.total), Number(inv.total).toFixed(2));
        if (inv.balance != null) amountCandidates.push(String(inv.balance), Number(inv.balance).toFixed(2));
        const textScore = bestScore(q, textCandidates);
        const amountScore = bestScore(amountQuery, amountCandidates);
        const score = Math.max(textScore, amountScore);
        if (score > 0 && !seen.has(inv.id)) {
          seen.add(inv.id);
          scored.push({ item: inv, score });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      const matched = scored.slice(0, MAX_PER_CATEGORY).map((s) => s.item);
      if (matched.length) {
        out.push({
          key: "invoices",
          label: "Invoices",
          results: matched.map((inv) => {
            const resName = inv.resident_id ? (residentNameById[inv.resident_id] || "Unknown resident") : "—";
            const totalStr = `$${(inv.total || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
            return {
              id: `invoice-${inv.id}`,
              label: `Invoice ${inv.number || "Draft"}`,
              sublabel: `${resName} · ${totalStr}`,
              path: inv.resident_id ? `/residents/${inv.resident_id}?tab=billing` : "/finance-reports",
            };
          }),
        });
      }
    }

    // ── Payments ─────────────────────────────────────────────────────────────
    // Match incrementally on reference_number, transaction_id, and amount.
    // Strip a leading "$" and any commas from the query before scoring against
    // amount candidates so "$1,243.54", "1243.54", and "1243" all match.
    if (wantPayments) {
      const residentNameById = {};
      for (const r of residentsQ.data || []) {
        residentNameById[r.id] = residentFullName(r);
      }
      const amountQuery = q.replace(/^\$/, "").replace(/,/g, "");
      // Defensive filter: skip soft-deleted payments and any whose resident_id
      // doesn't resolve to a loaded Resident (orphan from a hard-deleted test
      // resident). Prevents "Unknown resident" dead-end search results.
      const visibleLoaded = (paymentsQ.data || []).filter((p) => {
        if (p.is_soft_deleted) return false;
        if (!facilityAllowed(p.facility_id)) return false;
        if (!p.resident_id) return false;
        if (!(p.resident_id in residentNameById)) return false;
        return true;
      });
      // Older payments than the 300 loaded above: found by check / reference number in the database.
      const visible = mergeById(
        visibleLoaded,
        (paymentLookupQ.data || []).filter((p) => !p.is_soft_deleted && facilityAllowed(p.facility_id)),
      );
      // Hybrid scoring: try normal fuzzy match on textual fields with the raw
      // query; separately try the normalized amount-query against the amount
      // candidates. Take the better of the two scores per row.
      const scored = [];
      const seen = new Set();
      for (const p of visible) {
        const textCandidates = [p.reference_number, p.transaction_id].filter(Boolean);
        const amountCandidates = p.amount != null
          ? [String(p.amount), Number(p.amount).toFixed(2)]
          : [];
        const textScore = bestScore(q, textCandidates);
        const amountScore = bestScore(amountQuery, amountCandidates);
        const score = Math.max(textScore, amountScore);
        if (score > 0 && !seen.has(p.id)) {
          seen.add(p.id);
          scored.push({ item: p, score });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      const matched = scored.slice(0, MAX_PER_CATEGORY).map((s) => s.item);
      if (matched.length) {
        out.push({
          key: "payments",
          label: "Payments",
          results: matched.map((p) => {
            const resName = p.resident_id ? (residentNameById[p.resident_id] || "Unknown resident") : "—";
            const amountStr = `$${(p.amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
            const refPart = p.reference_number
              ? `${p.method || "payment"} Ref ${p.reference_number}`
              : (p.method || "payment");
            return {
              id: `payment-${p.id}`,
              label: `Payment ${amountStr}`,
              sublabel: `${refPart} · ${resName}`,
              path: p.resident_id ? `/residents/${p.resident_id}?tab=billing` : "/finance-reports",
            };
          }),
        });
      }
    }

    // ── Checks written (Check Register) ─────────────────────────────────────
    if (wantChecks) {
      const hits = (checkLookupQ.data || []).slice(0, MAX_PER_CATEGORY);
      if (hits.length) {
        out.push({
          key: "checks",
          label: "Checks",
          results: hits.map((c) => ({
            id: `check-${c.id}`,
            label: `Check #${c.check_number}`,
            sublabel: [
              c.amount != null ? `$${Number(c.amount).toLocaleString("en-US", { minimumFractionDigits: 2 })}` : null,
              c.check_date,
              c.status,
              c.memo,
            ].filter(Boolean).join(" · "),
            path: "/check-register",
          })),
        });
      }
    }

    // ── Responsible parties and other contacts (names, phones, emails) ─────
    if (wantResidents) {
      const phoneQ = isPhoneQuery(q);
      const parties = [];
      const seenParty = new Set();
      const push = (key, row) => {
        if (seenParty.has(key)) return;
        seenParty.add(key);
        parties.push(row);
      };
      for (const r of partyLookupQ.data || []) {
        if (!facilityAllowed(getResidentFacilityId(r))) continue;
        const resName = `${r.first_name || ""} ${r.last_name || ""}`.trim() || "resident";
        const viaSms = phoneQ && phoneMatches(r.sms_phone, q) && !phoneMatches(r.responsible_party_phone, q);
        push(`rp-${r.id}`, {
          id: `party-${r.id}`,
          label: viaSms ? `${resName} · text phone` : r.responsible_party_name || resName,
          sublabel: viaSms
            ? r.sms_phone
            : `Responsible party of ${resName}${r.responsible_party_phone ? ` · ${r.responsible_party_phone}` : ""}`,
          path: `/residents/${r.id}`,
        });
      }
      for (const c of contactLookupQ.data || []) {
        const r = c.resident;
        if (!r || !facilityAllowed(getResidentFacilityId(r))) continue;
        const resName = `${r.first_name || ""} ${r.last_name || ""}`.trim() || "resident";
        push(`rc-${c.id}`, {
          id: `contact-${c.id}`,
          label: c.name || "(unnamed contact)",
          sublabel: `${c.relationship || "Contact"} of ${resName}${c.phone ? ` · ${c.phone}` : ""}`,
          path: `/residents/${r.id}`,
        });
      }
      if (parties.length) {
        out.push({ key: "responsible_parties", label: "Responsible Parties & Contacts", results: parties.slice(0, MAX_PER_CATEGORY + 3) });
      }
    }
    if (wantLeads) {
      const leadHits = [];
      for (const a of leadContactLookupQ.data || []) {
        const leadName = `${a.lead.first_name || ""} ${a.lead.last_name || ""}`.trim() || "lead";
        const who = [a.rp_name, a.referral_contact_name].filter(Boolean);
        const phones = [a.rp_phone_primary, a.rp_phone_secondary, a.referral_contact_phone].filter(Boolean);
        leadHits.push({
          id: `lead-contact-${a.id}`,
          label: who[0] || phones[0] || "(contact)",
          sublabel: `Contact for lead ${leadName}${phones[0] ? ` · ${phones[0]}` : ""}`,
          path: `/leads/${a.lead.id}`,
        });
      }
      if (leadHits.length) {
        out.push({ key: "lead_contacts", label: "Lead Contacts", results: leadHits.slice(0, MAX_PER_CATEGORY) });
      }
    }
    if (wantBillingContacts) {
      const hits = (billingContactLookupQ.data || []).slice(0, MAX_PER_CATEGORY);
      if (hits.length) {
        out.push({
          key: "billing_contacts",
          label: "Billing Contacts",
          results: hits.map((c) => ({
            id: `billing-contact-${c.id}`,
            label: c.name || "(unnamed contact)",
            sublabel: [c.type, c.phone, c.email].filter(Boolean).join(" · "),
            path: "/billing-contacts",
          })),
        });
      }
    }

    // ── Documents (localStorage-backed on this app) ─────────────────────────
    // The Documents page stores generated/uploaded documents in localStorage
    // under "saved_documents". Read-only for search.
    const localDocs = loadLocalDocuments();
    if (localDocs.length) {
      const matched = rankAndCap(
        localDocs,
        q,
        (d) => [d.name, d.type, ...(Array.isArray(d.tags) ? d.tags : [])],
        (d) => d.id,
      );
      if (matched.length) {
        out.push({
          key: "documents",
          label: "Documents",
          results: matched.map((d) => ({
            id: `doc-${d.id}`,
            label: d.name || "Untitled document",
            sublabel: (d.type || "document").replace(/_/g, " "),
            path: `/documents${d.type ? `?category=${encodeURIComponent(d.type)}` : ""}`,
          })),
        });
      }
    }

    return out;
  }, [
    queryActive,
    query,
    allowedFacilityIds,
    wantResidents,
    wantLeads,
    leadsQ.data,
    wantFacilities,
    wantRooms,
    wantStaff,
    wantIncidents,
    wantBillingProfiles,
    wantInvoices,
    wantPayments,
    wantChecks,
    wantBillingContacts,
    invoiceLookupQ.data,
    paymentLookupQ.data,
    checkLookupQ.data,
    partyLookupQ.data,
    contactLookupQ.data,
    billingContactLookupQ.data,
    leadContactLookupQ.data,
    residentsQ.data,
    facilitiesQ.data,
    roomsQ.data,
    staffQ.data,
    incidentsQ.data,
    billingProfilesQ.data,
    invoicesQ.data,
    paymentsQ.data,
    facilityMap,
    roomMap,
    activeAssignmentByResident,
    functionalRole,
    platformRole,
    additionalRoles,
    tabAccess,
  ]);

  return { isLoading, groups, queryActive };
}

/**
 * Quick-links shown in the empty state. Filtered by what the user can access.
 */
export function useQuickLinks() {
  const { functionalRole, user: authUser, additionalRoles = [], tabAccess = [] } = useAuth();
  const platformRole = authUser?.role;

  const candidates = [
    { label: "Billing Queue", path: "/intake-queue/billing", section: "Billing" },
    { label: "Resident Directory", path: "/residents", section: "Residents" },
    { label: "Occupancy", path: "/occupancy", section: "Placement" },
    { label: "Backfill Planning", path: "/backfill", section: "Placement" },
    { label: "Pipeline", path: "/pipeline", section: "Placement" },
    { label: "Budget & Spending", path: "/finance-dashboard", section: "Reports" },
    { label: "Communications", path: "/communications", section: "Communications" },
  ];

  return candidates
    .filter((c) => canAccess(functionalRole, platformRole, c.path, additionalRoles, tabAccess))
    .slice(0, 4);
}
