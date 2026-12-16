import React from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { roleDisplayName } from "@/lib/permissions";
import { ROUTE_KINDS, DEPARTMENTS, routeForKind } from "@/lib/leadFollowupRouting";

/**
 * "Send this follow-up to": a department, a role or a specific person.
 * `targets` comes from lead_followup_targets(); while it loads, only the
 * department choice is offered (placement is the default).
 */
export default function FollowUpRoutePicker({ route, onChange, targets, loading }) {
  const kind = route?.kind || "department";
  const holders = (dept) => targets?.departments?.find((d) => d.value === dept)?.holders;

  return (
    <div className="space-y-2" data-testid="followup-route-picker">
      <Label className="text-base">Send this follow-up to</Label>
      <div className="grid grid-cols-2 gap-2">
        <Select value={kind} onValueChange={(k) => onChange(routeForKind(k, targets))}>
          <SelectTrigger className="h-12 text-base" aria-label="Send to: kind">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROUTE_KINDS.map((k) => (
              <SelectItem key={k.value} value={k.value} disabled={k.value !== "department" && !targets}>
                {k.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {kind === "department" && (
          <Select value={route?.value || "placement"} onValueChange={(v) => onChange({ kind, value: v })}>
            <SelectTrigger className="h-12 text-base" aria-label="Send to: department">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DEPARTMENTS.map((d) => {
                const n = holders(d.value);
                return (
                  <SelectItem key={d.value} value={d.value} disabled={n === 0}>
                    {d.label}{n === 0 ? " (nobody active)" : ""}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        )}

        {kind === "role" && (
          <Select value={route?.value || ""} onValueChange={(v) => onChange({ kind, value: v })}>
            <SelectTrigger className="h-12 text-base" aria-label="Send to: role">
              <SelectValue placeholder="Choose a role" />
            </SelectTrigger>
            <SelectContent>
              {(targets?.roles || []).map((r) => (
                <SelectItem key={r.value} value={r.value}>
                  {roleDisplayName(r.value)} ({r.holders})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {kind === "person" && (
          <Select value={route?.value || ""} onValueChange={(v) => onChange({ kind, value: v })}>
            <SelectTrigger className="h-12 text-base" aria-label="Send to: person">
              <SelectValue placeholder="Choose a person" />
            </SelectTrigger>
            <SelectContent>
              {(targets?.people || []).map((p) => (
                <SelectItem key={p.id} value={String(p.id)}>
                  {p.name}{p.role ? ` - ${roleDisplayName(p.role)}` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {loading
          ? "Loading choices…"
          : "Everyone it reaches gets a task due that day. When one of them marks it done, the others close too."}
      </p>
    </div>
  );
}
