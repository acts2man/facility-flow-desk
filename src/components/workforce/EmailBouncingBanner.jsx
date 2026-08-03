import React from "react";
import { MailWarning } from "lucide-react";
import { formatDateTimePT } from "@/lib/timezone";

// ============================================================================
// EmailBouncingBanner — "we are not reaching this person" on the staff profile.
//
// WHY THIS EXISTS: the CRM used to treat "Resend accepted the request" as "the
// caregiver got the email". timesheet_link.sent_at is stamped on ACCEPTANCE, not
// delivery, so a caregiver on Resend's suppression list showed eight sent links
// and zero submissions — and read, on every board, as someone ignoring their
// reminders. This banner is where a Home Director finds out the problem is the
// address, not the person.
//
// It renders ONLY when staff.email_bounced_at is set, which the resend-inbound
// webhook writes on a HARD bounce or a spam complaint (transient bounces and
// delivery delays never set it). Editing contact_email clears the flag through a
// database trigger, so the banner also documents its own fix — there is no
// separate "clear" action to hunt for.
//
// Amber, not red: DoNotRehireBanner owns red on this page, and this is a fixable
// data problem, not a permanent block on the person.
// ============================================================================
export default function EmailBouncingBanner({ staff }) {
  if (!staff?.email_bounced_at) return null;

  const complaint = staff.email_bounce_reason === "complaint";
  const headline = complaint
    ? "Email blocked — this address reported our mail as spam"
    : "Email bouncing — this address is rejecting our mail";

  return (
    <div
      role="alert"
      className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-700 dark:bg-amber-950/40"
    >
      <div className="flex items-start gap-3">
        <MailWarning className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
        <div className="min-w-0 space-y-1">
          <p className="font-semibold text-amber-800 dark:text-amber-200">{headline}</p>

          <p className="text-sm text-amber-800/90 dark:text-amber-200/90">
            Nothing sent to{" "}
            <span className="font-medium break-all">{staff.contact_email || "this address"}</span>{" "}
            is arriving — timesheet links, reminders and period summaries are all being
            skipped rather than sent into a void. This caregiver has not been ignoring
            their link; they never received one.
          </p>

          <p className="text-sm text-amber-800/90 dark:text-amber-200/90">
            {complaint ? "Blocked" : "Bouncing"} since{" "}
            <span className="font-medium">{formatDateTimePT(staff.email_bounced_at)}</span>
            {staff.email_bounce_count > 1 && (
              <> · {staff.email_bounce_count} failed deliveries since</>
            )}
            {staff.email_bounce_detail && (
              <> · <span className="font-mono text-xs break-all">{staff.email_bounce_detail}</span></>
            )}
          </p>

          <p className="text-sm font-medium text-amber-900 dark:text-amber-100">
            Fix: use <strong>Edit</strong> to put a working email address on this profile.
            Saving a different address clears this automatically and the next timesheet
            link will be sent.
          </p>
        </div>
      </div>
    </div>
  );
}
