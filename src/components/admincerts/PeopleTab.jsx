import React, { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { todayLA } from "@/lib/dateLA";
import { formatDateOnly } from "@/lib/timezone";
import {
  STAGES, NO_CERTIFICATE, stageLabel, buildPeopleRows, sortRowsByUrgency, filterRows, daysLeftText,
} from "@/lib/adminCertificates";
import ExpirationBadge from "@/components/admincerts/ExpirationBadge";

/** One row per person, most urgent first. Clicking a row opens that person. */
export default function PeopleTab({ data, onOpenPerson, onAddPerson }) {
  const [stage, setStage] = useState("all");
  const [includeInactive, setIncludeInactive] = useState(false);
  const today = todayLA();
  const rows = useMemo(() => {
    const built = buildPeopleRows({
      persons: data.persons, certificates: data.certificates, homes: data.homes,
      facilities: data.facilities, today, settings: data.settings,
    });
    return sortRowsByUrgency(filterRows(built, { stage, includeInactive }));
  }, [data.persons, data.certificates, data.homes, data.facilities, data.settings, stage, includeInactive, today]);

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3 mb-3">
        <div className="flex flex-wrap items-end gap-4">
          <div className="w-64">
            <Label className="text-xs text-muted-foreground">Stage</Label>
            <Select value={stage} onValueChange={setStage}>
              <SelectTrigger aria-label="Filter by stage"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All stages</SelectItem>
                <SelectItem value={NO_CERTIFICATE}>No certificate yet</SelectItem>
                {STAGES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <label className="flex items-center gap-2 text-sm pb-2">
            <Switch checked={includeInactive} onCheckedChange={setIncludeInactive} aria-label="Show inactive people" /> Show inactive
          </label>
        </div>
        <Button onClick={onAddPerson} className="gap-1.5"><Plus className="w-4 h-4" /> Add person</Button>
      </div>

      <div className="rounded-md border bg-card overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Legal name</TableHead>
              <TableHead>Everyday name</TableHead>
              <TableHead>Stage</TableHead>
              <TableHead>Expires</TableHead>
              <TableHead>Days left</TableHead>
              <TableHead>Homes covered</TableHead>
              <TableHead>CRM login</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                {data.persons.length === 0 ? "No one is on the list yet. Use Add person to start." : "No one matches this filter."}
              </TableCell></TableRow>
            )}
            {rows.map((r) => (
              <TableRow key={r.person.id} className="cursor-pointer hover:bg-muted/40" onClick={() => onOpenPerson(r.person.id)} data-testid="people-row">
                <TableCell className="font-medium">
                  {r.person.legal_name}
                  {r.person.active === false && <Badge variant="outline" className="ml-2 text-xs">Inactive</Badge>}
                  {r.extraCertificates > 0 && <span className="ml-2 text-xs text-muted-foreground">+{r.extraCertificates} more certificate{r.extraCertificates > 1 ? "s" : ""}</span>}
                </TableCell>
                <TableCell>{r.person.display_name || <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell>{r.certificate ? stageLabel(r.certificate.stage) : <span className="text-muted-foreground">No certificate yet</span>}</TableCell>
                <TableCell>
                  <div className="flex flex-col gap-1">
                    <span>{r.certificate?.expiration_date ? formatDateOnly(r.certificate.expiration_date) : "—"}</span>
                    <ExpirationBadge status={r.status} />
                  </div>
                </TableCell>
                <TableCell>{daysLeftText(r.daysLeft)}</TableCell>
                <TableCell className="max-w-[260px]">{r.homeNames.length ? r.homeNames.join(", ") : <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell>{r.hasLogin ? <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">Yes</Badge> : <span className="text-muted-foreground">No</span>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
