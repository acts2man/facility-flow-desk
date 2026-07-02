import React from "react";
import { User, Users } from "lucide-react";

/**
 * Section heading for grouped follow-ups. Mirrors the AlertCenter owner-group
 * header (icon chip + label + count pill + colored underline) so grouped
 * follow-ups read consistently with the Alerts page, using neutral theme tokens
 * so it stays readable in light + dark mode.
 *
 * Personal ("Assigned to me") sections use a single-user glyph; role sections
 * use a group glyph. Role sections drawn from the user's BACKUP (additional)
 * roles get a muted "· backup coverage" suffix.
 *
 * @param {object} props
 * @param {string} props.label     section label (e.g. "Assigned to me" / "Accountant")
 * @param {number} props.count     number of follow-ups in the section
 * @param {boolean} [props.isBackup]  true for a backup-coverage (additional) role
 * @param {boolean} [props.isRole]    true for a role section (vs the personal one)
 */
export default function FollowUpSectionHeading({ label, count, isBackup = false, isRole = false }) {
  const Icon = isRole ? Users : User;
  return (
    <div
      className="flex items-center gap-2.5"
      style={{ paddingBottom: 8, marginBottom: 10, borderBottom: "2px solid hsl(var(--border))" }}
    >
      <span
        className="flex items-center justify-center flex-shrink-0 bg-muted text-muted-foreground"
        style={{ width: 26, height: 26, borderRadius: 7 }}
      >
        <Icon className="w-4 h-4" />
      </span>
      <span className="text-sm font-medium text-foreground">
        {label}
        {isBackup && <span className="text-muted-foreground font-normal"> · backup coverage</span>}
      </span>
      <span
        className="font-semibold leading-none bg-muted text-muted-foreground"
        style={{ borderRadius: 20, padding: "2px 9px", fontSize: 11 }}
      >
        {count}
      </span>
    </div>
  );
}
