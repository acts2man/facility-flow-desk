import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  CORRECTION_NEEDED_LABEL,
  DEFAULT_DONE_WHEN,
  FIXER_CAN_SEE_REPORT_WARNING,
  NAMES_IN_TEXT_HINT,
  SUBMIT_THANKS_TITLE,
  correctionPrefill,
  fixerRiskWarning,
  neutralAttachmentName,
  neutralUploadFileName,
  copyAttachmentsForCorrection,
  confirmCorrection,
  decideNotAnError,
  isAlreadyDecidedError,
  isCorrectionNeededTask,
  routingReasonMessage,
  notifyFixerOfCorrection,
} from "@/lib/possibleCorrection";
import { errorFoundByMonth, errorFoundByPerson } from "@/lib/taskErrorFound";

const read = (rel) => fs.readFileSync(path.resolve(__dirname, "../../", rel), "utf8");
const tasksSrc = read("pages/Tasks.jsx");

// ── Reporter-neutral wording ────────────────────────────────────────────────
describe("reporter-neutral wording", () => {
  it("the submit toast is the same thank-you whatever happens", () => {
    expect(SUBMIT_THANKS_TITLE).toBe("Thank you for submitting this. We will review it.");
    // The report-submit toast uses it, and no other submit toast text remains.
    expect(tasksSrc).toContain("toast({ title: SUBMIT_THANKS_TITLE, description: routingReasonMessage(res.reason) || undefined });");
    expect(tasksSrc).not.toContain("Possible correction sent to Operations");
    expect(tasksSrc).not.toContain("Possible correction saved — nobody notified");
    expect(tasksSrc).not.toContain("Possible correction sent to the platform owner");
  });

  it("the only extra line is the reporter-is-the-only-Operations-holder case", () => {
    expect(routingReasonMessage("requester")).toBe(
      "You hold the operations role, so this went to the platform owner for review.",
    );
    expect(routingReasonMessage("unassigned")).toBeNull();
    expect(routingReasonMessage(null)).toBeNull();
  });

  it("no 'reporter is notified / told' wording is left on the Tasks page", () => {
    for (const phrase of ["The reporter has been notified", "The reporter is notified", "the reporter is told"]) {
      expect(tasksSrc).not.toContain(phrase);
    }
  });

  it("nothing closes a report with an alert to the reporter any more", () => {
    expect(tasksSrc).not.toMatch(/alertType: TASK_ALERT_TYPES\.ERROR_CLOSED/);
    const alerts = read("lib/taskAlerts.js");
    const emails = read("lib/taskAlertEmails.js");
    expect(alerts).not.toContain("as corrected");
    expect(emails).not.toContain("as corrected");
    // The ERROR_REPORTED email to Operations no longer carries a Corrected line.
    expect(emails).not.toContain("Corrected: ");
  });

  it("hides Corrected / Not corrected, the Corrected? box and 'confirmed by' from the reporter", () => {
    expect(tasksSrc).not.toContain('{task.error_corrected ? "Corrected" : "Not corrected"}');
    expect(tasksSrc).not.toMatch(/Corrected\?\s*<\/label>/);
    expect(tasksSrc).not.toContain("error_corrected");
    // "confirmed by X" renders only with showOutcome (Operations).
    expect(tasksSrc).toContain("showOutcome && madeBy.confirmed ? ` · confirmed by ${madeBy.confirmedBy}`");
  });

  it("the report's timeline line reads the same for both outcomes, and the outcome line stays Operations-only", () => {
    expect(tasksSrc).toContain("eventLine(e, nameFor, { showCorrected: mayCloseErrors })");
    expect(tasksSrc).toMatch(/!mayCloseErrors && e\.event === "edited" && isErrorReviewEventDetail\(e\.detail\)/);
  });
});

// ── Cards hidden from non-Operations ────────────────────────────────────────
describe("Operations-only cards", () => {
  it("the month table and the Corrections by person card render only for canCloseErrorFound", () => {
    expect(tasksSrc).toContain("{mayCloseErrors && <ErrorsByMonth tasks={tasks} />}");
    expect(tasksSrc).toContain("{mayCloseErrors && <CorrectionsByPerson tasks={tasks} nameFor={nameFor} />}");
    // …and the prop is threaded from the page's own gate, defaulting to false.
    expect(tasksSrc).toContain("mayCloseErrors={mayCloseErrors}\n          />");
    expect(tasksSrc).toMatch(/onShowSnoozedChange, mayCloseErrors = false \}\) \{/);
  });

  it("the Confirmed-error dialog is only mounted for Operations", () => {
    expect(tasksSrc).toMatch(/\{mayCloseErrors && correctionReport && \(\s*<ConfirmCorrectionDialog/);
  });

  it("the correction task's label links nowhere", () => {
    const m = /function CorrectionNeededChip\(\{ task \}\) \{[\s\S]*?\n\}\n/.exec(tasksSrc);
    expect(m).toBeTruthy();
    expect(m[0]).not.toMatch(/<Link|href=|navigate|Report/);
    expect(isCorrectionNeededTask({ source_entity_type: "error_found_report" })).toBe(true);
    expect(isCorrectionNeededTask({ source_entity_type: "billing_profile" })).toBe(false);
  });
});

// ── Prefill ─────────────────────────────────────────────────────────────────
describe("correctionPrefill", () => {
  const report = {
    title: "Payment posted to the wrong invoice",
    error_what_wrong: "Check 1042 went on the August invoice.",
    error_what_affected: "The resident's statement.",
    assigned_to: "reporter-uuid-123",
    error_made_by: "maker-uuid-456",
  };

  it("uses only the report's own wording and the neutral default for Done when", () => {
    const p = correctionPrefill(report);
    expect(p.title).toBe("Correction needed: Payment posted to the wrong invoice");
    expect(p.description).toBe(
      "What was wrong: Check 1042 went on the August invoice.\nWhat it affected: The resident's statement.",
    );
    expect(p.acceptance).toBe(DEFAULT_DONE_WHEN);
  });

  it("never carries the reporter or the person who made the error", () => {
    const p = JSON.stringify(correctionPrefill(report));
    expect(p).not.toContain("reporter-uuid-123");
    expect(p).not.toContain("maker-uuid-456");
    expect(p.toLowerCase()).not.toContain("reported by");
    expect(p.toLowerCase()).not.toContain("made by");
  });

  it("survives a report with no text", () => {
    expect(correctionPrefill({}).title).toBe(CORRECTION_NEEDED_LABEL);
  });

  it("the dialog hint says names typed into the report are not removed", () => {
    expect(NAMES_IN_TEXT_HINT).toMatch(/Names typed into the report text are not removed/);
    const dlg = read("components/tasks/ConfirmCorrectionDialog.jsx");
    expect(dlg).toContain("{NAMES_IN_TEXT_HINT}");
  });
});

// ── Warning rule ────────────────────────────────────────────────────────────
describe("fixerRiskWarning (warn, never refuse)", () => {
  const base = { fixerId: "f", reporterId: "r", fixerRoles: ["caregiver"], fixerPlatformRole: "user" };

  it("warns when the fixer is the reporter", () => {
    expect(fixerRiskWarning({ ...base, fixerId: "r" })).toBe(FIXER_CAN_SEE_REPORT_WARNING);
  });

  it.each(["executive_director", "app_manager", "home_director"])("warns for the %s role (primary or additional)", (role) => {
    expect(fixerRiskWarning({ ...base, fixerRoles: [role] })).toBe(FIXER_CAN_SEE_REPORT_WARNING);
    expect(fixerRiskWarning({ ...base, fixerRoles: ["accounting_manager", ` ${role.toUpperCase()} `] })).toBe(FIXER_CAN_SEE_REPORT_WARNING);
  });

  it("warns for a platform admin", () => {
    expect(fixerRiskWarning({ ...base, fixerPlatformRole: "admin" })).toBe(FIXER_CAN_SEE_REPORT_WARNING);
  });

  it("does not warn for an ordinary fixer, or before one is picked", () => {
    expect(fixerRiskWarning(base)).toBeNull();
    expect(fixerRiskWarning({ ...base, fixerId: null })).toBeNull();
  });

  it("says exactly the owner's sentence", () => {
    expect(FIXER_CAN_SEE_REPORT_WARNING).toBe("This person can see the original report, including who submitted it.");
  });

  it("the dialog shows it without blocking Confirm", () => {
    const dlg = read("components/tasks/ConfirmCorrectionDialog.jsx");
    expect(dlg).toContain("fixerRiskWarning(");
    expect(dlg).toContain('data-testid="correction-fixer-warning"');
    expect(dlg).toMatch(/const ready = title\.trim\(\) && doneWhen\.trim\(\) && fixerId && dueDate;/);
  });
});

// ── Attachments ─────────────────────────────────────────────────────────────
describe("attachment copies", () => {
  it("names are neutral and keep only a clean extension", () => {
    expect(neutralAttachmentName(1, "Smith, Jane - check.PNG")).toBe("Attachment 1.png");
    expect(neutralAttachmentName(2, "scan")).toBe("Attachment 2");
    expect(neutralUploadFileName(3, "https://x/a/b/report.pdf")).toBe("attachment-3.pdf");
  });

  it("copies each ticked file into ONE new folder under neutral names, passing only the copies", async () => {
    const uploads = [];
    const res = await copyAttachmentsForCorrection({
      selected: [
        { name: "Jane Smith check.png", url: "https://h/storage/v1/object/public/care-home-files/orig/1-Jane_Smith_check.png", uploaded_by: "jane@x.com" },
        { name: "notes.pdf", url: "https://h/storage/v1/object/public/care-home-files/orig/2-notes.pdf" },
      ],
      fetchBlob: async () => new Blob(["x"], { type: "image/png" }),
      makeFile: (blob, fileName) => ({ blob, name: fileName }),
      newFolderId: () => "11111111-2222-3333-4444-555555555555",
      upload: async (file, params) => {
        uploads.push({ name: file.name, params });
        return { success: true, file_url: `https://h/storage/v1/object/public/care-home-files/${params.primary_entity_id}/9-${file.name}` };
      },
    });
    expect(uploads.map((u) => u.name)).toEqual(["attachment-1.png", "attachment-2.pdf"]);
    expect(new Set(uploads.map((u) => u.params.primary_entity_id))).toEqual(new Set(["11111111-2222-3333-4444-555555555555"]));
    expect(res).toEqual([
      { name: "Attachment 1.png", url: "https://h/storage/v1/object/public/care-home-files/11111111-2222-3333-4444-555555555555/9-attachment-1.png" },
      { name: "Attachment 2.pdf", url: "https://h/storage/v1/object/public/care-home-files/11111111-2222-3333-4444-555555555555/9-attachment-2.pdf" },
    ]);
    const out = JSON.stringify(res);
    expect(out).not.toContain("Jane");
    expect(out).not.toContain("orig/");
    expect(out).not.toContain("uploaded_by");
  });

  it("copies nothing when nothing is ticked", async () => {
    const upload = vi.fn();
    expect(await copyAttachmentsForCorrection({ selected: [], fetchBlob: vi.fn(), upload, newFolderId: () => "x" })).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
  });

  it("a failed copy throws, so no task is created with a missing file", async () => {
    await expect(
      copyAttachmentsForCorrection({
        selected: [{ name: "a.png", url: "https://h/a.png" }],
        fetchBlob: async () => new Blob(["x"]),
        makeFile: (b, n) => ({ name: n }),
        newFolderId: () => "x",
        upload: async () => ({ success: false, error: "disk full" }),
      }),
    ).rejects.toThrow(/Attachment 1 could not be copied/);
  });

  it("every report file starts UNTICKED in the dialog", () => {
    const dlg = read("components/tasks/ConfirmCorrectionDialog.jsx");
    expect(dlg).toContain("const [ticked, setTicked] = useState({});");
    expect(dlg).toContain("checked={!!ticked[i]}");
  });

  it("confirmCorrection passes only name + url, never uploaded_by, and maps already_decided", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: "new-task-id", error: null });
    const r = await confirmCorrection({ rpc }, {
      reportId: "rep", title: "T", description: "", doneWhen: "D", fixerId: "f", dueDate: "2026-11-20", priority: "high",
      attachments: [{ name: "Attachment 1.png", url: "u", uploaded_by: "someone@x.com", uploaded_at: "t" }],
    });
    expect(r).toEqual({ ok: true, id: "new-task-id" });
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe("confirm_possible_correction");
    expect(args.p_attachments).toEqual([{ name: "Attachment 1.png", url: "u" }]);
    expect(JSON.stringify(args)).not.toContain("uploaded_by");
    expect(Object.keys(args)).not.toContain("p_uploaded_by");

    const decided = { rpc: vi.fn().mockResolvedValue({ data: null, error: { message: "x", hint: "already_decided" } }) };
    expect(await confirmCorrection(decided, { reportId: "r", title: "T", doneWhen: "D", fixerId: "f", dueDate: "d" })).toEqual({ ok: false, alreadyDecided: true });
    expect(await decideNotAnError(decided, { reportId: "r" })).toEqual({ ok: false, alreadyDecided: true });
    expect(isAlreadyDecidedError({ message: "This possible correction is already closed, or it was not found." })).toBe(true);
    expect(isAlreadyDecidedError({ message: "boom" })).toBe(false);
  });

  it("Not an error creates nothing", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    expect(await decideNotAnError({ rpc }, { reportId: "r" })).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0]).toBe("decide_not_an_error");
  });
});

// ── The fixer's alert + email ───────────────────────────────────────────────
describe("notifyFixerOfCorrection", () => {
  const REPORT_ID = "aaaaaaaa-0000-4000-8000-000000000001";
  const NEW_ID = "bbbbbbbb-0000-4000-8000-000000000002";
  const fake = ({ emailFails = false, alertFails = false } = {}) => {
    const log = { alerts: [], emails: [] };
    const base44 = {
      entities: {
        SystemAlert: {
          filter: async () => [],
          create: async (row) => {
            if (alertFails) throw new Error("alert down");
            log.alerts.push(row);
            return { id: "alert-1", ...row };
          },
        },
        User: { filter: async () => [{ id: "fixer", email: "fixer@example.com", first_name: "Fix" }] },
        CommunicationThread: { filter: async () => [], create: async (row) => ({ id: "thr", ...row }) },
      },
      functions: {
        invoke: async (name, body) => {
          if (emailFails) throw new Error("email down");
          log.emails.push({ name, body });
          return {};
        },
      },
    };
    return { base44, log };
  };
  const args = {
    correctionTaskId: NEW_ID,
    title: "Correction needed: Payment posted to the wrong invoice",
    doneWhen: DEFAULT_DONE_WHEN,
    dueDate: "2026-11-20",
    fixerId: "fixer",
    actorName: "Olivia Operations",
  };

  it("points the alert row and the email ONLY at the new correction task", async () => {
    const { base44, log } = fake();
    const r = await notifyFixerOfCorrection(base44, args);
    expect(r).toEqual({ ok: true });
    expect(log.alerts).toHaveLength(1);
    const a = log.alerts[0];
    expect(a.alert_type).toBe("task_assigned");
    expect(a.assigned_to_user_id).toBe("fixer");
    expect(a.source_entity_id).toBe(NEW_ID);
    expect(a.source_entity_type).toBe("task");
    expect(a.action_url).toBe(`/tasks?task=${NEW_ID}`);
    expect(a.context_key).toContain(NEW_ID);

    expect(log.emails).toHaveLength(1);
    const { body } = log.emails[0];
    expect(body.to_email).toBe("fixer@example.com");
    expect(body.text).toContain(`https://sacseniorcarecrm.com/tasks?task=${NEW_ID}`);
    expect(body.conversation_id === "thr" || body.thread_id === "thr").toBe(true);

    // Nothing anywhere mentions the report.
    const everything = JSON.stringify({ a, body });
    expect(everything).not.toContain(REPORT_ID);
    expect(everything).not.toContain("error_found");
    expect(everything).not.toContain("error_found_report");
  });

  it("contains no reporter name, report link or outcome", async () => {
    const { base44, log } = fake();
    await notifyFixerOfCorrection(base44, args);
    const text = (JSON.stringify(log.alerts) + JSON.stringify(log.emails)).toLowerCase();
    for (const bad of ["reporter", "reported by", "submitted by", "confirmed error", "not an error", "outcome", "possible correction", "made by"]) {
      expect(text).not.toContain(bad);
    }
    // The email says only that there is a new task; who assigned it and the text are in the CRM.
    expect(log.emails[0].body.subject).toBe("You have 1 new task. Open the CRM.");
    expect(log.emails[0].body.text).not.toMatch(/Olivia|Done when/);
  });

  it("builds the alert only from the new task's own fields (the helper never takes a report)", () => {
    const src = read("lib/possibleCorrection.js");
    const fn = /export async function notifyFixerOfCorrection[\s\S]*?\n\}\n/.exec(src)[0];
    expect(fn).not.toMatch(/report/i);
  });

  it("returns ok:false (and never throws) when the email does not go out", async () => {
    const { base44, log } = fake({ emailFails: true });
    expect(await notifyFixerOfCorrection(base44, args)).toEqual({ ok: false });
    expect(log.alerts).toHaveLength(1); // the alert still stands
  });

  it("returns ok:false (and never throws) when the alert cannot be written", async () => {
    const { base44 } = fake({ alertFails: true });
    expect(await notifyFixerOfCorrection(base44, args)).toEqual({ ok: false });
  });

  it("the page tells the user when the notice did not go out, and the task still stands", () => {
    expect(tasksSrc).toContain("if (res && !res.notified) {");
    expect(tasksSrc).toContain('title: "Notification did not go out"');
    expect(tasksSrc).toContain("The task was created, but the fixer was not alerted or emailed.");
  });
});

// ── Counts ──────────────────────────────────────────────────────────────────
describe("errorFoundByPerson counts CONFIRMED errors only", () => {
  const T = (o) => ({ task_type: "error_found", status: "approved", created_at: "2026-11-05T18:00:00Z", ...o });
  const tasks = [
    T({ id: "1", error_review_outcome: "confirmed_error", error_made_by: "ann", error_type: "wrong_amount", error_correction_task_id: "c1" }),
    { id: "c1", task_type: "task", status: "approved" },
    T({ id: "2", error_review_outcome: "confirmed_error", error_made_by: "ann", error_type: "wrong_amount" }), // closed before tracking
    T({ id: "3", error_review_outcome: "confirmed_error", error_made_by: "bob" }),
    T({ id: "4", error_review_outcome: "not_an_error", error_made_by: "ann", error_type: "wrong_amount" }),
    T({ id: "5", status: "pending", error_made_by: "ann", error_type: "other" }), // needs review
    T({ id: "6", status: "cancelled", error_review_outcome: "confirmed_error", error_made_by: "ann" }),
    T({ id: "7", error_review_outcome: "confirmed_error" }), // nobody specified
    { id: "t", task_type: "task", status: "approved", error_made_by: "ann" },
  ];

  it("ignores not-an-error, needs-review, cancelled and non-error rows", () => {
    const r = errorFoundByPerson(tasks);
    expect(r.confirmed).toBe(4);
    const ann = r.people.find((p) => p.personId === "ann");
    expect(ann).toEqual({ personId: "ann", confirmed: 2, beforeTracking: 1, byType: { wrong_amount: 2 } });
    expect(r.people.find((p) => p.personId === "bob")).toEqual({ personId: "bob", confirmed: 1, beforeTracking: 1, byType: { not_set: 1 } });
    expect(r.people.find((p) => p.personId === null).confirmed).toBe(1);
    expect(r.byType).toEqual({ wrong_amount: 2, not_set: 2 });
    expect(r.people[0].personId).toBe("ann"); // most first
  });

  it("the two confirmed reports closed before tracking count as Confirmed, not Fixed or Needs review", () => {
    const rows = errorFoundByMonth([
      T({ id: "fe00f65b", error_review_outcome: "confirmed_error" }),
      T({ id: "3977c26d", error_review_outcome: "confirmed_error" }),
    ]);
    expect(rows[0]).toMatchObject({ confirmed: 2, fixed: 0, inProgress: 0, beforeTracking: 2, needsReview: 0 });
  });

  it("Fixed + Fix in progress + closed-before-tracking always equals Confirmed", () => {
    const kinds = [
      { status: "approved", error_review_outcome: "confirmed_error" }, // before tracking
      { status: "pending", error_review_outcome: "confirmed_error" }, // confirmed, still open
      { status: "approved", error_review_outcome: "confirmed_error", error_correction_task_id: "ok" }, // fixed
      { status: "approved", error_review_outcome: "confirmed_error", error_correction_task_id: "open" }, // in progress
      { status: "approved", error_review_outcome: "confirmed_error", error_correction_task_id: "missing" }, // task not visible
      { status: "approved", error_review_outcome: "not_an_error" },
      { status: "pending" },
    ];
    // Deterministic pseudo-random mixes across several months.
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let round = 0; round < 40; round += 1) {
      const rows = [
        { id: "ok", task_type: "task", status: "approved" },
        { id: "open", task_type: "task", status: "pending" },
      ];
      const n = 1 + Math.floor(rnd() * 15);
      for (let i = 0; i < n; i += 1) {
        const k = kinds[Math.floor(rnd() * kinds.length)];
        rows.push(T({ id: `r${round}-${i}`, ...k, created_at: `2026-${String(8 + Math.floor(rnd() * 4)).padStart(2, "0")}-10T18:00:00Z` }));
      }
      for (const m of errorFoundByMonth(rows)) {
        expect(m.fixed + m.inProgress + m.beforeTracking).toBe(m.confirmed);
        expect(m.confirmed + m.notAnError + m.needsReview).toBe(m.reported);
      }
    }
  });
});
