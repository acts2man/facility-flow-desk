/** Pure display helpers. A dispatcher handoff is never a completed engineering fix. */
export const ticketBatchCounts = (result) => {
  const assess = result?.assess || {};
  const implement = result?.implement || {};
  const count = (value) => Number.isInteger(value) && value >= 0 ? value : 0;
  return {
    assessments: count(assess.dispatched),
    implementations: count(implement.dispatched),
    total: count(assess.dispatched) + count(implement.dispatched),
  };
};

export const ticketBatchItems = (result) => [
  ...(Array.isArray(result?.assess?.results) ? result.assess.results.map(row => ({ ...row, stage: "Assessment" })) : []),
  ...(Array.isArray(result?.implement?.results) ? result.implement.results.map(row => ({ ...row, stage: "Implementation" })) : []),
];

export const ticketBatchNeedsAttention = (result) =>
  ticketBatchItems(result).filter(row => ["blocked", "failed", "created_not_recorded", "skipped"].includes(row.outcome));
