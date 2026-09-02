/**
 * collectionsFilters — the worklist's view toggle, filters and sort, as pure
 * functions over URL state.
 *
 * THE URL IS THE STATE. There is no second copy in a component. A filtered
 * worklist is something an accountant sends to a colleague ("look at the ILS
 * ones"), and it has to survive a refresh, so every control writes a query
 * param and every control reads back from one.
 *
 * MULTI-SELECTS TRAVEL AS REPEATED PARAMS, NEVER A DELIMITED STRING.
 * `?payer=A&payer=B`, not `?payer=A,B`. A live LLC in this database is named
 * `Diana Garcia (Sole Proprietor)` and payer aliases carry commas, slashes and
 * ampersands; any single-character delimiter is a bug waiting for the name that
 * contains it. `URLSearchParams.getAll` is the reader.
 *
 * FILTERING NEVER MOVES THE PROGRESS DENOMINATOR.
 * Nothing in this module touches `worklistProgress`. The bar counts every open
 * row the sweep wrote for the day; a filter that could shrink the denominator
 * would let someone hide work and read 100% with the day half done. The
 * filtered count is reported separately, as "showing X of Y".
 */

// ── Param names ─────────────────────────────────────────────────────────────

export const PARAM = {
  view: "group",
  payer: "payer",
  llc: "llc",
  track: "track",
  email: "email",
  min: "min",
  max: "max",
  resident: "q",
  sort: "sort",
};

/** Every param this module owns — used to clear filters without touching
 *  `?tab=` or `?view=all`, which belong to the page around it. */
export const OWNED_PARAMS = Object.values(PARAM);

export const VIEW_GROUPED = "grouped";
export const VIEW_FLAT = "flat";

export const HAS_EMAIL_ANY = "any";
export const HAS_EMAIL_YES = "yes";
export const HAS_EMAIL_NO = "no";

export const SORT_OPTIONS = [
  { value: "count", label: "Most items" },
  { value: "amount", label: "Largest amount" },
  { value: "oldest", label: "Oldest due date" },
  { value: "name", label: "Recipient A–Z" },
];

const SORT_VALUES = SORT_OPTIONS.map((o) => o.value);

export const DEFAULT_FILTERS = Object.freeze({
  view: VIEW_GROUPED,
  payers: [],
  llcs: [],
  tracks: [],
  hasEmail: HAS_EMAIL_ANY,
  minAmount: null,
  maxAmount: null,
  resident: "",
  sort: "count",
});

// ── URL ↔ state ─────────────────────────────────────────────────────────────

function parseAmount(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return null;
  const n = Number(String(raw).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : null;
}

/**
 * Read the filter state out of the URL. Anything unrecognised falls back to the
 * default rather than throwing — a hand-edited or stale link should still open
 * the screen.
 */
export function parseFilterState(searchParams) {
  const sp =
    searchParams instanceof URLSearchParams
      ? searchParams
      : new URLSearchParams(searchParams || "");

  const sort = sp.get(PARAM.sort);
  const email = sp.get(PARAM.email);

  return {
    view: sp.get(PARAM.view) === VIEW_FLAT ? VIEW_FLAT : VIEW_GROUPED,
    payers: sp.getAll(PARAM.payer).filter(Boolean),
    llcs: sp.getAll(PARAM.llc).filter(Boolean),
    tracks: sp.getAll(PARAM.track).filter(Boolean),
    hasEmail: email === HAS_EMAIL_YES || email === HAS_EMAIL_NO ? email : HAS_EMAIL_ANY,
    minAmount: parseAmount(sp.get(PARAM.min)),
    maxAmount: parseAmount(sp.get(PARAM.max)),
    resident: sp.get(PARAM.resident) || "",
    sort: SORT_VALUES.includes(sort) ? sort : DEFAULT_FILTERS.sort,
  };
}

/**
 * Write the state back, preserving every param this module does not own
 * (`?tab=`, `?view=all`). A value at its default is DELETED rather than written,
 * so a default worklist has a clean URL and "did the user choose this?" is
 * answerable from the address bar.
 */
export function writeFilterState(state, searchParams) {
  const base =
    searchParams instanceof URLSearchParams
      ? searchParams
      : new URLSearchParams(searchParams || "");
  const next = new URLSearchParams();
  for (const [k, v] of base.entries()) {
    if (!OWNED_PARAMS.includes(k)) next.append(k, v);
  }

  const s = { ...DEFAULT_FILTERS, ...(state || {}) };

  if (s.view === VIEW_FLAT) next.set(PARAM.view, VIEW_FLAT);
  for (const p of s.payers || []) next.append(PARAM.payer, p);
  for (const l of s.llcs || []) next.append(PARAM.llc, l);
  for (const t of s.tracks || []) next.append(PARAM.track, t);
  if (s.hasEmail && s.hasEmail !== HAS_EMAIL_ANY) next.set(PARAM.email, s.hasEmail);
  if (Number.isFinite(s.minAmount)) next.set(PARAM.min, String(s.minAmount));
  if (Number.isFinite(s.maxAmount)) next.set(PARAM.max, String(s.maxAmount));
  if (s.resident && s.resident.trim()) next.set(PARAM.resident, s.resident.trim());
  if (s.sort && s.sort !== DEFAULT_FILTERS.sort) next.set(PARAM.sort, s.sort);

  return next;
}

/** True when anything narrows the list. The VIEW and the SORT are deliberately
 *  not filters — neither hides a single item. */
export function isFilterActive(state) {
  const s = { ...DEFAULT_FILTERS, ...(state || {}) };
  return (
    (s.payers || []).length > 0 ||
    (s.llcs || []).length > 0 ||
    (s.tracks || []).length > 0 ||
    s.hasEmail !== HAS_EMAIL_ANY ||
    Number.isFinite(s.minAmount) ||
    Number.isFinite(s.maxAmount) ||
    !!(s.resident || "").trim()
  );
}

/** Drop every filter, keeping the view and the sort — those are how the
 *  operator reads the list, not what they hid from it. */
export function clearFilters(state) {
  const s = { ...DEFAULT_FILTERS, ...(state || {}) };
  return { ...DEFAULT_FILTERS, view: s.view, sort: s.sort };
}

// ── Matching ────────────────────────────────────────────────────────────────

/**
 * The shape both a group and a loose item are matched as.
 *
 * `hasEmail: null` means UNKNOWN, not false, and only a loose item can be that:
 * a batch action or an invoice with no open case belongs to no recipient, so it
 * has no address either way. An explicit has-email filter therefore excludes
 * them — see `filterUngrouped`, which reports how many that hid.
 */
export function groupSubject(group) {
  return {
    payerNames: group?.payerNames || [],
    llcNames: group?.llcNames || [],
    tracks: group?.tracks || [],
    residents: group?.residents || [],
    hasEmail: !!group?.hasEmail,
    amount: Number(group?.totalAmount) || 0,
  };
}

export function itemSubject(item, llcNameByCode = {}, group = null) {
  const llcName = item?.llcId ? llcNameByCode[item.llcId]?.name || null : null;
  return {
    payerNames: item?.payerName ? [item.payerName] : [],
    llcNames: llcName ? [llcName] : [],
    tracks: item?.track ? [item.track] : [],
    residents: item?.residentName ? [item.residentName] : [],
    // A row's contact method is its RECIPIENT's, which only the group knows.
    // Without one the answer is unknown, not "no".
    hasEmail: group ? !!group.hasEmail : null,
    amount: Number(item?.amount) || 0,
  };
}

const intersects = (values, selected) =>
  selected.length === 0 || values.some((v) => selected.includes(v));

export function matchesFilters(subject, state) {
  const s = { ...DEFAULT_FILTERS, ...(state || {}) };

  if (!intersects(subject.payerNames || [], s.payers || [])) return false;
  if (!intersects(subject.llcNames || [], s.llcs || [])) return false;
  if (!intersects(subject.tracks || [], s.tracks || [])) return false;

  if (s.hasEmail !== HAS_EMAIL_ANY) {
    if (subject.hasEmail === null) return false;
    if (s.hasEmail === HAS_EMAIL_YES && !subject.hasEmail) return false;
    if (s.hasEmail === HAS_EMAIL_NO && subject.hasEmail) return false;
  }

  const amount = Number(subject.amount) || 0;
  if (Number.isFinite(s.minAmount) && amount < s.minAmount) return false;
  if (Number.isFinite(s.maxAmount) && amount > s.maxAmount) return false;

  const q = (s.resident || "").trim().toLowerCase();
  if (q) {
    const hit = (subject.residents || []).some((n) => String(n).toLowerCase().includes(q));
    if (!hit) return false;
  }

  return true;
}

/** Groups that survive the filter. A group matches if ANY resident in it
 *  matches the text — the whole point of a group is that it is one
 *  conversation, so finding one member surfaces the conversation. */
export function filterGroups(groups = [], state) {
  return groups.filter((g) => matchesFilters(groupSubject(g), state));
}

/**
 * Loose items that survive the filter, and how many an explicit has-email
 * filter hid. The count is returned rather than swallowed so the bar can say
 * so — silently dropping a unit of work is the failure this whole screen exists
 * to avoid.
 */
export function filterUngrouped(items = [], state, llcNameByCode = {}) {
  const s = { ...DEFAULT_FILTERS, ...(state || {}) };
  const kept = items.filter((i) => matchesFilters(itemSubject(i, llcNameByCode), s));
  // What an explicit has-email filter — and only that filter — took away: the
  // items that clear every OTHER filter. Loose items are always `hasEmail:
  // null`, so when the filter is set this is all of them, and `kept` is empty.
  const hiddenByEmailFilter =
    s.hasEmail === HAS_EMAIL_ANY
      ? 0
      : items.filter((i) =>
          matchesFilters(itemSubject(i, llcNameByCode), { ...s, hasEmail: HAS_EMAIL_ANY })
        ).length;
  return { items: kept, hiddenByEmailFilter };
}

/**
 * Individual rows that survive the filter — the flat list's side of the same
 * rules, so switching view never changes WHAT is filtered, only how it is laid
 * out. `groupByItemId` supplies each row's recipient, which is where its
 * contact method and its LLC names come from.
 */
export function filterItems(items = [], state, llcNameByCode = {}, groupByItemId = null) {
  return items.filter((i) => {
    const group = groupByItemId ? groupByItemId.get(i.id) || null : null;
    const subject = itemSubject(i, llcNameByCode, group);
    // Where the recipient IS known, prefer its LLC names: the RPC resolves the
    // LLC display name, and an item only carries the `LLC-00NN` code.
    if (group && (group.llcNames || []).length > 0) subject.llcNames = group.llcNames;
    return matchesFilters(subject, state);
  });
}

// ── Sorting ─────────────────────────────────────────────────────────────────

const byLabel = (a, b) =>
  String(a.label || "").localeCompare(String(b.label || ""), undefined, { sensitivity: "base" });

/**
 * Sort groups. Every comparator falls through to the recipient name so the
 * order is total and does not shuffle between renders on ties.
 *
 * "Oldest due date" puts a group with NO due date last, not first: a missing
 * date is an unknown, and an unknown is not the most urgent thing on the list.
 */
export function sortGroups(groups = [], sort = DEFAULT_FILTERS.sort) {
  const out = [...groups];
  switch (sort) {
    case "amount":
      return out.sort((a, b) => (b.totalAmount || 0) - (a.totalAmount || 0) || byLabel(a, b));
    case "oldest":
      return out.sort((a, b) => {
        const da = a.oldestDueDate;
        const db = b.oldestDueDate;
        if (da === db) return byLabel(a, b);
        if (!da) return 1;
        if (!db) return -1;
        return da < db ? -1 : 1;
      });
    case "name":
      return out.sort(byLabel);
    case "count":
    default:
      return out.sort(
        (a, b) =>
          (b.itemCount || 0) - (a.itemCount || 0) ||
          (b.totalAmount || 0) - (a.totalAmount || 0) ||
          byLabel(a, b)
      );
  }
}

// ── Options + chips ─────────────────────────────────────────────────────────

const optionList = (values) =>
  Array.from(new Set(values.filter(Boolean)))
    .sort((a, b) => String(a).localeCompare(String(b)))
    .map((v) => ({ value: v, label: v }));

/**
 * The filter dropdown contents, built from the UNFILTERED groups plus the loose
 * items, so choosing one filter never empties another's menu.
 *
 * Tracks carry their cadence LABEL for display and their raw key as the value —
 * the key is what a worklist row actually stores, and a label can be renamed on
 * the cadence settings screen without breaking a saved link.
 */
export function filterOptions(groups = [], ungrouped = [], llcNameByCode = {}) {
  const payers = [];
  const llcs = [];
  const trackByKey = new Map();

  for (const g of groups) {
    payers.push(...(g.payerNames || []));
    llcs.push(...(g.llcNames || []));
    for (const item of g.items || []) {
      if (item.track) trackByKey.set(item.track, item.trackLabel || item.track);
    }
  }
  for (const i of ungrouped) {
    if (i.payerName) payers.push(i.payerName);
    const llcName = i.llcId ? llcNameByCode[i.llcId]?.name : null;
    if (llcName) llcs.push(llcName);
    if (i.track) trackByKey.set(i.track, i.trackLabel || i.track);
  }

  return {
    payers: optionList(payers),
    llcs: optionList(llcs),
    tracks: Array.from(trackByKey.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  };
}

const money = (n) =>
  `$${Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

/**
 * One removable chip per ACTIVE filter value — a five-payer filter is five
 * chips, not one saying "5 payers", because removing one of them is the
 * commonest correction.
 */
export function filterChips(state, trackOptions = []) {
  const s = { ...DEFAULT_FILTERS, ...(state || {}) };
  const chips = [];

  for (const v of s.payers || []) chips.push({ id: `payer:${v}`, field: "payers", value: v, label: `Payer: ${v}` });
  for (const v of s.llcs || []) chips.push({ id: `llc:${v}`, field: "llcs", value: v, label: `LLC: ${v}` });
  for (const v of s.tracks || []) {
    const label = trackOptions.find((o) => o.value === v)?.label || v;
    chips.push({ id: `track:${v}`, field: "tracks", value: v, label: `Track: ${label}` });
  }
  if (s.hasEmail === HAS_EMAIL_YES) chips.push({ id: "email:yes", field: "hasEmail", label: "Has billing email" });
  if (s.hasEmail === HAS_EMAIL_NO) chips.push({ id: "email:no", field: "hasEmail", label: "No billing email" });
  if (Number.isFinite(s.minAmount)) chips.push({ id: "min", field: "minAmount", label: `Min ${money(s.minAmount)}` });
  if (Number.isFinite(s.maxAmount)) chips.push({ id: "max", field: "maxAmount", label: `Max ${money(s.maxAmount)}` });
  if ((s.resident || "").trim()) chips.push({ id: "q", field: "resident", label: `Resident: ${s.resident.trim()}` });

  return chips;
}

/** Remove one chip, returning the next state. */
export function removeChip(state, chip) {
  const s = { ...DEFAULT_FILTERS, ...(state || {}) };
  switch (chip?.field) {
    case "payers":
    case "llcs":
    case "tracks":
      return { ...s, [chip.field]: (s[chip.field] || []).filter((v) => v !== chip.value) };
    case "hasEmail":
      return { ...s, hasEmail: HAS_EMAIL_ANY };
    case "minAmount":
      return { ...s, minAmount: null };
    case "maxAmount":
      return { ...s, maxAmount: null };
    case "resident":
      return { ...s, resident: "" };
    default:
      return s;
  }
}
