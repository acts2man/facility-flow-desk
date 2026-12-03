// Contract-shaped stand-in for the scorecard functions, for tests only. Production code must never import it.
// Labels and source text are placeholders: the real wording lives in the database seed, which was not available when this was written.
// The scoring here is a minimal imitation of the contract's RULES block, only so a test can see a server answer come back.

export const STUB_RULES = {
  score_points: { met: 10, needs_attention: 5, not_met: 1 },
  item_bands: { met: [8, 10], needs_attention: [3, 7], not_met: [1, 2] },
  min_reason_chars: 10,
  gap_flag_threshold: 3,
  item_gap_chip_threshold: 3,
  combine_rule: "worst",
  carry_reason_min_chars: 5,
  basis_label_monday: "Based on Monday's answers",
  page_open: { scorecard: true },
};

const SHAPE = {
  resident: { prefix: "RES", count: 7, ratingOnly: ["RES-7"] },
  facility: { prefix: "FAC", count: 6, ratingOnly: ["FAC-6"] },
  staff: { prefix: "STF", count: 8, ratingOnly: ["STF-8"], startsNa: ["STF-3"] },
};
const CYCLE = ["met", "needs_attention", "not_met"];

export function stubItems() {
  const items = [];
  for (const [scorecard, s] of Object.entries(SHAPE)) {
    for (let i = 1; i <= s.count; i++) {
      const code = `${s.prefix}-${i}`;
      const second = i % 3 === 0;
      const ratingOnly = s.ratingOnly.includes(code);
      items.push({
        code, scorecard, sort: i, label: `STUB LABEL ${code}`,
        kind: ratingOnly ? "rating_only" : "rated",
        starts_na: (s.startsNa || []).includes(code),
        // S3a's sample: a rating-only item has no sources at all.
        sources: ratingOnly ? [] : second ? [`W-${code}-a`, `W-${code}-b`] : [`W-${code}-a`],
      });
    }
  }
  return items;
}

/**
 * opts: { rules, noWalkthrough, basis, startStatus, submitted, blockOnSubmit }
 * Returns a transport (name, args) => Promise<jsonb> with .calls (every call, in order).
 */
export function createScorecardStub(opts = {}) {
  const rules = opts.rules || STUB_RULES;
  const basis = opts.basis === undefined ? "monday" : opts.basis;
  const all = stubItems();
  const saved = {};
  const calls = [];
  const state = { status: opts.startStatus || "draft", notes: opts.initialNotes ?? null };
  const band = (st) => rules.item_bands[st];

  function blockersFor(kind) {
    const out = [];
    for (const it of all.filter((i) => i.scorecard === kind)) {
      const a = saved[it.code] || {};
      if (it.kind === "rating_only") { if (a.rating == null) out.push({ item_code: it.code, code: "answer_missing" }); continue; }
      if (a.status === "na") continue;
      if (a.rating == null || !a.status) { out.push({ item_code: it.code, code: "answer_missing" }); continue; }
      if (a.rating < 1 || a.rating > 10) { out.push({ item_code: it.code, code: "rating_out_of_range" }); continue; }
      const [lo, hi] = band(a.status);
      if (a.rating < lo || a.rating > hi) {
        if (!a.reason) out.push({ item_code: it.code, code: "rating_status_disagree" });
        else if (a.reason.length < rules.min_reason_chars) out.push({ item_code: it.code, code: "reason_too_short" });
      }
    }
    return out;
  }

  function prefillRows(kind) {
    return all.filter((i) => i.scorecard === kind).map((it, idx) => {
      const st = opts.noWalkthrough || it.starts_na || it.kind === "rating_only" ? null : CYCLE[idx % 3];
      return {
        item_code: it.code, computed_status: st, computed_points: st ? rules.score_points[st] : null,
        source_codes: it.sources, source_labels: it.sources.map((s) => `STUB QUESTION ${s}`),
        // S3a's sample: basis is null on a row with nothing computed.
        basis: st ? basis : null,
      };
    });
  }

  const transport = async (name, args) => {
    calls.push({ name, args });
    switch (name) {
      case "overseer_rules_public": return { ok: true, rules };
      case "scorecard_items_list": {
        const items = all.filter((i) => !args.p_kind || i.scorecard === args.p_kind);
        return { ok: true, items };
      }
      case "scorecard_start": {
        const scorecard = {
          id: `sc-${args.p_kind}`, status: state.status, kind: args.p_kind, facility_id: args.p_facility_id,
          is_practice: args.p_facility_id == null, week_start: args.p_week_start, due_date: args.p_week_start, late_work_days: 0,
        };
        state.weekStart = args.p_week_start; state.facilityId = args.p_facility_id;
        // S3a's samples: a Monday check, and a card that already exists under another client key (the card comes back, no prefill).
        if (opts.wrongWeek) return { ok: false, code: "wrong_week", error: "A scorecard week starts on a Monday." };
        if (opts.alreadyExists) return { ok: false, code: "already_exists", error: "There is already a scorecard for this home, kind and week.", scorecard };
        return { ok: true, scorecard, no_walkthrough: !!opts.noWalkthrough, prefill: prefillRows(args.p_kind) };
      }
      case "scorecard_save": {
        const warnings = [];
        for (const a of args.p_answers) {
          saved[a.item_code] = a;
          const it = all.find((i) => i.code === a.item_code);
          if (it && it.kind === "rated" && a.status && a.status !== "na" && a.rating != null) {
            const [lo, hi] = band(a.status);
            if (a.rating < lo || a.rating > hi) {
              warnings.push({ item_code: a.item_code, code: "rating_status_disagree", message: `SERVER: rating ${a.rating} does not fit ${a.status}.` });
            }
          }
        }
        // Imitates S3a: p_notes absent or null leaves the notes alone; '' clears; over 2000 characters warns and saves nothing.
        if (args.p_notes != null) {
          const txt = String(args.p_notes).trim();
          if (txt.length > 2000) warnings.push({ item_code: null, code: "invalid_value", message: "The notes are longer than 2000 characters, so they were not saved." });
          else state.notes = txt === "" ? null : txt;
        }
        return { ok: true, saved: args.p_answers.length, warnings };
      }
      case "scorecard_get": {
        // The shape of S3a's get_draft sample: scorecard (with notes, basis, submitted_at), scores, and one answer per item with its computed side.
        const kind = args.p_scorecard_id.replace("sc-", "");
        const rows = Object.fromEntries(prefillRows(kind).map((r) => [r.item_code, r]));
        const answers = all.filter((i) => i.scorecard === kind).map((it) => {
          const a = saved[it.code] || {};
          const r = rows[it.code];
          return {
            kind: it.kind, label: it.label, rating: a.rating ?? null, reason: a.reason ?? null, status: a.status ?? null,
            item_code: it.code, starts_na: it.starts_na, source_codes: r.source_codes, source_labels: r.source_labels,
            computed_points: r.computed_points, computed_status: r.computed_status,
          };
        });
        return {
          ok: true,
          scorecard: {
            id: args.p_scorecard_id, kind, basis: opts.noWalkthrough ? null : basis, notes: state.notes, status: state.status,
            due_date: state.weekStart ?? null, week_start: state.weekStart ?? null, facility_id: state.facilityId ?? null,
            is_practice: state.facilityId == null, submitted_at: null, late_work_days: 0,
          },
          scores: { gap: null, basis: opts.noWalkthrough ? null : basis, computed: null, gap_flag: false, overseer: null, rating_only: [], counted_items: null },
          answers,
        };
      }
      case "scorecard_submit": {
        const kind = args.p_scorecard_id.replace("sc-", "");
        if (opts.windowClosed) return { ok: false, code: "window_closed", error: "Submit opens Thursday Dec 3. Your answers are saved as a draft." };
        if (state.status === "submitted") return { ok: true, already_submitted: true, scores: opts.scores || stubScores(basis, opts.noWalkthrough) };
        const blockers = opts.blockOnSubmit === false ? [] : blockersFor(kind);
        if (blockers.length) return { ok: false, code: "blockers", blockers };
        state.status = "submitted";
        return { ok: true, already_submitted: false, scores: opts.scores || stubScores(basis, opts.noWalkthrough) };
      }
      default: return { ok: false, error: "Not available yet." };
    }
  };
  transport.calls = calls;
  transport.saved = saved;
  transport.state = state;
  return transport;
}

export function stubScores(basis, noWalkthrough) {
  return {
    computed: noWalkthrough ? null : 6.4, overseer: 7.25, gap: noWalkthrough ? null : 0.85, gap_flag: false,
    counted_items: 6, basis: noWalkthrough ? null : basis, rating_only: [{ item_code: "RES-7", rating: 8 }],
  };
}
