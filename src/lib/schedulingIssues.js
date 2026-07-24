// ============================================================================
// Scheduling issue detection (pure, no I/O, no React).
//
// The rebuilt Scheduling board lost the issue-detection tooling the old
// scheduler (schedulerV7*) carried — the summary tiles, the "Issues only"
// filter and the "Needs attention" panel. This module restores the DETECTION
// half: given the assignments + directory shapes already loaded for the visible
// date range, it returns every problem, indexed for the grid, the tiles and the
// panel. Rendering lives in the Scheduling page + components; this file is the
// single, unit-tested source of truth for WHAT counts as a problem.
//
// Every rule below is scoped to the VISIBLE date range (the `days` passed in) so
// the counts always describe exactly what is on screen. Rules and their live
// counts (verified against the production data for 7/11–8/7 on 2026-07-23):
//
//   DOUBLE-BOOKED (5)      same staff_id at 2+ distinct facilities on one
//                          service_date — every involved cell is flagged.
//   INACTIVE SCHEDULED (4) staff.status <> 'active' but still assigned (per cell).
//   NO PAY RATE (6)        staff has no pay_rate anywhere (staff or
//                          staff_role_assignment) — they would be paid $0.
//   NO EMAIL (20)          staff.contact_email is null/empty — no timesheet link.
//   UNCOVERED SHIFT        active 'main' facility with no assignment on a day.
//   LONG STRETCH (19)      14+ consecutive scheduled days without a day off.
//
// Pay-rate discipline (CLAUDE.md / task constraint): this module NEVER receives
// or emits a pay amount. NO PAY RATE is detected from a Set of staff ids that
// merely HAVE a rate on file (see getStaffWithPayRate in schedulingData.js) —
// the amount never leaves the database. Messages say a rate is MISSING, never
// what it is.
// ============================================================================

// Severity tiers, most→least urgent. `rank` sorts the Needs-attention panel and
// picks the winning colour when a cell carries more than one problem.
export const SEVERITY = {
  blocking: { rank: 0, key: 'blocking', label: 'Blocking', tone: 'red' },
  payroll: { rank: 1, key: 'payroll', label: 'Payroll', tone: 'amber' },
  coverage: { rank: 2, key: 'coverage', label: 'Coverage', tone: 'blue' },
  advisory: { rank: 3, key: 'advisory', label: 'Advisory', tone: 'slate' },
  // Informational, NOT a problem. A split shift is normal operations (a caregiver
  // covers two homes in one day); it is surfaced so the board reads it as
  // intentional — never as an error. Ranked last so a real issue on the same cell
  // always wins the severity dot. Tone is purple (BUILD 3 — the sole tile colour).
  info: { rank: 4, key: 'info', label: 'Info', tone: 'purple' },
};

// One entry per issue type: its severity, a short label and the grouping order
// used by the Needs-attention panel.
export const ISSUE_TYPES = {
  double_booked: { type: 'double_booked', severity: 'blocking', label: 'Double-booked', order: 0 },
  inactive_scheduled: { type: 'inactive_scheduled', severity: 'blocking', label: 'Inactive staff scheduled', order: 1 },
  no_pay_rate: { type: 'no_pay_rate', severity: 'payroll', label: 'No pay rate', order: 2 },
  no_email: { type: 'no_email', severity: 'payroll', label: 'No email', order: 3 },
  uncovered: { type: 'uncovered', severity: 'coverage', label: 'Uncovered shift', order: 4 },
  long_stretch: { type: 'long_stretch', severity: 'advisory', label: 'Long stretch', order: 5 },
  // Intentional split day (BUILD 2). Same person, two homes, one date, explicitly
  // marked as a split — it does NOT count as a double-booking and carries its own
  // purple badge so the board shows it is deliberate.
  split_shift: { type: 'split_shift', severity: 'info', label: 'Split shift', order: 6 },
};

// A tooltip/explanation string per issue type (BUILD 6). Shown on hover so the
// board explains what a flag means without the scheduler guessing.
export const ISSUE_EXPLAIN = {
  double_booked: 'Same caregiver scheduled at two different homes on the same day, not marked as a split.',
  inactive_scheduled: 'A caregiver whose directory record is inactive is still on the schedule.',
  no_pay_rate: 'No pay rate on file for this caregiver — they would be paid nothing.',
  no_email: 'No email on file — this caregiver can’t be sent a timesheet link.',
  uncovered: 'A care home has no caregiver scheduled on this day.',
  long_stretch: 'Scheduled 14 or more days in a row without a day off.',
  split_shift: 'Intentional split day — the caregiver starts at their pay home, then covers a second home. Paid one daily rate by the home where their day started.',
};

export const cellKey = (facilityId, serviceDate) => `${facilityId}|${serviceDate}`;

// Whole-day gap between two YYYY-MM-DD strings (UTC arithmetic → DST-safe).
function dayGap(aISO, bISO) {
  const [ay, am, ad] = aISO.split('-').map(Number);
  const [by, bm, bd] = bISO.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

// "Jul 14" — a compact, timezone-agnostic label for a service_date. Parsing the
// parts (not `new Date(iso)`) avoids any UTC/Pacific midnight shift.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(iso) {
  if (!iso) return '';
  const [, m, d] = iso.split('-').map(Number);
  return `${MONTHS[(m - 1) % 12]} ${d}`;
}

const uniq = (arr) => Array.from(new Set(arr));
const hasEmail = (staff) => !!(staff && staff.email && String(staff.email).trim());
const isInactive = (staff) => !!(staff && staff.status && staff.status !== 'active');

/**
 * Detect every scheduling problem in the visible range.
 *
 * @param {object}   p
 * @param {Array}    p.assignments      schedule_assignment rows for the range.
 * @param {object}   p.staffById        id → { name, status, email, ... }.
 * @param {object}   p.facById          id → { name, home_number, ... } (display).
 * @param {Array}    p.homes            active 'main' homes (grid rows).
 * @param {Array}    p.days             [{ iso }] ordered visible days.
 * @param {Set|null} p.staffWithPayRate ids that HAVE a rate on file, or null to
 *                                      skip NO-PAY-RATE detection (never carries
 *                                      an amount).
 * @param {Array}    p.activeStaff      active directory staff (for Available tile).
 * @returns {{
 *   issues: Array, cellIssues: Map, summary: object,
 *   staffIssueTypes: object, availableStaffIds: Array
 * }}
 */
export function detectIssues({
  assignments = [],
  staffById = {},
  facById = {},
  homes = [],
  days = [],
  staffWithPayRate = null,
  activeStaff = [],
} = {}) {
  const dayISOs = days.map((d) => d.iso);
  const inRange = new Set(dayISOs);

  const cellIssues = new Map(); // cellKey → [{ type, severity, message }]
  const issues = [];
  const staffIssueTypes = {}; // staffId → Set(type)

  const addCell = (ck, entry) => {
    const arr = cellIssues.get(ck);
    if (arr) arr.push(entry);
    else cellIssues.set(ck, [entry]);
  };
  const markStaff = (staffId, type) => {
    if (!staffId) return;
    (staffIssueTypes[staffId] || (staffIssueTypes[staffId] = new Set())).add(type);
  };
  const facName = (id) => facById[id]?.name || 'another home';
  const staffName = (id) => staffById[id]?.name || 'Staff';

  // All assignments that fall on a visible day.
  const inRangeRows = assignments.filter((a) => inRange.has(a.service_date));
  // Linked rows only (issue rules that key off a staff record).
  const staffed = inRangeRows.filter((a) => a.staff_id);

  // Which (facility|day) cells hold at least one assignment (linked OR unlinked)
  // — a cell with an off-directory spreadsheet name is still "covered".
  const coveredCells = new Set(inRangeRows.map((a) => cellKey(a.facility_id, a.service_date)));

  // Every visible cell each staff member occupies (for the whole-person rules:
  // no pay rate, no email, long stretch all flag ALL of that person's cells).
  const cellsByStaff = new Map();
  const datesByStaff = new Map();
  for (const a of staffed) {
    (cellsByStaff.get(a.staff_id) || cellsByStaff.set(a.staff_id, []).get(a.staff_id)).push(
      cellKey(a.facility_id, a.service_date),
    );
    (datesByStaff.get(a.staff_id) || datesByStaff.set(a.staff_id, new Set()).get(a.staff_id)).add(a.service_date);
  }

  // ── DOUBLE-BOOKED (blocking) ──────────────────────────────────────────────
  // Same staff at 2+ DISTINCT facilities on the SAME date. One issue per
  // (staff, date); every cell involved is flagged with a message naming the
  // other home(s).
  const byStaffDate = new Map();
  for (const a of staffed) {
    const k = `${a.staff_id}|${a.service_date}`;
    (byStaffDate.get(k) || byStaffDate.set(k, []).get(k)).push(a);
  }
  for (const [k, rows] of byStaffDate) {
    if (uniq(rows.map((r) => r.facility_id)).length < 2) continue;
    const sep = k.lastIndexOf('|');
    const staffId = k.slice(0, sep);
    const date = k.slice(sep + 1);
    const cells = rows.map((r) => cellKey(r.facility_id, r.service_date));

    // ── Split shift (BUILD 2) ───────────────────────────────────────────────
    // An intentional split is same-person/two-homes/one-day where BOTH rows are
    // explicitly linked into ONE split group (split_group_id). When that holds we
    // treat it as normal operations: it drops out of the DOUBLE-BOOKED count and
    // gets its own purple, informational badge instead. The pay home (the row
    // flagged is_pay_home — the home where the day started) is stated explicitly,
    // never inferred from ordering.
    const groupIds = uniq(rows.map((r) => r.split_group_id || null));
    const isLinkedSplit = rows.every((r) => r.split_group_id) && groupIds.length === 1 && !!groupIds[0];
    if (isLinkedSplit) {
      const payRow = rows.find((r) => r.is_pay_home) || null;
      const payName = payRow ? facName(payRow.facility_id) : null;
      rows.forEach((r) => {
        const isPay = !!r.is_pay_home;
        addCell(cellKey(r.facility_id, r.service_date), {
          type: 'split_shift',
          severity: 'info',
          staffId,
          message: isPay
            ? 'Split shift — starts here (pay home for the day)'
            : `Split shift — moves here later${payName ? ` from ${payName}` : ''}`,
        });
      });
      markStaff(staffId, 'split_shift');
      const otherNames = uniq(
        rows.filter((r) => !r.is_pay_home).map((r) => facName(r.facility_id)),
      );
      issues.push({
        key: `split_shift|${k}`,
        type: 'split_shift',
        severity: 'info',
        staffId,
        serviceDate: date,
        cells,
        jumpCell: cells[0],
        title: staffName(staffId),
        detail: payName
          ? `${fmtDate(date)} — starts ${payName} (pay), then ${otherNames.join(', ')}`
          : `${fmtDate(date)} — split across ${uniq(rows.map((r) => facName(r.facility_id))).join(', ')}`,
      });
      continue; // never also flag as double-booked
    }

    // ── Genuine double-booking (blocking) ───────────────────────────────────
    // Every conflicting home by display name (never a raw llc_id / legal entity).
    const homeNames = uniq(rows.map((r) => facName(r.facility_id)));
    rows.forEach((r) => {
      const others = uniq(rows.filter((o) => o.facility_id !== r.facility_id).map((o) => facName(o.facility_id)));
      addCell(cellKey(r.facility_id, r.service_date), {
        type: 'double_booked',
        severity: 'blocking',
        staffId,
        message: `Also scheduled at ${others.join(', ')} today`,
      });
    });
    markStaff(staffId, 'double_booked');
    issues.push({
      key: `double_booked|${k}`,
      type: 'double_booked',
      severity: 'blocking',
      staffId,
      serviceDate: date,
      cells,
      jumpCell: cells[0],
      title: staffName(staffId),
      // State the whole conflict on the row so it reads without clicking:
      // "<date> — <home A> AND <home B>". Both sides are always named.
      detail: `${fmtDate(date)} — ${homeNames.join(' AND ')}`,
    });
  }

  // ── INACTIVE SCHEDULED (blocking) ─────────────────────────────────────────
  // One issue per cell where the linked staff record is not active.
  for (const a of staffed) {
    const st = staffById[a.staff_id];
    if (!isInactive(st)) continue;
    const ck = cellKey(a.facility_id, a.service_date);
    addCell(ck, { type: 'inactive_scheduled', severity: 'blocking', staffId: a.staff_id, message: `${st.name} is inactive in the directory` });
    markStaff(a.staff_id, 'inactive_scheduled');
    issues.push({
      key: `inactive_scheduled|${a.id}`,
      type: 'inactive_scheduled',
      severity: 'blocking',
      staffId: a.staff_id,
      facilityId: a.facility_id,
      serviceDate: a.service_date,
      cells: [ck],
      jumpCell: ck,
      title: st.name,
      detail: `Inactive · ${facName(a.facility_id)} · ${fmtDate(a.service_date)}`,
    });
  }

  // ── NO EMAIL + NO PAY RATE (payroll) ──────────────────────────────────────
  // Per DISTINCT scheduled staff; flags ALL of that person's cells.
  for (const [staffId, cells] of cellsByStaff) {
    const st = staffById[staffId];
    if (!hasEmail(st)) {
      cells.forEach((ck) => addCell(ck, { type: 'no_email', severity: 'payroll', staffId, message: 'No email on file — can’t receive a timesheet link' }));
      markStaff(staffId, 'no_email');
      issues.push({
        key: `no_email|${staffId}`,
        type: 'no_email',
        severity: 'payroll',
        staffId,
        cells,
        jumpCell: cells[0],
        title: staffName(staffId),
        detail: 'No email on file — can’t receive a timesheet link',
      });
    }
    // Only run NO-PAY-RATE when the "has a rate" set was supplied. The Set holds
    // ids of staff who have SOME rate on file — never the amount.
    if (staffWithPayRate && !staffWithPayRate.has(staffId)) {
      cells.forEach((ck) => addCell(ck, { type: 'no_pay_rate', severity: 'payroll', staffId, message: 'No pay rate on file — they would be paid nothing' }));
      markStaff(staffId, 'no_pay_rate');
      issues.push({
        key: `no_pay_rate|${staffId}`,
        type: 'no_pay_rate',
        severity: 'payroll',
        staffId,
        cells,
        jumpCell: cells[0],
        title: staffName(staffId),
        detail: 'No pay rate on file — they would be paid nothing',
      });
    }
  }

  // ── UNCOVERED SHIFT (coverage) ────────────────────────────────────────────
  // Active 'main' home with no assignment on a visible day.
  let uncoveredCount = 0;
  for (const h of homes) {
    for (const iso of dayISOs) {
      const ck = cellKey(h.id, iso);
      if (coveredCells.has(ck)) continue;
      uncoveredCount++;
      addCell(ck, { type: 'uncovered', severity: 'coverage', staffId: null, message: 'No caregiver scheduled' });
      issues.push({
        key: `uncovered|${ck}`,
        type: 'uncovered',
        severity: 'coverage',
        facilityId: h.id,
        serviceDate: iso,
        cells: [ck],
        jumpCell: ck,
        title: `H${h.home_number} ${h.name}`,
        detail: `Uncovered · ${fmtDate(iso)}`,
      });
    }
  }

  // ── LONG STRETCH (advisory) ───────────────────────────────────────────────
  // Longest run of consecutive scheduled days within the range ≥ 14. One issue
  // per staff; flags all of that person's cells.
  for (const [staffId, dset] of datesByStaff) {
    const sorted = Array.from(dset).sort();
    let best = 1;
    let bestStart = sorted[0];
    let bestEnd = sorted[0];
    let run = 1;
    let curStart = sorted[0];
    for (let i = 1; i < sorted.length; i++) {
      if (dayGap(sorted[i - 1], sorted[i]) === 1) {
        run++;
      } else {
        run = 1;
        curStart = sorted[i];
      }
      if (run > best) {
        best = run;
        bestStart = curStart;
        bestEnd = sorted[i];
      }
    }
    if (best < 14) continue;
    const cells = cellsByStaff.get(staffId) || [];
    cells.forEach((ck) => addCell(ck, { type: 'long_stretch', severity: 'advisory', staffId, message: `${best} consecutive days scheduled without a day off` }));
    markStaff(staffId, 'long_stretch');
    issues.push({
      key: `long_stretch|${staffId}`,
      type: 'long_stretch',
      severity: 'advisory',
      staffId,
      cells,
      jumpCell: cells[0],
      title: staffName(staffId),
      detail: `${best} consecutive days without a day off (${fmtDate(bestStart)}–${fmtDate(bestEnd)})`,
    });
  }

  // ── Summary tiles ─────────────────────────────────────────────────────────
  const totalHomeDays = homes.length * dayISOs.length;
  const coveredHomeDays = totalHomeDays - uncoveredCount;
  // Coverage % must never round UP into 100 — this metric exists to surface
  // gaps, so 404/406 (99.5%) has to read 99%, not a falsely-reassuring 100%.
  // 100% only when every home-day is covered; 0% only when none are. Between
  // those, floor (never round) and clamp to 1..99 so a single uncovered day
  // can't read 100% and a single covered day can't read 0%. null → render "—".
  let coveragePct;
  if (!totalHomeDays) {
    coveragePct = null;
  } else if (coveredHomeDays >= totalHomeDays) {
    coveragePct = 100;
  } else if (coveredHomeDays <= 0) {
    coveragePct = 0;
  } else {
    coveragePct = Math.min(99, Math.max(1, Math.floor((coveredHomeDays / totalHomeDays) * 100)));
  }
  // "Issues" tile = every problem EXCEPT uncovered coverage gaps (which have
  // their own tile) and split shifts (which are intentional, not problems).
  const issuesCount = issues.filter((i) => i.type !== 'uncovered' && i.type !== 'split_shift').length;
  const splitCount = issues.filter((i) => i.type === 'split_shift').length;

  const scheduledIds = new Set(datesByStaff.keys());
  const availableStaff = activeStaff.filter((s) => !scheduledIds.has(s.id));

  return {
    issues,
    cellIssues,
    staffIssueTypes,
    availableStaffIds: availableStaff.map((s) => s.id),
    summary: {
      coveragePct,
      coveredHomeDays,
      totalHomeDays,
      uncoveredCount,
      issuesCount,
      splitCount,
      availableCount: availableStaff.length,
    },
  };
}

// Winning (lowest-rank) severity among a cell's issue entries, or null.
export function topSeverity(entries) {
  if (!entries || !entries.length) return null;
  let best = null;
  for (const e of entries) {
    const rank = SEVERITY[e.severity]?.rank ?? 99;
    if (best === null || rank < best.rank) best = { severity: e.severity, rank };
  }
  return best ? best.severity : null;
}

// Sort comparator for the Needs-attention panel: severity first, then the
// stable per-type order, then the human title.
export function issueSort(a, b) {
  const sa = SEVERITY[a.severity]?.rank ?? 99;
  const sb = SEVERITY[b.severity]?.rank ?? 99;
  if (sa !== sb) return sa - sb;
  const oa = ISSUE_TYPES[a.type]?.order ?? 99;
  const ob = ISSUE_TYPES[b.type]?.order ?? 99;
  if (oa !== ob) return oa - ob;
  return String(a.title).localeCompare(String(b.title));
}
