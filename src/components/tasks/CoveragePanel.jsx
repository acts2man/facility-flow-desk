import React, { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { UserCheck, Plus, CalendarOff, Trash2, Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { currentAndUpcoming, formatCoverageDate, isCoverageActive } from "@/lib/coverage";

/**
 * Coverage management — exec tier only.
 *
 * Creates and ends the public.user_coverage windows that let a designated backup
 * work someone else's task queue. Rendering is gated by canManageCoverage() in
 * the parent; the real gate is RLS (`is_exec()` on insert/update/delete), so a
 * non-exec who reached this component anyway would simply get a write error.
 *
 * Ending a window is a normal, reversible edit (set ends_on). DELETE is offered
 * only for a window that has not started yet — nothing has happened under it, so
 * there is no audit history to destroy.
 */
export default function CoveragePanel({ rows = [], users = [], nameFor, createdById }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();

  const [form, setForm] = useState({
    covered_user_id: "",
    covering_user_id: "",
    starts_on: today,
    ends_on: "",
    note: "",
  });
  // Which row's inline "end early" date editor is open, and its pending value.
  const [endingId, setEndingId] = useState(null);
  const [endDate, setEndDate] = useState(today);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const visible = useMemo(() => currentAndUpcoming(rows, today), [rows, today]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["user-coverage"] });

  const createMutation = useMutation({
    mutationFn: async (values) =>
      base44.entities.UserCoverage.create({
        covered_user_id: values.covered_user_id,
        covering_user_id: values.covering_user_id,
        starts_on: values.starts_on,
        ends_on: values.ends_on || null,
        note: values.note?.trim() || null,
        created_by: createdById || null,
      }),
    onSuccess: () => {
      refresh();
      setForm({ covered_user_id: "", covering_user_id: "", starts_on: today, ends_on: "", note: "" });
      toast({ title: "Coverage added" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const endMutation = useMutation({
    mutationFn: async ({ id, ends_on }) => base44.entities.UserCoverage.update(id, { ends_on }),
    onSuccess: () => {
      refresh();
      setEndingId(null);
      toast({ title: "Coverage end date updated" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const removeMutation = useMutation({
    mutationFn: async (id) => base44.entities.UserCoverage.delete(id),
    onSuccess: () => {
      refresh();
      toast({ title: "Coverage removed" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const busy = createMutation.isPending || endMutation.isPending || removeMutation.isPending;

  // Guardrails mirroring the table's CHECK constraints, so a bad row is caught
  // before the round trip: distinct people, and an end that isn't before the start.
  const sameParty =
    !!form.covered_user_id && form.covered_user_id === form.covering_user_id;
  const badWindow = !!form.ends_on && !!form.starts_on && form.ends_on < form.starts_on;
  const canSubmit =
    !!form.covered_user_id && !!form.covering_user_id && !!form.starts_on && !sameParty && !badWindow;

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="pt-5">
          <div className="flex items-center gap-2 mb-3">
            <UserCheck className="w-4 h-4 text-primary" />
            <h3 className="font-semibold text-sm">Add coverage</h3>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <Label className="text-xs">Person being covered</Label>
              <Select value={form.covered_user_id} onValueChange={(v) => set("covered_user_id", v)}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Who is out?" /></SelectTrigger>
                <SelectContent>
                  {users.map((u) => (
                    <SelectItem key={u.id} value={u.id}>{nameFor(u.id)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Covering for them</Label>
              <Select value={form.covering_user_id} onValueChange={(v) => set("covering_user_id", v)}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Who is the backup?" /></SelectTrigger>
                <SelectContent>
                  {users
                    .filter((u) => u.id !== form.covered_user_id)
                    .map((u) => (
                      <SelectItem key={u.id} value={u.id}>{nameFor(u.id)}</SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Starts</Label>
              <Input
                type="date"
                className="mt-1"
                value={form.starts_on}
                onChange={(e) => set("starts_on", e.target.value)}
              />
            </div>
            <div>
              <Label className="text-xs">Ends (blank = until further notice)</Label>
              <Input
                type="date"
                className="mt-1"
                min={form.starts_on || undefined}
                value={form.ends_on}
                onChange={(e) => set("ends_on", e.target.value)}
              />
            </div>
            <div className="md:col-span-2">
              <Label className="text-xs">Note (optional)</Label>
              <Input
                className="mt-1"
                placeholder="e.g. PTO — Dana is covering placement intake"
                value={form.note}
                onChange={(e) => set("note", e.target.value)}
              />
            </div>
          </div>
          {badWindow && (
            <p className="text-xs text-red-600 mt-2">The end date can't be before the start date.</p>
          )}
          <div className="flex justify-end mt-3">
            <Button
              size="sm"
              className="gap-1.5"
              disabled={!canSubmit || busy}
              onClick={() => createMutation.mutate(form)}
            >
              {createMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              Add coverage
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-5">
          <h3 className="font-semibold text-sm mb-3">Active &amp; upcoming</h3>
          {visible.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">
              No coverage in place. Add one above when someone is going out.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Covered</TableHead>
                    <TableHead>Covered by</TableHead>
                    <TableHead>Window</TableHead>
                    <TableHead>Note</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((r) => {
                    const active = isCoverageActive(r, today);
                    return (
                      <TableRow key={r.id}>
                        <TableCell className="font-medium">{nameFor(r.covered_user_id)}</TableCell>
                        <TableCell>{nameFor(r.covering_user_id)}</TableCell>
                        <TableCell className="text-xs">
                          <div className="flex items-center gap-2">
                            <Badge
                              className={
                                active
                                  ? "bg-emerald-100 text-emerald-700 border-0"
                                  : "bg-blue-100 text-blue-700 border-0"
                              }
                            >
                              {active ? "Active" : "Upcoming"}
                            </Badge>
                            <span className="text-muted-foreground">
                              {formatCoverageDate(r.starts_on)} →{" "}
                              {r.ends_on ? formatCoverageDate(r.ends_on) : "until further notice"}
                            </span>
                          </div>
                          {endingId === r.id && (
                            <div className="flex items-center gap-2 mt-2">
                              <Input
                                type="date"
                                className="h-8 w-40 text-xs"
                                min={r.starts_on}
                                value={endDate}
                                onChange={(e) => setEndDate(e.target.value)}
                              />
                              <Button
                                size="sm"
                                className="h-8"
                                disabled={busy || !endDate || endDate < r.starts_on}
                                onClick={() => endMutation.mutate({ id: r.id, ends_on: endDate })}
                              >
                                Save
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-8"
                                onClick={() => setEndingId(null)}
                              >
                                Cancel
                              </Button>
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground max-w-[16rem] truncate">
                          {r.note || "—"}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 gap-1.5 px-2 text-xs"
                              disabled={busy}
                              onClick={() => {
                                setEndingId((v) => (v === r.id ? null : r.id));
                                // Default to today, but never before the window opens.
                                setEndDate(r.starts_on > today ? r.starts_on : today);
                              }}
                            >
                              <CalendarOff className="w-3.5 h-3.5" /> End early
                            </Button>
                            {!active && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-8 gap-1.5 px-2 text-xs text-red-600 hover:text-red-700 hover:bg-red-50"
                                disabled={busy}
                                onClick={() => removeMutation.mutate(r.id)}
                              >
                                <Trash2 className="w-3.5 h-3.5" /> Remove
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
