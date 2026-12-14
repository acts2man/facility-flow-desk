import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { licensingResponsibleCandidates } from "@/lib/licensingItems";

const NONE = "__none__";
const OTHER = "__other__";

/**
 * The people the dropdown offers. Same two reads, same query keys and same
 * "who may be assigned" rules as the Tasks "Assign to" list (userVisibility),
 * narrowed to the Licensing roles. The database checks the choice again.
 */
function useResponsibleCandidates() {
  const { data: users = [] } = useQuery({
    queryKey: ["active-users"],
    queryFn: async () => {
      const rows = await base44.entities.User.filter({ is_active: true });
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 60000,
  });
  const { data: assignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: async () => {
      const rows = await base44.entities.FunctionalAssignment.list();
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 60000,
  });
  return useMemo(() => licensingResponsibleCandidates(users, assignments), [users, assignments]);
}

/**
 * Responsible person: a CRM person (who is then assigned the item's review task
 * and its deadline / target-date tasks), "Other…" (a typed name, no assignment),
 * or nobody. Writes responsible_user_id and responsible_person into the form.
 */
export default function ResponsiblePersonField({ id, f, setF }) {
  const people = useResponsibleCandidates();
  const [otherMode, setOtherMode] = useState(false);
  const userId = f.responsible_user_id || "";
  const known = people.some((p) => p.id === userId);
  const selected = userId ? userId : (otherMode || f.responsible_person) ? OTHER : NONE;

  const onChange = (v) => {
    if (v === NONE) {
      setOtherMode(false);
      setF((p) => ({ ...p, responsible_user_id: "", responsible_person: "" }));
    } else if (v === OTHER) {
      setOtherMode(true);
      setF((p) => ({ ...p, responsible_user_id: "", responsible_person: p.responsible_user_id ? "" : p.responsible_person }));
    } else {
      setOtherMode(false);
      const person = people.find((x) => x.id === v);
      setF((p) => ({ ...p, responsible_user_id: v, responsible_person: person?.name || p.responsible_person }));
    }
  };

  return (
    <div className="space-y-2">
      <Select value={selected} onValueChange={onChange}>
        <SelectTrigger id={id}><SelectValue placeholder="Choose a person" /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>Nobody</SelectItem>
          {people.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
          {userId && !known && <SelectItem value={userId}>{f.responsible_person || "Current person"}</SelectItem>}
          <SelectItem value={OTHER}>Other…</SelectItem>
        </SelectContent>
      </Select>
      {selected === OTHER && (
        <Input id={`${id}-other`} aria-label="Responsible person (typed name)" placeholder="Type a name"
          value={f.responsible_person || ""} onChange={(e) => setF((p) => ({ ...p, responsible_person: e.target.value }))} />
      )}
      {userId && (
        <p className="text-xs text-muted-foreground">
          This person is assigned the review task and the deadline / target-date tasks.
        </p>
      )}
    </div>
  );
}
