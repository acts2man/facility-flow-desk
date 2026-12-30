import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { format, parseISO } from "date-fns";
import { todayLA } from "@/lib/dateLA";

// ---------------------------------------------------------------------------
// Scheduling board → printable PDF.
//
// This is a RENDERER, not a second source of truth. It is handed exactly what
// the grid on screen is rendering — the FILTERED home list and the same
// `cellIndex` ("facilityId|serviceDate" → assignment rows) — so the paper and
// the board can never disagree about who is on which home-day. Nothing here
// fetches, re-derives, or re-filters.
//
// Two layouts:
//   • GRID (week / pay period / month) — landscape letter, one page per block of
//     7 consecutive days, homes grouped by LLC down the left edge.
//   • ROSTER (day) — portrait letter, one row per assignment for the single day.
//
// Cancelled shifts still PRINT (struck through, in grey): the schedule is a
// record, and a name that vanished off the page is exactly how a cancelled
// shift gets worked by mistake. They simply do not count toward Coverage.
// ---------------------------------------------------------------------------

// Page geometry (points).
const MARGIN = 36;
const LETTER_W = 612;
const LETTER_H = 792;
const FOOTER_BASELINE_OFFSET = 24; // up from the bottom edge

// Palette.
const DARK = [31, 41, 55]; // slate-800
const GREY = [107, 114, 128]; // slate-500
const RULE = [203, 213, 225]; // slate-300
const BORDER = [226, 232, 240]; // slate-200
const BOX_BG = [243, 244, 246]; // slate-100
const SECTION_BG = [232, 236, 241];
const WEEKEND_BG = [245, 246, 248];
const OPEN_BG = [253, 235, 235];
const OPEN_TEXT = [153, 27, 27];
const CANCELLED_TEXT = [148, 163, 184]; // slate-400

// The company line names the homes' own LLC when every home on the PDF belongs to the same one; otherwise it is left out.
// Never the head company name (owner rule 2026-12-30: a printed page never names it).
export function scheduleOrgName(homes) {
  const labels = new Set((homes || []).map((h) => String(h?.llc_label || "").trim()).filter(Boolean));
  if (labels.size !== 1) return null;
  const only = [...labels][0];
  return /sac(ramento)?[\s._-]*senior/i.test(only) ? null : only;
}
const LEGEND = "Open = no caregiver   ·   Struck through = cancelled   ·   (T) = trainee";
const SHIFT_WINDOW = "Shifts run 7:00 AM – 6:59 AM";

const GRID_FONT = 8;
const CELL_PAD = 4;
const HOME_COL_W = 110;
const DAYS_PER_PAGE = 7;

// ── small helpers ──────────────────────────────────────────────────────────

// Consecutive blocks of `size`, starting at index 0. One block = one page.
function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function fmtISO(iso, pattern, fallback = "") {
  if (!iso) return fallback;
  try {
    const d = parseISO(String(iso));
    return Number.isNaN(d.getTime()) ? fallback : format(d, pattern);
  } catch {
    return fallback;
  }
}

// Saturday/Sunday. buildDays() already supplies `weekend`; derived from the ISO
// string (UTC calendar math) only when it doesn't.
function isWeekend(day) {
  if (typeof day?.weekend === "boolean") return day.weekend;
  const [Y, M, D] = String(day?.iso || "").split("-").map(Number);
  if (!Y || !M || !D) return false;
  const dow = new Date(Date.UTC(Y, M - 1, D)).getUTCDay();
  return dow === 0 || dow === 6;
}

// "C. Hudson" — first initial + last name. Falls back to the unlinked
// spreadsheet name (source_name) when the row carries no staff record, and to
// the whole string when it is a single word.
function shortName(row, staffById) {
  const staff = row?.staff_id ? staffById?.[row.staff_id] : null;
  let first = staff?.first || "";
  let last = staff?.last || "";
  if (!last) {
    const full = String(staff?.name || row?.source_name || "").trim();
    if (!full) return "—";
    const parts = full.split(/\s+/);
    last = parts.length > 1 ? parts[parts.length - 1] : parts[0];
    first = parts.length > 1 ? parts[0] : "";
  }
  return first ? `${first[0].toUpperCase()}. ${last}` : last;
}

function homeSortKey(h) {
  const n = Number.parseInt(h?.home_number, 10);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

// Homes grouped by LLC — groups sorted by LLC name, homes by home_number.
function groupByLlc(homes) {
  const groups = new Map();
  (homes || []).forEach((h) => {
    const label = h.llc_label || "—";
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(h);
  });
  return [...groups.entries()]
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    .map(([label, list]) => [label, [...list].sort((a, b) => homeSortKey(a) - homeSortKey(b))]);
}

// Slot-ordered assignment rows for one home-day.
function rowsFor(cellIndex, homeId, iso) {
  const rows = cellIndex?.[`${homeId}|${iso}`] || [];
  return [...rows].sort((a, b) => (a.slot || 0) - (b.slot || 0));
}

// ── header band / summary strip / footer ───────────────────────────────────

/**
 * Title + date range on the left, org / pay period / provenance on the right,
 * closed by a 1pt rule. Returns the Y of the rule (content starts below it).
 */
function drawHeaderBand(doc, { pageW, title, subtitle, period, generatedBy, filterLabel, orgName }) {
  const right = pageW - MARGIN;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.setTextColor(...DARK);
  doc.text(title, MARGIN, MARGIN + 12);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(...GREY);
  doc.text(subtitle, MARGIN, MARGIN + 27);

  const generated = fmtISO(todayLA(), "MMM d, yyyy");
  const lines = orgName ? [orgName] : [];
  if (period?.period_start && period?.period_end) {
    lines.push(
      `Pay period ${fmtISO(period.period_start, "MMM d")} – ${fmtISO(period.period_end, "MMM d")}`,
    );
  }
  lines.push(generatedBy ? `Generated ${generated} · ${generatedBy}` : `Generated ${generated}`);
  if (filterLabel) lines.push(`Filtered: ${filterLabel}`);

  doc.setFontSize(8);
  let ry = MARGIN + 8;
  lines.forEach((line) => {
    doc.text(line, right, ry, { align: "right" });
    ry += 10;
  });

  const ruleY = Math.max(MARGIN + 34, ry) + 4;
  doc.setDrawColor(...RULE);
  doc.setLineWidth(1);
  doc.line(MARGIN, ruleY, right, ruleY);
  return ruleY;
}

// Height reserved for the header band, so a table that spills onto a second
// page never starts underneath one.
const BAND_H = 68; // 4 right-hand lines + the rule, with slack
const STRIP_H = 34;

/** Four evenly spaced stat boxes: label above, value below. */
function drawSummaryStrip(doc, { pageW, top, stats }) {
  const contentW = pageW - 2 * MARGIN;
  const gap = 10;
  const boxW = (contentW - gap * (stats.length - 1)) / stats.length;

  stats.forEach((s, i) => {
    const x = MARGIN + i * (boxW + gap);
    doc.setFillColor(...BOX_BG);
    doc.roundedRect(x, top, boxW, STRIP_H, 3, 3, "F");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GREY);
    doc.text(s.label, x + 8, top + 13);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(...DARK);
    doc.text(String(s.value), x + 8, top + 28);
  });
}

// Legend on the left, shift window on the right. The "Page X of Y · " prefix is
// stamped afterwards (stampPageNumbers) — the total isn't known until the whole
// document exists.
function drawFooter(doc, pageW, pageH) {
  const y = pageH - FOOTER_BASELINE_OFFSET;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(...GREY);
  doc.text(LEGEND, MARGIN, y);
  doc.text(SHIFT_WINDOW, pageW - MARGIN, y, { align: "right" });
}

function stampPageNumbers(doc, pageW, pageH) {
  const total = doc.getNumberOfPages();
  const y = pageH - FOOTER_BASELINE_OFFSET;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(...GREY);
  const tailW = doc.getTextWidth(SHIFT_WINDOW);
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    doc.text(`Page ${p} of ${total}  ·  `, pageW - MARGIN - tailW, y, { align: "right" });
  }
}

// ── manual cell text (per-line colour + strikethrough) ─────────────────────
//
// autoTable draws one cell as one block of uniformly styled text, but a cell
// here can hold a live name next to a cancelled one. So day cells blank their
// text in willDrawCell and are painted line by line here, reproducing
// autoTable's own baseline math (autoTableText: first baseline sits at
// padding-top + fontSize × 0.85, then one line-height per line) so a
// hand-painted cell sits exactly where an autoTable-painted one would.
function paintCellLines(doc, cell, lines, { halign }) {
  if (!lines.length) return;
  const fs = cell.styles.fontSize;
  const lhf = doc.getLineHeightFactor ? doc.getLineHeightFactor() : 1.15;
  const maxW = cell.width - cell.padding("left") - cell.padding("right");

  doc.setFont("helvetica", "normal");
  doc.setFontSize(fs);

  let y = cell.y + cell.padding("top") + fs * 0.85;
  lines.forEach((line) => {
    doc.setTextColor(...line.color);
    const parts = doc.splitTextToSize(line.text, maxW);
    parts.forEach((part) => {
      const w = doc.getTextWidth(part);
      const x = halign === "center"
        ? cell.x + cell.width / 2 - w / 2
        : cell.x + cell.padding("left");
      doc.text(part, x, y);
      if (line.strike) {
        doc.setDrawColor(...line.color);
        doc.setLineWidth(0.5);
        doc.line(x, y - fs * 0.28, x + w, y - fs * 0.28);
      }
      y += fs * lhf;
    });
  });
}

// ── grid pages (week / pay period / month) ─────────────────────────────────

function buildGridPages(doc, { blocks, homes, cellIndex, staffById, cancelledIds, period, generatedBy, filterLabel }) {
  const orgName = scheduleOrgName(homes);
  const pageW = LETTER_H; // landscape letter
  const pageH = LETTER_W;
  const groups = groupByLlc(homes);
  const cancelled = cancelledIds instanceof Set ? cancelledIds : new Set(cancelledIds || []);

  blocks.forEach((block, blockIdx) => {
    if (blockIdx > 0) doc.addPage("letter", "landscape");

    const subtitle = `${fmtISO(block[0].iso, "EEE MMM d")} – ${fmtISO(block[block.length - 1].iso, "EEE MMM d, yyyy")}`;

    // Coverage is a home-day question, so it is counted over the block, and a
    // cancelled shift never covers anything.
    let shifts = 0;
    let coveredHomeDays = 0;
    homes.forEach((h) => {
      block.forEach((d) => {
        const rows = rowsFor(cellIndex, h.id, d.iso);
        shifts += rows.length;
        if (rows.some((r) => !cancelled.has(r.id))) coveredHomeDays += 1;
      });
    });
    const homeDays = homes.length * block.length;
    const coverage = homeDays > 0 ? Math.round((100 * coveredHomeDays) / homeDays) : 0;

    // Body rows, plus a parallel meta row used by the cell hooks below.
    const body = [];
    const meta = [];
    groups.forEach(([llcLabel, list]) => {
      body.push([
        {
          content: llcLabel,
          colSpan: 1 + block.length,
          styles: { fontStyle: "bold", fillColor: SECTION_BG, textColor: DARK, lineWidth: {} },
        },
      ]);
      meta.push({ section: true });

      list.forEach((h) => {
        const cells = [`${h.home_number} · ${h.name}`];
        const cellMeta = [];
        block.forEach((d) => {
          const rows = rowsFor(cellIndex, h.id, d.iso);
          const lines = rows.map((r) => {
            const isCancelled = cancelled.has(r.id);
            return {
              text: `${shortName(r, staffById)}${r.is_trainee ? " (T)" : ""}`,
              color: isCancelled ? CANCELLED_TEXT : DARK,
              strike: isCancelled,
            };
          });
          const open = lines.length === 0;
          cells.push(open ? "Open" : lines.map((l) => l.text).join("\n"));
          cellMeta.push({
            open,
            weekend: isWeekend(d),
            lines: open ? [{ text: "Open", color: OPEN_TEXT, strike: false }] : lines,
          });
        });
        body.push(cells);
        meta.push({ section: false, cells: cellMeta });
      });
    });

    const dayColW = (pageW - 2 * MARGIN - HOME_COL_W) / block.length;
    const columnStyles = { 0: { cellWidth: HOME_COL_W, halign: "left" } };
    block.forEach((_, i) => {
      columnStyles[i + 1] = { cellWidth: dayColW, halign: "center" };
    });

    let stripDrawn = false;
    autoTable(doc, {
      theme: "plain",
      head: [["Home", ...block.map((d) => `${fmtISO(d.iso, "EEE")}\n${fmtISO(d.iso, "d")}`)]],
      body,
      startY: MARGIN + BAND_H + STRIP_H + 10,
      margin: { top: MARGIN + BAND_H + 8, left: MARGIN, right: MARGIN, bottom: 46 },
      styles: {
        font: "helvetica",
        fontSize: GRID_FONT,
        cellPadding: CELL_PAD,
        valign: "top",
        overflow: "linebreak",
        textColor: DARK,
        lineColor: BORDER,
        lineWidth: { bottom: 0.5 },
      },
      headStyles: {
        fontStyle: "bold",
        halign: "center",
        textColor: GREY,
        lineColor: RULE,
        lineWidth: { bottom: 0.5 },
      },
      columnStyles,
      didParseCell: (data) => {
        if (data.section !== "body") return;
        const m = meta[data.row.index];
        if (!m || m.section) return;
        if (data.column.index === 0) {
          data.cell.styles.fontStyle = "bold";
          return;
        }
        const cm = m.cells[data.column.index - 1];
        if (!cm) return;
        if (cm.weekend) data.cell.styles.fillColor = WEEKEND_BG;
        // An uncovered home-day is the thing the reader is scanning for, so the
        // red wins over the weekend tint rather than the other way round.
        if (cm.open) {
          data.cell.styles.fillColor = OPEN_BG;
          data.cell.styles.halign = "center";
        }
      },
      // Day cells are painted by hand (per-line colour + strikethrough), so the
      // default text pass must draw nothing. Height is already fixed by now.
      willDrawCell: (data) => {
        if (data.section !== "body" || data.column.index === 0) return;
        const m = meta[data.row.index];
        if (!m || m.section) return;
        data.cell.text = [""];
      },
      didDrawCell: (data) => {
        if (data.section !== "body" || data.column.index === 0) return;
        const m = meta[data.row.index];
        if (!m || m.section) return;
        const cm = m.cells[data.column.index - 1];
        if (!cm) return;
        paintCellLines(doc, data.cell, cm.lines, { halign: cm.open ? "center" : "left" });
      },
      didDrawPage: () => {
        const ruleY = drawHeaderBand(doc, {
          pageW,
          title: "Weekly schedule",
          subtitle,
          period,
          generatedBy,
          filterLabel,
          orgName,
        });
        if (!stripDrawn) {
          drawSummaryStrip(doc, {
            pageW,
            top: ruleY + 8,
            stats: [
              { label: "Homes", value: homes.length },
              { label: "Shifts", value: shifts },
              { label: "Coverage", value: `${coverage}%` },
              { label: "Open days", value: homeDays - coveredHomeDays },
            ],
          });
          stripDrawn = true;
        }
        drawFooter(doc, pageW, pageH);
      },
    });
  });

  stampPageNumbers(doc, pageW, pageH);
}

// ── roster page (day view) ─────────────────────────────────────────────────

function ackLabel(row, isCancelled) {
  if (isCancelled) return "Cancelled";
  const ack = String(row.ack_status || "").trim();
  if (ack) return ack.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  if (row.confirmed_at) return "Confirmed";
  return "Scheduled";
}

function buildRosterPage(doc, { day, homes, cellIndex, staffById, cancelledIds, period, generatedBy, filterLabel }) {
  const orgName = scheduleOrgName(homes);
  const pageW = LETTER_W;
  const pageH = LETTER_H;
  const cancelled = cancelledIds instanceof Set ? cancelledIds : new Set(cancelledIds || []);
  const ordered = [...(homes || [])].sort((a, b) => homeSortKey(a) - homeSortKey(b));

  const body = [];
  const meta = [];
  ordered.forEach((h) => {
    const homeLabel = `${h.home_number} · ${h.name}`;
    const rows = rowsFor(cellIndex, h.id, day.iso);
    if (!rows.length) {
      // A home with nobody on it is the whole point of the roster — it gets a
      // row of its own rather than silently vanishing.
      body.push([homeLabel, "—", "Open", "—", "Uncovered", ""]);
      meta.push({ open: true, cancelled: false });
      return;
    }
    rows.forEach((r) => {
      const isCancelled = cancelled.has(r.id);
      const staff = r.staff_id ? staffById?.[r.staff_id] : null;
      const name = staff?.name || r.source_name || "—";
      body.push([
        homeLabel,
        r.slot ?? "—",
        `${name}${r.is_trainee ? " (T)" : ""}`,
        r.expected_arrival ? String(r.expected_arrival).slice(0, 5) : "—",
        ackLabel(r, isCancelled),
        r.note || "",
      ]);
      meta.push({ open: false, cancelled: isCancelled });
    });
  });

  autoTable(doc, {
    theme: "plain",
    head: [["Home", "Slot", "Caregiver", "Expected arrival", "Status", "Note"]],
    body,
    startY: MARGIN + BAND_H + 10,
    margin: { top: MARGIN + BAND_H + 8, left: MARGIN, right: MARGIN, bottom: 46 },
    styles: {
      font: "helvetica",
      fontSize: GRID_FONT,
      cellPadding: CELL_PAD,
      valign: "top",
      overflow: "linebreak",
      textColor: DARK,
      lineColor: BORDER,
      lineWidth: { bottom: 0.5 },
    },
    headStyles: {
      fontStyle: "bold",
      halign: "left",
      textColor: GREY,
      lineColor: RULE,
      lineWidth: { bottom: 0.5 },
    },
    columnStyles: {
      0: { cellWidth: 128 },
      1: { cellWidth: 30, halign: "center" },
      2: { cellWidth: 108 },
      3: { cellWidth: 72, halign: "center" },
      4: { cellWidth: 62 },
      5: { cellWidth: LETTER_W - 2 * MARGIN - 400 }, // fills the content width
    },
    didParseCell: (data) => {
      if (data.section !== "body") return;
      const m = meta[data.row.index];
      if (!m) return;
      if (m.open && data.column.index === 2) {
        data.cell.styles.fillColor = OPEN_BG;
        data.cell.styles.textColor = OPEN_TEXT;
      }
      if (m.cancelled && data.column.index === 2) data.cell.styles.textColor = CANCELLED_TEXT;
    },
    willDrawCell: (data) => {
      if (data.section !== "body" || data.column.index !== 2) return;
      if (!meta[data.row.index]?.cancelled) return;
      data.cell.text = [""];
    },
    didDrawCell: (data) => {
      if (data.section !== "body" || data.column.index !== 2) return;
      if (!meta[data.row.index]?.cancelled) return;
      paintCellLines(
        doc,
        data.cell,
        [{ text: String(body[data.row.index][2]), color: CANCELLED_TEXT, strike: true }],
        { halign: "left" },
      );
    },
    didDrawPage: () => {
      drawHeaderBand(doc, {
        pageW,
        title: "Daily roster",
        subtitle: fmtISO(day.iso, "EEEE, MMM d, yyyy"),
        period,
        generatedBy,
        filterLabel,
        orgName,
      });
      drawFooter(doc, pageW, pageH);
    },
  });

  stampPageNumbers(doc, pageW, pageH);
}

// ── entry point ────────────────────────────────────────────────────────────

/**
 * Download the visible schedule as a formatted PDF.
 *
 * Everything is passed in from the board — `homes` is the FILTERED home list and
 * `cellIndex` is keyed "facilityId|serviceDate" — so the document matches what
 * the grid is showing, filters and all.
 *
 * @param {object}  args
 * @param {string}  args.viewMode      'day' | 'week' | 'period' | 'month'
 * @param {string}  args.rangeStart    YYYY-MM-DD (first visible day)
 * @param {string}  args.rangeEnd      YYYY-MM-DD (last visible day)
 * @param {Array}   args.days          buildDays() output for the visible range
 * @param {Array}   args.homes         filtered grid rows
 * @param {object}  args.cellIndex     "facilityId|serviceDate" → assignment rows
 * @param {object}  args.staffById     staff id → staff record
 * @param {Map}     [args.cellIssues]  detector output (accepted, not printed)
 * @param {Set}     args.cancelledIds  assignment ids to render as cancelled
 * @param {Set}     [args.timecardKeys] (accepted, not printed)
 * @param {object}  [args.period]      { period_start, period_end } or null
 * @param {string}  [args.generatedBy] who pressed download
 * @param {string}  [args.filterLabel] human summary of the active filters
 */
export function exportSchedulePdf({
  viewMode,
  rangeStart,
  rangeEnd,
  days,
  homes,
  cellIndex,
  staffById,
  cellIssues, // accepted for signature parity with the board; not printed
  cancelledIds,
  timecardKeys, // accepted for signature parity with the board; not printed
  period,
  generatedBy,
  filterLabel,
}) {
  const dayList = days || [];
  if (!rangeStart || !rangeEnd || !dayList.length) {
    throw new Error("Nothing to export — the board has no visible days.");
  }

  const isRoster = viewMode === "day";
  const doc = new jsPDF({
    orientation: isRoster ? "portrait" : "landscape",
    unit: "pt",
    format: "letter",
  });

  const shared = {
    homes: homes || [],
    cellIndex: cellIndex || {},
    staffById: staffById || {},
    cancelledIds,
    period: period || null,
    generatedBy: generatedBy || "",
    filterLabel: filterLabel || "",
  };

  if (isRoster) {
    buildRosterPage(doc, { day: dayList[0], ...shared });
  } else {
    buildGridPages(doc, { blocks: chunk(dayList, DAYS_PER_PAGE), ...shared });
  }

  doc.save(`schedule_${rangeStart}_to_${rangeEnd}.pdf`);
}

export default exportSchedulePdf;
