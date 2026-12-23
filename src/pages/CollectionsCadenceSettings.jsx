import React, { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { ShieldAlert, AlertTriangle, Lock, History, Eye } from "lucide-react";
import {
  canReadCollectionsCadence,
  canWriteCollectionsCadence,
} from "@/lib/permissions";
import { personName } from "@/lib/financeAccess";
import {
  DOW_LABELS,
  cadenceSentence,
  cadenceDraftFromRow,
  cadencePayloadFromDraft,
  draftPreviewRow,
  validateCadenceDraft,
  diffCadenceSnapshot,
  formatCadenceValue,
  MAX_PRE_DUE_ENTRIES,
} from "@/lib/collectionsCadence";

/**
 * Billing > Collections Cadence — the control panel for when the CRM chases money.
 *
 * WHAT IT EDITS
 * The five `collections_cadence` rows, one per collections track. Those rows are
 * what `build_collections_worklist()` runs every morning to decide who gets
 * chased today, so this screen is the only place the schedule is set. It edits
 * the LADDERS, not the work: nothing here re-derives a worklist.
 *
 * WHY THE SENTENCE UNDER EACH ROW IS THE POINT
 * `pre_due_days = {7,3,1}` means nothing to the person who actually decides how
 * hard to chase a family. The preview under each row says the same thing in
 * English, off the CURRENTLY TYPED values, so an owner can read a change before
 * committing it. Every word of it comes from cadenceSentence() in
 * lib/collectionsCadence.js — the same helpers the worklist itself renders with,
 * so the screen and the queue can never describe the ladders differently.
 *
 * THERE IS NO ADD AND NO DELETE, FOR ANYONE
 * INSERT and DELETE are revoked on the table. The five tracks are a closed set
 * that payer aliases and the sweep both join on; a sixth would be dead and a
 * missing one would strand every payer pointing at it. `track` is likewise
 * read-only here — it is the join key, not a label. The LABEL is the editable
 * name, and it is what every collections screen displays.
 *
 * PERMISSIONS MIRROR RLS, THEY DO NOT REPLACE IT
 *   read   executive_director, app_manager, accounting_manager, finance access
 *   write  executive_director, app_manager ONLY
 * Any of those roles counts whether it is the seat's PRIMARY assignment or one
 * of its additional_roles — `_has_functional_role` accepts either, so both
 * predicates are passed the seat's additionalRoles.
 *
 * A reader without write access gets the values and no edit controls — see
 * canReadCollectionsCadence / canWriteCollectionsCadence in lib/permissions.js,
 * which reproduce the `collections_cadence_read` / `_write` policies.
 */
export default function CollectionsCadenceSettings() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole, additionalRoles } = useAuth();

  // additionalRoles is load-bearing, not decoration: the RLS predicate behind
  // this table (_has_functional_role) accepts a role held EITHER as the primary
  // assignment or in functional_assignment.additional_roles. A seat assigned
  // resident_services_coordinator with accounting_manager alongside it reads the
  // cadence in the database, so it must read it here too.
  const canRead = canReadCollectionsCadence(functionalRole, user?.role, additionalRoles);
  const canWrite = canWriteCollectionsCadence(functionalRole, additionalRoles);

  // track -> draft. A row is "being edited" purely by having a draft; there is
  // no modal, because the preview sentence has to sit under the row it belongs
  // to while the values change.
  const [drafts, setDrafts] = useState({});

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["collections-cadence", "settings"],
    queryFn: () => base44.entities.CollectionsCadence.list("sort_order", 50),
    enabled: canRead,
  });

  const { data: history = [], isLoading: historyLoading } = useQuery({
    queryKey: ["collections-cadence-history"],
    queryFn: () => base44.entities.CollectionsCadenceHistory.list("-changed_at", 200),
    enabled: canRead,
  });

  // Names for the `changed_by` column. Loaded once and mapped by id; a history
  // row whose author is gone (or whose uuid predates the user record) falls back
  // to the recorded role, then to "Unknown".
  const { data: users = [] } = useQuery({
    queryKey: ["users", "cadence-history"],
    queryFn: () => base44.entities.User.list("first_name", 500),
    enabled: canRead && history.length > 0,
    staleTime: 10 * 60 * 1000,
  });

  const userById = useMemo(
    () => Object.fromEntries((users || []).map((u) => [u.id, u])),
    [users],
  );

  const saveMutation = useMutation({
    mutationFn: ({ row, draft }) =>
      base44.entities.CollectionsCadence.update(row.id, cadencePayloadFromDraft(draft)),
    onSuccess: (_data, { row }) => {
      qc.invalidateQueries({ queryKey: ["collections-cadence", "settings"] });
      // The worklist reads the same table for its track labels.
      qc.invalidateQueries({ queryKey: ["collections-cadence"] });
      qc.invalidateQueries({ queryKey: ["collections-cadence-history"] });
      setDrafts((d) => {
        const next = { ...d };
        delete next[row.track];
        return next;
      });
      toast({ title: `${row.label} cadence saved` });
    },
    onError: (err) =>
      toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  if (!canRead) {
    return (
      <div className="p-8 max-w-2xl mx-auto">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="w-4 h-4 text-destructive" />
              Access denied
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            The collections cadence is limited to the Executive Director, App Manager and
            Accounting Manager.
          </CardContent>
        </Card>
      </div>
    );
  }

  const startEdit = (row) =>
    setDrafts((d) => ({ ...d, [row.track]: cadenceDraftFromRow(row) }));

  const cancelEdit = (row) =>
    setDrafts((d) => {
      const next = { ...d };
      delete next[row.track];
      return next;
    });

  const setField = (track, field, value) =>
    setDrafts((d) => ({ ...d, [track]: { ...d[track], [field]: value } }));

  return (
    <div className="p-6">
      <PageHeader
        title="Collections Cadence"
        description="When the CRM chases money, per collections track. These five rows drive the daily collections worklist."
      />

      {!canWrite && (
        <div className="mb-4 flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
          <Eye className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            You can view the cadence but not change it. Only the Executive Director and the
            App Manager may edit these settings.
          </span>
        </div>
      )}

      {isLoading && (
        <p className="text-sm text-muted-foreground">Loading cadence…</p>
      )}

      {!isLoading && rows.length === 0 && (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">
            No cadence rows are readable. The collections worklist has nothing to run on
            until they are configured.
          </CardContent>
        </Card>
      )}

      <div className="space-y-4">
        {rows.map((row) => (
          <CadenceRow
            key={row.id}
            row={row}
            draft={drafts[row.track]}
            canWrite={canWrite}
            saving={saveMutation.isPending}
            onEdit={() => startEdit(row)}
            onCancel={() => cancelEdit(row)}
            onChange={(field, value) => setField(row.track, field, value)}
            onSave={(draft) => saveMutation.mutate({ row, draft })}
          />
        ))}
      </div>

      <Card className="mt-8">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <History className="w-4 h-4" />
            Change history
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <ChangeHistory rows={history} loading={historyLoading} userById={userById} />
        </CardContent>
      </Card>
    </div>
  );
}

// ── One track ───────────────────────────────────────────────────────────────

function CadenceRow({ row, draft, canWrite, saving, onEdit, onCancel, onChange, onSave }) {
  const editing = !!draft;
  const { errors, warnings } = useMemo(
    () => (draft ? validateCadenceDraft(draft) : { errors: {}, warnings: {} }),
    [draft],
  );
  const blocked = Object.keys(errors).length > 0;

  // The preview follows the DRAFT while editing, so a change reads in English
  // before it is committed.
  const preview = useMemo(
    () => cadenceSentence(editing ? draftPreviewRow(draft, row) : row),
    [editing, draft, row],
  );

  return (
    <Card className={row.enabled === false ? "opacity-70" : undefined}>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            {editing ? "Editing " : ""}
            {row.label}
            {/* Read-only: `track` is the key the sweep and every payer alias join on. */}
            <Badge
              variant="outline"
              className="font-mono text-xs font-normal"
              title="Track key — read-only"
            >
              <Lock className="w-3 h-3 mr-1" />
              {row.track}
            </Badge>
            {row.enabled === false && <Badge variant="secondary">Disabled</Badge>}
          </CardTitle>
          <div className="flex items-center gap-2">
            {canWrite && !editing && (
              <Button variant="outline" size="sm" onClick={onEdit}>Edit</Button>
            )}
            {editing && (
              <>
                <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
                  Cancel
                </Button>
                <Button size="sm" disabled={blocked || saving} onClick={() => onSave(draft)}>
                  {saving ? "Saving…" : "Save"}
                </Button>
              </>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {editing ? (
          <CadenceForm draft={draft} errors={errors} warnings={warnings} onChange={onChange} />
        ) : (
          <CadenceReadOnly row={row} />
        )}

        {/* The plain-language preview — the point of the screen. */}
        <div className="rounded-md border-l-4 border-primary/60 bg-muted/50 p-3">
          <p className="text-sm text-foreground">{preview}</p>
        </div>

        {row.notes && !editing && (
          <p className="text-xs text-muted-foreground">{row.notes}</p>
        )}
      </CardContent>
    </Card>
  );
}

// ── Read-only view of one row ───────────────────────────────────────────────

function ReadField({ label, children }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="text-sm mt-0.5">{children}</p>
    </div>
  );
}

function CadenceReadOnly({ row }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <ReadField label="Pre-due (emailed)">
        {formatCadenceValue("pre_due_days", row.pre_due_days)}
      </ReadField>
      <ReadField label="Pre-due (hand-delivered)">
        {formatCadenceValue("pre_due_days_manual", row.pre_due_days_manual)}
      </ReadField>
      <ReadField label="Auto-send">
        {formatCadenceValue("pre_due_auto_send", row.pre_due_auto_send)}
      </ReadField>
      <ReadField label="Auto-send from">
        {formatCadenceValue("pre_due_auto_send_from", row.pre_due_auto_send_from)}
      </ReadField>
      <ReadField label="Post-due">
        {formatCadenceValue("post_due_days", row.post_due_days)}
      </ReadField>
      <ReadField label="Repeat every">
        {row.repeat_interval_days
          ? `${row.repeat_interval_days} ${row.repeat_in_work_days ? "business days" : "days"}`
          : "—"}
      </ReadField>
      <ReadField label="Contact floor">
        {`${row.contact_floor_days ?? 0} days`}
      </ReadField>
      <ReadField label="Weekly batch day">
        {formatCadenceValue("weekly_report_dow", row.weekly_report_dow)}
      </ReadField>
      <ReadField label="Age by due date">
        {formatCadenceValue("age_by_due_date", row.age_by_due_date)}
      </ReadField>
      <ReadField label="Enabled">
        {formatCadenceValue("enabled", row.enabled)}
      </ReadField>
    </div>
  );
}

// ── Editor for one row ──────────────────────────────────────────────────────

/**
 * The auto-send start date accepts ANY date, so the date field's default
 * year-range validator (which hard-errors more than a year out) is replaced with
 * one that only objects to a malformed date.
 *
 * Both directions are legitimate here: a past date is how a track that has been
 * auto-sending for months reads, and a far-future one is how you schedule the
 * switch-on ahead of time. Blocking either would contradict the save gate in
 * validateCadenceDraft(), which allows both.
 */
function validateAutoSendDate(iso) {
  if (!iso) return { kind: "ok" };
  return /^\d{4}-\d{2}-\d{2}$/.test(iso)
    ? { kind: "ok" }
    : { kind: "error", message: "Enter the date as MM/DD/YYYY." };
}

function FieldError({ message }) {
  if (!message) return null;
  return <p className="text-xs text-destructive mt-1">{message}</p>;
}

function FieldWarning({ message }) {
  if (!message) return null;
  return (
    <p className="text-xs text-amber-600 dark:text-amber-500 mt-1 flex items-center gap-1">
      <AlertTriangle className="w-3 h-3 shrink-0" />
      {message}
    </p>
  );
}

function CadenceForm({ draft, errors, warnings, onChange }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className="lg:col-span-1">
          <Label>Label</Label>
          <Input
            className="mt-1"
            value={draft.label}
            onChange={(e) => onChange("label", e.target.value)}
          />
          <p className="text-xs text-muted-foreground mt-1">
            The track name every collections screen shows.
          </p>
          <FieldError message={errors.label} />
        </div>

        <div>
          <Label>Pre-due ladder — emailed</Label>
          <Input
            className="mt-1"
            placeholder="7, 3, 1"
            value={draft.pre_due_days}
            onChange={(e) => onChange("pre_due_days", e.target.value)}
          />
          <p className="text-xs text-muted-foreground mt-1">
            Days BEFORE the due date, largest first. Up to {MAX_PRE_DUE_ENTRIES}. Blank for
            no pre-due reminders.
          </p>
          <FieldError message={errors.pre_due_days} />
        </div>

        <div>
          <Label>Pre-due ladder — hand-delivered</Label>
          <Input
            className="mt-1"
            placeholder="7, 3, 1"
            value={draft.pre_due_days_manual}
            onChange={(e) => onChange("pre_due_days_manual", e.target.value)}
          />
          <p className="text-xs text-muted-foreground mt-1">
            Same ladder for invoices delivered by hand — these become tasks, not emails.
          </p>
          <FieldError message={errors.pre_due_days_manual} />
        </div>

        <div className="flex flex-col justify-start">
          <Label>Send emailed reminders automatically</Label>
          <div className="flex items-center gap-2 mt-2">
            <Switch
              checked={draft.pre_due_auto_send}
              onCheckedChange={(v) => onChange("pre_due_auto_send", v)}
            />
            <span className="text-sm">{draft.pre_due_auto_send ? "Yes" : "No — queued for a person"}</span>
          </div>
        </div>

        <div>
          <Label>Auto-send activates on</Label>
          <div className="flex items-center gap-2 mt-1">
            <ValidatedDateInput
              value={draft.pre_due_auto_send_from}
              validate={validateAutoSendDate}
              onChange={(e) => onChange("pre_due_auto_send_from", e.target.value)}
            />
            {draft.pre_due_auto_send_from && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onChange("pre_due_auto_send_from", "")}
              >
                Clear
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Blank means auto-send never activates.
          </p>
          <FieldError message={errors.pre_due_auto_send_from} />
          <FieldWarning message={warnings.pre_due_auto_send_from} />
        </div>

        <div>
          <Label>Post-due ladder</Label>
          <Input
            className="mt-1"
            placeholder="1, 7, 14, 30"
            value={draft.post_due_days}
            onChange={(e) => onChange("post_due_days", e.target.value)}
          />
          <p className="text-xs text-muted-foreground mt-1">
            Days AFTER the due date, smallest first.
          </p>
          <FieldError message={errors.post_due_days} />
        </div>

        <div>
          <Label>Repeat interval (days)</Label>
          <Input
            className="mt-1"
            inputMode="numeric"
            placeholder="14"
            value={draft.repeat_interval_days}
            onChange={(e) => onChange("repeat_interval_days", e.target.value)}
          />
          <p className="text-xs text-muted-foreground mt-1">
            How often a case comes back once the ladder is exhausted. Blank for no repeat.
          </p>
          <div className="flex items-center gap-2 mt-2">
            <Switch
              checked={draft.repeat_in_work_days === true}
              onCheckedChange={(v) => onChange("repeat_in_work_days", v)}
            />
            <span className="text-xs">
              {draft.repeat_in_work_days
                ? "Business days (weekends and holidays skipped; starts once grace ends)"
                : "Calendar days (starts after the last post-due step)"}
            </span>
          </div>
          <FieldError message={errors.repeat_interval_days} />
        </div>

        <div>
          <Label>Contact floor (days)</Label>
          <Input
            className="mt-1"
            inputMode="numeric"
            placeholder="0"
            value={draft.contact_floor_days}
            onChange={(e) => onChange("contact_floor_days", e.target.value)}
          />
          <p className="text-xs text-muted-foreground mt-1">
            No collections contact before this many days past due. 0 for none.
          </p>
          <FieldError message={errors.contact_floor_days} />
        </div>

        <div>
          <Label>Weekly batch day</Label>
          <Select
            value={draft.weekly_report_dow === "" ? "none" : draft.weekly_report_dow}
            onValueChange={(v) => onChange("weekly_report_dow", v === "none" ? "" : v)}
          >
            <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Worked daily</SelectItem>
              {DOW_LABELS.map((label, i) => (
                <SelectItem key={label} value={String(i)}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground mt-1">
            Pick a day to work this track as one weekly batch instead of daily.
          </p>
        </div>

        <div className="flex flex-col justify-start">
          <Label>Age by due date</Label>
          <div className="flex items-center gap-2 mt-2">
            <Switch
              checked={draft.age_by_due_date}
              onCheckedChange={(v) => onChange("age_by_due_date", v)}
            />
            <span className="text-sm">
              {draft.age_by_due_date ? "Show aging buckets" : "Show days since last follow-up"}
            </span>
          </div>
        </div>

        <div className="flex flex-col justify-start">
          <Label>Enabled</Label>
          <div className="flex items-center gap-2 mt-2">
            <Switch
              checked={draft.enabled}
              onCheckedChange={(v) => onChange("enabled", v)}
            />
            <span className="text-sm">
              {draft.enabled ? "Worked" : "Off — nothing surfaces"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Change history ──────────────────────────────────────────────────────────

/**
 * "Troy Johnson", falling back to the role the trigger recorded, then "Unknown".
 *
 * personName() is the same name-resolution the Finance access screen uses, so an
 * author renders identically wherever they appear.
 */
function changedByName(entry, userById) {
  const u = entry.changed_by ? userById[entry.changed_by] : null;
  if (u) return personName(u);
  return entry.changed_by_role || "Unknown";
}

/** A timestamptz as Pacific wall-clock, matching the rest of the CRM. */
function formatChangedAt(ts) {
  if (!ts) return "—";
  const normalized = String(ts).endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(String(ts))
    ? String(ts)
    : `${ts}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function ChangeHistory({ rows, loading, userById }) {
  // The audit trigger stores whole-row snapshots, so one history row can carry
  // several field changes; each becomes its own line.
  const lines = useMemo(() => {
    const out = [];
    for (const entry of rows || []) {
      const changes = diffCadenceSnapshot(entry.before_value, entry.after_value);
      for (const change of changes) {
        out.push({ key: `${entry.id}-${change.field}`, entry, change });
      }
    }
    return out;
  }, [rows]);

  if (loading) {
    return <p className="p-6 text-sm text-muted-foreground">Loading history…</p>;
  }
  if (lines.length === 0) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        No cadence changes recorded yet.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Track</TableHead>
            <TableHead>What changed</TableHead>
            <TableHead>Old value</TableHead>
            <TableHead>New value</TableHead>
            <TableHead>Who</TableHead>
            <TableHead>When</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map(({ key, entry, change }) => (
            <TableRow key={key}>
              <TableCell className="font-mono text-xs">{entry.track}</TableCell>
              <TableCell className="text-sm">{change.label}</TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {formatCadenceValue(change.field, change.before)}
              </TableCell>
              <TableCell className="text-sm font-medium">
                {formatCadenceValue(change.field, change.after)}
              </TableCell>
              <TableCell className="text-sm">{changedByName(entry, userById)}</TableCell>
              <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                {formatChangedAt(entry.changed_at)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
