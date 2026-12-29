/** Resident name helpers: the middle name is part of how people find and read a resident. */
export const residentFullName = (r) =>
  [r?.first_name, r?.middle_name, r?.last_name].filter(Boolean).join(" ").trim();

/** Lowercase text a name search should match against: full name plus first+last, middle+last. */
export const residentSearchText = (r) =>
  [
    residentFullName(r),
    `${r?.first_name || ""} ${r?.last_name || ""}`.trim(),
    `${r?.middle_name || ""} ${r?.last_name || ""}`.trim(),
    r?.preferred_name || "",
  ]
    .join(" | ")
    .toLowerCase();

/** Everything a resident can be found by in the global search bar. */
export const residentNameCandidates = (r) => [
  residentFullName(r),
  `${r?.first_name || ""} ${r?.last_name || ""}`.trim(),
  `${r?.middle_name || ""} ${r?.last_name || ""}`.trim(),
  r?.first_name,
  r?.middle_name,
  r?.last_name,
  r?.preferred_name,
];
