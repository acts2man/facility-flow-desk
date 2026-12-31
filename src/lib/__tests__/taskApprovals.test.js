import { describe, it, expect } from "vitest";
import {
  TASK_TYPE_APPROVAL,
  APPROVAL_CATEGORIES,
  APPROVAL_CATEGORY_GROUPS,
  APPROVAL_RECURRENCES,
  AMOUNT_OPTIONAL_CATEGORIES,
  DEFAULT_RECURRENCE,
  approvalCategoryLabel,
  recurrenceSuffix,
  recurrenceLabel,
  approvalAmountRequired,
  isApprovalRequest,
  parseApprovalAmount,
  formatApprovalAmount,
  approvalFormValid,
  approvalAgeDays,
  execApprovers,
  approverOptions,
  NAMED_APPROVER_ROLES,
  approvalRecipients,
  canCloseFromAssigneeSeat,
} from "@/lib/taskApprovals";
import { canActOnApproval, canDecideApproval } from "@/lib/permissions";

// Executive Approval flow — the pure half (no React, no data layer).
//
// The impure half (claimApprovalDecision) is a conditional UPDATE against
// Supabase and is covered by the manual race test in the PR checklist, not here.

describe("APPROVAL_CATEGORIES — the twenty allowed categories", () => {
  it("matches the task_approval_category_check constraint exactly", () => {
    // If this list changes, the CHECK on public.task must change with it or a
    // save fails at the database. Order is display order.
    expect(APPROVAL_CATEGORIES.map((c) => c.value)).toEqual([
      "payment_plan",
      "write_off",
      "fee_waiver",
      "refund",
      "ap_disbursement",
      "rate_exception",
      "subscription",
      "software",
      "equipment",
      "supplies",
      "vendor_contract",
      "repair",
      "marketing",
      "travel",
      "reimbursement",
      "hiring",
      "contractor_rate",
      "bonus",
      "holiday_pay",
      "policy_exception",
      "other",
    ]);
  });

  it("is exactly the flattening of the grouped list the form renders", () => {
    // The form reads the GROUPS and the constraint check reads the FLAT list.
    // If those two ever diverge, an option the user can pick stops being an
    // option the database accepts.
    expect(APPROVAL_CATEGORIES).toEqual(
      APPROVAL_CATEGORY_GROUPS.flatMap((g) => g.items),
    );
    expect(APPROVAL_CATEGORY_GROUPS.map((g) => g.group)).toEqual([
      "Finance",
      "Purchasing",
      "People",
      "Other",
    ]);
  });

  it("has no duplicate values across groups", () => {
    const values = APPROVAL_CATEGORIES.map((c) => c.value);
    expect(new Set(values).size).toBe(values.length);
  });

  it("gives every category a friendly label", () => {
    expect(approvalCategoryLabel("payment_plan")).toBe("Payment plan");
    expect(approvalCategoryLabel("write_off")).toBe("Write-off");
    expect(approvalCategoryLabel("ap_disbursement")).toBe("AP disbursement");
    expect(approvalCategoryLabel("rate_exception")).toBe("Rate exception");
    expect(approvalCategoryLabel("subscription")).toBe("Subscription / membership");
    expect(approvalCategoryLabel("contractor_rate")).toBe("Contractor pay rate change");
    expect(approvalCategoryLabel("policy_exception")).toBe("Policy exception");
  });

  it("falls back to an em dash when there is no category", () => {
    expect(approvalCategoryLabel(null)).toBe("—");
    expect(approvalCategoryLabel("")).toBe("—");
  });
});

describe("recurrence — how often the approved cost repeats", () => {
  it("offers exactly the four values the column allows", () => {
    expect(APPROVAL_RECURRENCES.map((r) => r.value)).toEqual([
      "one_time",
      "monthly",
      "quarterly",
      "annual",
    ]);
    expect(DEFAULT_RECURRENCE).toBe("one_time");
  });

  it("suffixes a repeating cost with its period", () => {
    expect(recurrenceSuffix("monthly")).toBe(" / month");
    expect(recurrenceSuffix("quarterly")).toBe(" / quarter");
    expect(recurrenceSuffix("annual")).toBe(" / year");
  });

  it("returns '' for one-time, null and anything unrecognised", () => {
    // Callers append this unconditionally, so the common case MUST be empty
    // rather than something like " / once".
    expect(recurrenceSuffix("one_time")).toBe("");
    expect(recurrenceSuffix(null)).toBe("");
    expect(recurrenceSuffix(undefined)).toBe("");
    expect(recurrenceSuffix("")).toBe("");
    expect(recurrenceSuffix("weekly")).toBe("");
  });

  it("labels a null recurrence as One-time — legacy rows predate the column", () => {
    expect(recurrenceLabel(null)).toBe("One-time");
    expect(recurrenceLabel(undefined)).toBe("One-time");
    expect(recurrenceLabel("weekly")).toBe("One-time");
    expect(recurrenceLabel("one_time")).toBe("One-time");
    expect(recurrenceLabel("monthly")).toBe("Monthly");
    expect(recurrenceLabel("annual")).toBe("Annual");
  });
});

describe("approvalAmountRequired — two categories often have no dollar figure", () => {
  it("is FALSE only for policy_exception and other", () => {
    expect(AMOUNT_OPTIONAL_CATEGORIES).toEqual(["policy_exception", "other"]);
    expect(approvalAmountRequired("policy_exception")).toBe(false);
    expect(approvalAmountRequired("other")).toBe(false);
  });

  it("is TRUE for every spend category", () => {
    for (const c of APPROVAL_CATEGORIES) {
      const expected = !AMOUNT_OPTIONAL_CATEGORIES.includes(c.value);
      expect(approvalAmountRequired(c.value)).toBe(expected);
    }
    expect(approvalAmountRequired("refund")).toBe(true);
    expect(approvalAmountRequired("subscription")).toBe(true);
  });

  it("is TRUE for an empty category — the field starts out marked required", () => {
    expect(approvalAmountRequired("")).toBe(true);
    expect(approvalAmountRequired(null)).toBe(true);
    expect(approvalAmountRequired(undefined)).toBe(true);
  });
});

describe("isApprovalRequest", () => {
  it("is true ONLY for task_type = 'approval_request'", () => {
    expect(isApprovalRequest({ task_type: TASK_TYPE_APPROVAL })).toBe(true);
    expect(isApprovalRequest({ task_type: null })).toBe(false);
    expect(isApprovalRequest({ task_type: "Licensing: annual" })).toBe(false);
    expect(isApprovalRequest(null)).toBe(false);
  });
});

describe("parseApprovalAmount", () => {
  it("accepts plain numbers and numeric strings", () => {
    expect(parseApprovalAmount(1250)).toBe(1250);
    expect(parseApprovalAmount("1250.75")).toBe(1250.75);
  });

  it("tolerates typed dollar signs, commas and spaces", () => {
    expect(parseApprovalAmount("$1,250.00")).toBe(1250);
    expect(parseApprovalAmount("  2500 ")).toBe(2500);
  });

  it("REJECTS zero, negatives and non-numbers — nothing to approve", () => {
    expect(parseApprovalAmount(0)).toBeNull();
    expect(parseApprovalAmount("-40")).toBeNull();
    expect(parseApprovalAmount("abc")).toBeNull();
    expect(parseApprovalAmount("")).toBeNull();
    expect(parseApprovalAmount(null)).toBeNull();
    expect(parseApprovalAmount(undefined)).toBeNull();
  });
});

describe("formatApprovalAmount with a recurrence", () => {
  it("appends the period to a repeating amount", () => {
    expect(formatApprovalAmount(98, "annual")).toBe("$98.00 / year");
    expect(formatApprovalAmount(1250.5, "monthly")).toBe("$1,250.50 / month");
    expect(formatApprovalAmount(300, "quarterly")).toBe("$300.00 / quarter");
  });

  it("leaves a one-time amount exactly as the single-argument form renders it", () => {
    expect(formatApprovalAmount(98, "one_time")).toBe(formatApprovalAmount(98));
    expect(formatApprovalAmount(98, null)).toBe("$98.00");
    expect(formatApprovalAmount(98, undefined)).toBe("$98.00");
  });

  it("does NOT suffix the em dash — '— / year' says nothing about a request with no figure", () => {
    expect(formatApprovalAmount(null, "annual")).toBe("—");
    expect(formatApprovalAmount("", "monthly")).toBe("—");
    expect(formatApprovalAmount(undefined, "monthly")).toBe("—");
    expect(formatApprovalAmount("abc", "annual")).toBe("—");
  });
});

describe("formatApprovalAmount", () => {
  it("renders USD", () => {
    expect(formatApprovalAmount(1250)).toBe("$1,250.00");
    expect(formatApprovalAmount("980.5")).toBe("$980.50");
  });

  it("falls back to an em dash when there is no amount", () => {
    expect(formatApprovalAmount(null)).toBe("—");
    expect(formatApprovalAmount("nope")).toBe("—");
  });
});

describe("approvalFormValid — amount-optional categories", () => {
  it("passes with a blank amount on policy_exception / other", () => {
    expect(approvalFormValid({ approval_category: "policy_exception", approval_amount: "" })).toBe(true);
    expect(approvalFormValid({ approval_category: "other", approval_amount: "" })).toBe(true);
    expect(approvalFormValid({ approval_category: "other", approval_amount: null })).toBe(true);
    expect(approvalFormValid({ approval_category: "other", approval_amount: "   " })).toBe(true);
    expect(approvalFormValid({ approval_category: "other" })).toBe(true);
  });

  it("still accepts a usable amount on those categories", () => {
    expect(approvalFormValid({ approval_category: "other", approval_amount: "40" })).toBe(true);
  });

  it("REJECTS a typed-but-unparseable amount even where the amount is optional", () => {
    // A half-finished "12x" is a mistake to surface, not something to silently
    // drop and save as null.
    expect(approvalFormValid({ approval_category: "other", approval_amount: "12x" })).toBe(false);
    expect(approvalFormValid({ approval_category: "policy_exception", approval_amount: "0" })).toBe(false);
    expect(approvalFormValid({ approval_category: "other", approval_amount: "-5" })).toBe(false);
  });

  it("still REQUIRES an amount on every spend category", () => {
    expect(approvalFormValid({ approval_category: "subscription", approval_amount: "" })).toBe(false);
    expect(approvalFormValid({ approval_category: "travel", approval_amount: "" })).toBe(false);
    expect(approvalFormValid({ approval_category: "travel", approval_amount: "800" })).toBe(true);
  });

  it("REQUIRES a category no matter what — a blank one is never amount-optional", () => {
    expect(approvalFormValid({ approval_category: "", approval_amount: "" })).toBe(false);
    expect(approvalFormValid({ approval_category: "", approval_amount: "500" })).toBe(false);
  });

  it("never requires a recurrence or a named approver", () => {
    expect(
      approvalFormValid({
        approval_category: "software",
        approval_amount: "120",
        approval_recurrence: "",
        requested_approver_id: "",
      }),
    ).toBe(true);
  });
});

describe("approvalFormValid — category AND amount are both required", () => {
  it("passes with both", () => {
    expect(approvalFormValid({ approval_category: "refund", approval_amount: "500" })).toBe(true);
  });

  it("fails with no category", () => {
    expect(approvalFormValid({ approval_category: "", approval_amount: "500" })).toBe(false);
  });

  it("fails with no amount", () => {
    expect(approvalFormValid({ approval_category: "refund", approval_amount: "" })).toBe(false);
  });

  it("fails with an unusable amount", () => {
    expect(approvalFormValid({ approval_category: "refund", approval_amount: "0" })).toBe(false);
  });

  it("does NOT look at assignee or reviewer — an approval request has neither", () => {
    expect(
      approvalFormValid({
        approval_category: "write_off",
        approval_amount: "75",
        assigned_to: "",
        reviewer_id: "",
      }),
    ).toBe(true);
  });
});

describe("approvalAgeDays", () => {
  const NOW = Date.parse("2026-08-26T17:00:00Z");

  it("counts whole days since created_at", () => {
    expect(approvalAgeDays({ created_at: "2026-08-26T09:00:00Z" }, NOW)).toBe(0);
    expect(approvalAgeDays({ created_at: "2026-08-23T09:00:00Z" }, NOW)).toBe(3);
  });

  it("never goes negative on a clock skew", () => {
    expect(approvalAgeDays({ created_at: "2026-08-27T09:00:00Z" }, NOW)).toBe(0);
  });

  it("returns null when created_at is missing or unparseable", () => {
    expect(approvalAgeDays({}, NOW)).toBeNull();
    expect(approvalAgeDays({ created_at: "not a date" }, NOW)).toBeNull();
  });
});

// The two tiers share a fixture: same people, same live role join, different
// answers. u_am is the BUILDER account (app_manager, a SYSTEM_ROLE) and u_hd is
// a home director — the one role that is nameable but not routable.
const TIER_USERS = [
  { id: "u_ed", email: "ED@example.com" },
  { id: "u_am", email: "am@example.com" },
  { id: "u_hd", email: "hd@example.com" },
  { id: "u_acct", email: "acct@example.com" },
  { id: "u_care", email: "care@example.com" },
  { id: "u_norole", email: "norole@example.com" },
];
const TIER_ROLES = {
  u_ed: "executive_director",
  u_am: "app_manager",
  u_hd: "home_director",
  u_acct: "accounting_manager",
  u_care: "caregiver",
  u_norole: null,
};
const tierRoleFor = (u) => TIER_ROLES[u.id];

describe("execApprovers — the ROUTING tier, resolved from functional roles", () => {
  it("keeps executive_director ONLY", () => {
    expect(execApprovers(TIER_USERS, tierRoleFor).map((u) => u.id)).toEqual(["u_ed"]);
  });

  it("NEVER returns the app_manager builder account", () => {
    // app_manager is in SYSTEM_ROLES (src/lib/userVisibility.js) — infrastructure,
    // not an operator. It must not be alerted on every untargeted request.
    expect(execApprovers(TIER_USERS, tierRoleFor).some((u) => u.id === "u_am")).toBe(false);
  });

  it("EXCLUDES home_director — nameable, but never a default recipient", () => {
    expect(execApprovers(TIER_USERS, tierRoleFor).some((u) => u.id === "u_hd")).toBe(false);
  });

  it("EXCLUDES a user with no functional_assignment row", () => {
    // Deliberately the opposite of isAssignable's fail-open: approval authority
    // must be positively proven, never inherited from an unknown role.
    expect(execApprovers(TIER_USERS, tierRoleFor).some((u) => u.id === "u_norole")).toBe(false);
  });

  it("normalises casing and stray whitespace on the role", () => {
    const messy = [{ id: "u_x", email: "x@example.com" }];
    expect(execApprovers(messy, () => "  Executive_Director ").map((u) => u.id)).toEqual(["u_x"]);
  });

  it("survives an empty / missing user list", () => {
    expect(execApprovers([], tierRoleFor)).toEqual([]);
    expect(execApprovers(null, tierRoleFor)).toEqual([]);
  });
});

describe("approverOptions — the PICKER tier (who may be NAMED)", () => {
  it("is exactly NAMED_APPROVER_ROLES", () => {
    expect(NAMED_APPROVER_ROLES).toEqual(["executive_director", "home_director"]);
  });

  it("RETURNS home_director, which execApprovers does not", () => {
    const picker = approverOptions(TIER_USERS, tierRoleFor).map((u) => u.id);
    const routing = execApprovers(TIER_USERS, tierRoleFor).map((u) => u.id);
    expect(picker).toEqual(["u_ed", "u_hd"]);
    expect(picker).toContain("u_hd");
    expect(routing).not.toContain("u_hd");
  });

  it("NEVER offers the app_manager builder account or it_department", () => {
    const systemUsers = [
      { id: "u_am", email: "am@example.com" },
      { id: "u_it", email: "it@example.com" },
    ];
    const roles = { u_am: "app_manager", u_it: "it_department" };
    expect(approverOptions(systemUsers, (u) => roles[u.id])).toEqual([]);
    expect(approverOptions(TIER_USERS, tierRoleFor).some((u) => u.id === "u_am")).toBe(false);
  });

  it("EXCLUDES every other role, and an unknown one", () => {
    const ids = approverOptions(TIER_USERS, tierRoleFor).map((u) => u.id);
    expect(ids).not.toContain("u_acct");
    expect(ids).not.toContain("u_care");
    expect(ids).not.toContain("u_norole");
  });

  it("normalises casing and stray whitespace, same as execApprovers", () => {
    const messy = [{ id: "u_x", email: "x@example.com" }];
    expect(approverOptions(messy, () => "  Home_Director ").map((u) => u.id)).toEqual(["u_x"]);
  });

  it("survives an empty / missing user list", () => {
    expect(approverOptions([], tierRoleFor)).toEqual([]);
    expect(approverOptions(null, tierRoleFor)).toEqual([]);
  });
});

describe("approvalRecipients — who is ALERTED when a request is raised", () => {
  // Two executive directors (the ROUTING tier), one home director (nameable but
  // NOT routable), the builder account, and a non-approver. `users` is the live
  // ACTIVE list, so a deactivated person is simply absent from it.
  const users = [
    { id: "u_ed", email: "ed@example.com" },
    { id: "u_ed2", email: "ed2@example.com" },
    { id: "u_hd", email: "hd@example.com" },
    { id: "u_am", email: "am@example.com" },
    { id: "u_acct", email: "acct@example.com" },
  ];
  const roles = {
    u_ed: "executive_director",
    u_ed2: "executive_director",
    u_hd: "home_director",
    u_am: "app_manager",
    u_acct: "accounting_manager",
  };
  const roleFor = (u) => roles[u.id];
  const ids = (r) => r.map((u) => u.id);

  it("fans out to the executive tier when no approver is named", () => {
    expect(
      ids(approvalRecipients({
        users, roleFor, requestedApproverId: null, requesterId: "u_acct",
      })),
    ).toEqual(["u_ed", "u_ed2"]);
  });

  it("NEVER alerts the app_manager builder account", () => {
    // The untargeted fan-out, the named path, and the stale-target FALLBACK all
    // resolve through lists app_manager is absent from. This is the whole point
    // of narrowing execApprovers — the builder must not be told about spend.
    const everyPath = [
      approvalRecipients({ users, roleFor, requestedApproverId: null, requesterId: "u_acct" }),
      approvalRecipients({ users, roleFor, requestedApproverId: "u_ed", requesterId: "u_acct" }),
      // named approver is the builder -> not a valid target -> tier fallback
      approvalRecipients({ users, roleFor, requestedApproverId: "u_am", requesterId: "u_acct" }),
      // named approver has since changed role -> tier fallback
      approvalRecipients({ users, roleFor, requestedApproverId: "u_acct", requesterId: "u_ed" }),
      // named approver has been deactivated (absent from the active list)
      approvalRecipients({ users, roleFor, requestedApproverId: "u_gone", requesterId: "u_acct" }),
    ];
    for (const recipients of everyPath) {
      expect(ids(recipients)).not.toContain("u_am");
    }
  });

  it("alerts ONLY the named approver", () => {
    expect(
      ids(approvalRecipients({
        users, roleFor, requestedApproverId: "u_ed2", requesterId: "u_acct",
      })),
    ).toEqual(["u_ed2"]);
  });

  it("honours a named HOME DIRECTOR — valid in the picker tier, not the routing tier", () => {
    // The validity check runs against approverOptions, so naming a home
    // director targets them rather than reading as stale and fanning out.
    expect(
      ids(approvalRecipients({
        users, roleFor, requestedApproverId: "u_hd", requesterId: "u_acct",
      })),
    ).toEqual(["u_hd"]);
  });

  it("FALLS BACK to the EXECUTIVE tier when the named approver is no longer nameable", () => {
    // Their role changed since the request named them. Alerting nobody would
    // strand the request; the executive tier still gets it — and only them.
    expect(
      ids(approvalRecipients({
        users, roleFor, requestedApproverId: "u_acct", requesterId: "u_ed",
      })),
    ).toEqual(["u_ed2"]);
  });

  it("FALLS BACK to the executive tier when the named approver has been deactivated", () => {
    // A deactivated user is absent from the active list entirely.
    expect(
      ids(approvalRecipients({
        users, roleFor, requestedApproverId: "u_gone", requesterId: "u_acct",
      })),
    ).toEqual(["u_ed", "u_ed2"]);
  });

  it("always filters the requester out — nobody is alerted about their own request", () => {
    expect(
      ids(approvalRecipients({
        users, roleFor, requestedApproverId: null, requesterId: "u_ed",
      })),
    ).toEqual(["u_ed2"]);
  });

  it("returns nobody when an approver names THEMSELVES — the caller says so", () => {
    // Not a fallback case: they ARE still a valid target, so it stands and the
    // requester filter then empties it. The page surfaces the zero-recipient
    // state rather than emailing someone their own request.
    expect(
      ids(approvalRecipients({
        users, roleFor, requestedApproverId: "u_ed", requesterId: "u_ed",
      })),
    ).toEqual([]);
  });

  it("returns nobody when no active user holds an executive role at all", () => {
    // Note the builder account is present and still yields nobody.
    expect(
      approvalRecipients({
        users: [
          { id: "u_acct", email: "acct@example.com" },
          { id: "u_am", email: "am@example.com" },
        ],
        roleFor,
        requestedApproverId: null,
        requesterId: "u_x",
      }),
    ).toEqual([]);
  });

  it("survives an empty / missing user list", () => {
    expect(approvalRecipients({ users: [], roleFor, requestedApproverId: null, requesterId: null })).toEqual([]);
    expect(approvalRecipients({ users: null, roleFor, requestedApproverId: "u_ed", requesterId: null })).toEqual([]);
  });
});

describe("canActOnApproval — who sees the Approvals tab and may decide", () => {
  it("INCLUDES the exec tier", () => {
    expect(canActOnApproval("executive_director")).toBe(true);
    expect(canActOnApproval("app_manager")).toBe(true);
  });

  it("EXCLUDES everyone else, including other full-access roles", () => {
    expect(canActOnApproval("accounting_manager")).toBe(false);
    expect(canActOnApproval("compliance_manager")).toBe(false);
    expect(canActOnApproval("home_director")).toBe(false);
    expect(canActOnApproval("caregiver")).toBe(false);
    expect(canActOnApproval(null)).toBe(false);
    expect(canActOnApproval(undefined)).toBe(false);
  });
});

describe("canDecideApproval — the general tier, plus a NAMED approver scoped to one request", () => {
  const targeted = { id: "t_1", requested_approver_id: "u_hd" };
  const other = { id: "t_2", requested_approver_id: "u_ed" };
  const untargeted = { id: "t_3", requested_approver_id: null };

  it("lets the GENERAL tier decide ANY request", () => {
    for (const role of ["executive_director", "app_manager"]) {
      for (const task of [targeted, other, untargeted]) {
        expect(canDecideApproval({ task, functionalRole: role, userId: "u_whoever" })).toBe(true);
      }
    }
  });

  it("lets a home_director decide the request NAMING THEM", () => {
    expect(
      canDecideApproval({ task: targeted, functionalRole: "home_director", userId: "u_hd" }),
    ).toBe(true);
  });

  it("does NOT let that same home_director decide a DIFFERENT request", () => {
    // The whole point of the scoping: being handed one approval is not
    // admission to the queue.
    expect(
      canDecideApproval({ task: other, functionalRole: "home_director", userId: "u_hd" }),
    ).toBe(false);
    expect(
      canDecideApproval({ task: untargeted, functionalRole: "home_director", userId: "u_hd" }),
    ).toBe(false);
  });

  it("does NOT let a role outside NAMED_APPROVER_ROLES decide even when named", () => {
    // A stale requested_approver_id (their role changed after being named)
    // confers nothing.
    expect(
      canDecideApproval({
        task: { id: "t_4", requested_approver_id: "u_acct" },
        functionalRole: "accounting_manager",
        userId: "u_acct",
      }),
    ).toBe(false);
  });

  it("does NOT match a null requested_approver_id against a null userId", () => {
    // Two pieces of missing data are not a named approver.
    expect(
      canDecideApproval({ task: untargeted, functionalRole: "home_director", userId: null }),
    ).toBe(false);
    expect(
      canDecideApproval({ task: { id: "t_5" }, functionalRole: "home_director", userId: undefined }),
    ).toBe(false);
  });

  it("survives a null task / null everything", () => {
    expect(canDecideApproval({ task: null, functionalRole: "home_director", userId: "u_hd" })).toBe(false);
    expect(canDecideApproval({ task: null, functionalRole: null, userId: null })).toBe(false);
    expect(canDecideApproval({})).toBe(false);
    expect(canDecideApproval()).toBe(false);
  });

  it("still admits the general tier when the task is null — role alone is enough", () => {
    expect(canDecideApproval({ task: null, functionalRole: "executive_director", userId: null })).toBe(true);
  });

  it("normalises casing and whitespace on the named approver's role", () => {
    expect(
      canDecideApproval({ task: targeted, functionalRole: "  Home_Director ", userId: "u_hd" }),
    ).toBe(true);
  });
});

describe("canCloseFromAssigneeSeat — an approval request can never be self-closed", () => {
  // THE security property of this feature, and its interaction with the task
  // coverage feature. An approval request has no reviewer, and submitMutation
  // treats "no reviewer" as *assignee self-closes* -> status 'approved'. If the
  // Submit / Mark done control were ever reachable on one, whoever clicked it
  // would forge the exec approval the flow exists to record.
  //
  // Coverage (src/lib/coverage.js) lets a designated backup act on someone
  // else's queue, which puts a SECOND person in the assignee seat. These cases
  // pin that the approval rule is evaluated FIRST, so it holds for both.
  const REQUESTER = "u_requester";
  const BACKUP = "u_backup";
  const STRANGER = "u_stranger";

  const approvalRequest = {
    id: "t_appr",
    task_type: "approval_request",
    status: "pending",
    assigned_to: REQUESTER,
    reviewer_id: null,
    approval_category: "write_off",
    approval_amount: 900,
  };
  // A legacy task with no reviewer — the row shape that DOES legitimately
  // self-close, proving these cases fail for the right reason.
  const legacyNoReviewer = {
    id: "t_legacy",
    task_type: null,
    status: "pending",
    assigned_to: REQUESTER,
    reviewer_id: null,
  };
  const covering = new Set([REQUESTER]);
  const noCoverage = new Set();

  it("BLOCKS the requester from closing their own approval request", () => {
    expect(
      canCloseFromAssigneeSeat({ task: approvalRequest, userId: REQUESTER, coveredIds: noCoverage }),
    ).toBe(false);
  });

  it("BLOCKS a covering user from closing an approval request — coverage must not reopen the hole", () => {
    expect(
      canCloseFromAssigneeSeat({ task: approvalRequest, userId: BACKUP, coveredIds: covering }),
    ).toBe(false);
  });

  it("BLOCKS a declined approval request too (status 'rework' is still not closable here)", () => {
    const declined = { ...approvalRequest, status: "rework", review_note: "no budget" };
    expect(
      canCloseFromAssigneeSeat({ task: declined, userId: REQUESTER, coveredIds: noCoverage }),
    ).toBe(false);
    expect(
      canCloseFromAssigneeSeat({ task: declined, userId: BACKUP, coveredIds: covering }),
    ).toBe(false);
  });

  it("still ALLOWS the assignee to self-close a legacy no-reviewer task", () => {
    // Proves the block above is about task_type, not about reviewer_id being null.
    expect(
      canCloseFromAssigneeSeat({ task: legacyNoReviewer, userId: REQUESTER, coveredIds: noCoverage }),
    ).toBe(true);
  });

  it("still ALLOWS a covering user to close an ordinary task — coverage is not broken", () => {
    expect(
      canCloseFromAssigneeSeat({ task: legacyNoReviewer, userId: BACKUP, coveredIds: covering }),
    ).toBe(true);
  });

  it("BLOCKS someone with neither the seat nor a coverage window", () => {
    expect(
      canCloseFromAssigneeSeat({ task: legacyNoReviewer, userId: STRANGER, coveredIds: noCoverage }),
    ).toBe(false);
  });

  it("BLOCKS a terminal task from either seat", () => {
    const done = { ...legacyNoReviewer, status: "approved" };
    expect(canCloseFromAssigneeSeat({ task: done, userId: REQUESTER, coveredIds: noCoverage })).toBe(false);
    expect(canCloseFromAssigneeSeat({ task: done, userId: BACKUP, coveredIds: covering })).toBe(false);
  });

  it("survives a missing task / missing coveredIds", () => {
    expect(canCloseFromAssigneeSeat({ task: null, userId: REQUESTER })).toBe(false);
    expect(
      canCloseFromAssigneeSeat({ task: legacyNoReviewer, userId: REQUESTER, coveredIds: undefined }),
    ).toBe(true);
  });
});
