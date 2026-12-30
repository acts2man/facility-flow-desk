// Pure rules for the SBA report screen (labels, filters, sort). The data comes from public.sba_missing_report().
export const TIER_LABEL = {
  mc_long_term: "MasterCare Long-Term",
  other_authorization: "Other authorization payer",
  not_expected: "Private pay / no SBA expected",
};
export const VERDICT_LABEL = {
  mislabeled_sba: "SBA is there, mislabeled",
  loa_or_other_only: "LOA / other file only",
  none: "Really missing",
};
const TIER_ORDER = { mc_long_term: 0, other_authorization: 1, not_expected: 2 };

export function filterSbaRows(rows, f) {
  const q = (f.q || "").trim().toLowerCase();
  return rows.filter((r) => {
    if (f.view === "missing" && !(r.sba_count === 0 && r.tier !== "not_expected")) return false;
    if (f.view === "has_sba" && r.sba_count === 0) return false;
    if (f.view === "not_expected" && r.tier !== "not_expected") return false;
    if (f.tier && r.tier !== f.tier) return false;
    if (f.verdict && r.file_verdict !== f.verdict) return false;
    if (f.outOfDate && !r.may_be_out_of_date) return false;
    if (f.flagged && !r.profile_flags) return false;
    if (f.home && String(r.home_number) !== f.home) return false;
    if (f.llc && r.llc_name !== f.llc) return false;
    if (q && !`${r.resident_name} ${r.payer || ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function sortSbaRows(rows) {
  return [...rows].sort((a, b) =>
    (a.sba_count === 0 ? 0 : 1) - (b.sba_count === 0 ? 0 : 1) ||
    (TIER_ORDER[a.tier] ?? 9) - (TIER_ORDER[b.tier] ?? 9) ||
    String(a.resident_name).localeCompare(String(b.resident_name)));
}

