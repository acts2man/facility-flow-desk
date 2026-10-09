/**
 * Sources for the "Due for Monday review" dashboard tile (PURE — node-testable).
 *
 * Each source has its OWN access rule, enforced twice: `canView` here hides the
 * source (and the request) on the client, and public.review_due_items() returns
 * that source's rows only when its database predicate passes. Later PRs add
 * Permits / Projects as new entries with their own canView and their own block
 * in review_due_items(). Nothing is shared between sources except the layout.
 */
import { canViewLawsuits, canViewPermitsProjects } from "@/lib/permissions";
import { stageLabel, LAWSUITS_DUE_URL } from "@/lib/legalCases";
import { stageLabel as permitStageLabel, PERMITS_DUE_URL } from "@/lib/permitItems";

export const REVIEW_SOURCES = [
  {
    key: "lawsuit",
    title: "Lawsuits",
    canView: ({ functionalRole }) => canViewLawsuits(functionalRole),
    itemHref: (row) => `/lawsuits/${row.item_id}`,
    viewAllHref: LAWSUITS_DUE_URL,
    subtitle: (row) => stageLabel(row.stage),
  },
  {
    key: "permit",
    title: "Permits & Projects",
    canView: ({ functionalRole }) => canViewPermitsProjects(functionalRole),
    itemHref: (row) => `/permits-projects/${row.item_id}`,
    viewAllHref: PERMITS_DUE_URL,
    subtitle: (row) => permitStageLabel(row.stage),
  },
];
