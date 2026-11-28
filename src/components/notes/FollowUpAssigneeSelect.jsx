import React, { useMemo } from "react";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator,
  SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { SELF_ASSIGNEE, ROLE_VALUE_PREFIX, roleAssigneeValue, roleOptionLabel } from "@/lib/followUpAssignment";

/**
 * Follow-up assignee picker for the note edit box — Myself, People, Roles (the
 * same sections as the composer). `value` is the dropdown encoding from
 * followUpAssignment.js. A current assignee that isn't in either list (e.g. a
 * user hidden from the picker) is still shown so the box never goes blank.
 */
export default function FollowUpAssigneeSelect({
  value, onChange, users, roleOptions = [], currentUserId, fallbackLabel, disabled, className,
}) {
  const people = useMemo(
    () => (users || [])
      .filter(u => u.id !== currentUserId)
      .sort((a, b) =>
        String(a.full_name || a.email || "").localeCompare(String(b.full_name || b.email || ""))),
    [users, currentUserId]
  );

  const known = value === SELF_ASSIGNEE
    || people.some(u => u.id === value)
    || (typeof value === "string" && value.startsWith(ROLE_VALUE_PREFIX)
      && roleOptions.includes(value.slice(ROLE_VALUE_PREFIX.length)));
  const showFallback = !!value && !known;

  return (
    <Select value={value || undefined} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger className={className}><SelectValue placeholder="Select a person or role" /></SelectTrigger>
      <SelectContent>
        <SelectItem value={SELF_ASSIGNEE}>Myself</SelectItem>
        {showFallback && (
          <SelectItem value={value}>{fallbackLabel || "Current assignee"}</SelectItem>
        )}

        {people.length > 0 && (
          <>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>People</SelectLabel>
              {people.map(u => (
                <SelectItem key={u.id} value={u.id}>{u.full_name || u.email}</SelectItem>
              ))}
            </SelectGroup>
          </>
        )}

        {roleOptions.length > 0 && (
          <>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>Roles</SelectLabel>
              {roleOptions.map(role => (
                <SelectItem key={role} value={roleAssigneeValue(role)}>{roleOptionLabel(role)}</SelectItem>
              ))}
            </SelectGroup>
          </>
        )}
      </SelectContent>
    </Select>
  );
}
