/**
 * Small presentational pieces shared by every Facility Operations tab.
 *
 * Each tab renders the same three non-data states — loading skeleton, error,
 * empty-with-a-call-to-action — so they live here once instead of eight times.
 */

import React from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AlertTriangle, Plus } from "lucide-react";
import { format, parseISO } from "date-fns";

// ── formatters ─────────────────────────────────────────────────────────────

/** 'YYYY-MM-DD' → 'Jan 5, 2026'. Date-only strings never shift timezone here. */
export function fmtDate(value) {
  if (!value) return "—";
  try {
    return format(parseISO(String(value).slice(0, 10)), "MMM d, yyyy");
  } catch {
    return String(value);
  }
}

/** timestamptz → 'Jan 5, 2026, 2:14 PM' in Pacific. */
export function fmtDateTime(value) {
  if (!value) return "—";
  const ts = String(value);
  const normalized = ts.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(ts) ? ts : `${ts}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });
}

export function fmtMoney(value, { blankZero = false } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || (blankZero && n === 0)) return "—";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
}

export function fmtTime(value) {
  if (!value) return "—";
  const [h, m] = String(value).split(":");
  const hour = parseInt(h, 10);
  if (!Number.isFinite(hour)) return String(value);
  const suffix = hour >= 12 ? "PM" : "AM";
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${m ?? "00"} ${suffix}`;
}

/** Whole days from today to a date, negative when the date is in the past. */
export function daysUntil(dateISO, todayISO) {
  if (!dateISO) return null;
  const a = parseISO(String(dateISO).slice(0, 10));
  const b = parseISO(todayISO);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
  return Math.round((a - b) / 86400000);
}

export function text(value, fallback = "—") {
  return value === null || value === undefined || value === "" ? fallback : value;
}

// ── cross-tab focus ────────────────────────────────────────────────────────

/** DOM id a tab puts on a record so a cross-tab link can scroll to it. */
export function recordAnchorId(id) {
  return `ops-record-${id}`;
}

/**
 * Expand and scroll to the record a cross-tab link asked for — e.g. clicking
 * "Insurance" on a Documents-tab row lands on the Insurance tab with that
 * policy already open.
 *
 * Pass the `setExpanded` from a `useState(() => new Set())`; a tab whose
 * records are cards instead of expandable rows uses recordAnchorId() directly
 * and skips this.
 *
 * @param {string|null} focusId
 * @param {Function} setExpanded React setter holding a Set of expanded ids
 */
export function useFocusedRecord(focusId, setExpanded) {
  React.useEffect(() => {
    if (focusId) setExpanded?.(prev => new Set(prev).add(focusId));
  }, [focusId, setExpanded]);
  useScrollToRecord(focusId);
}

/** Scroll to a focused record without expanding anything — for card layouts. */
export function useScrollToRecord(focusId) {
  React.useEffect(() => {
    if (!focusId) return undefined;
    // One frame is not always enough — the row has to render before it exists
    // to scroll to.
    const timer = setTimeout(() => {
      document.getElementById(recordAnchorId(focusId))
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
    return () => clearTimeout(timer);
  }, [focusId]);
}

// ── states ─────────────────────────────────────────────────────────────────

export function ListSkeleton({ rows = 4 }) {
  return (
    <div className="space-y-2" aria-busy="true">
      <Skeleton className="h-9 w-full" />
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-14 w-full" />
      ))}
    </div>
  );
}

export function ErrorState({ error, onRetry, what = "records" }) {
  return (
    <div className="border border-destructive/30 bg-destructive/5 rounded-lg p-6 text-center">
      <AlertTriangle className="w-6 h-6 text-destructive mx-auto mb-2" />
      <p className="text-sm font-medium text-foreground">Could not load {what}.</p>
      <p className="text-xs text-muted-foreground mt-1 break-words">
        {error?.message || "Unknown error"}
      </p>
      {onRetry && (
        <Button size="sm" variant="outline" className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function EmptyState({ icon: Icon, title, description, actionLabel, onAction }) {
  return (
    <div className="flex flex-col items-center justify-center py-14 text-center border border-dashed border-border rounded-lg">
      {Icon && <Icon className="w-9 h-9 text-muted-foreground/40 mb-3" />}
      <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
      {description && (
        <p className="text-xs text-muted-foreground/70 mt-1 max-w-sm">{description}</p>
      )}
      {actionLabel && onAction && (
        <Button size="sm" className="mt-4" onClick={onAction}>
          <Plus className="w-3.5 h-3.5 mr-1" /> {actionLabel}
        </Button>
      )}
    </div>
  );
}

/** Tab title row with an "Add" button on the right. */
export function TabHeader({ title, description, actionLabel, onAction, children }) {
  return (
    <div className="flex items-end justify-between gap-3 flex-wrap">
      <div>
        <h3 className="text-base font-semibold text-foreground">{title}</h3>
        {description && <p className="text-xs text-muted-foreground mt-0.5">{description}</p>}
      </div>
      <div className="flex items-center gap-2">
        {children}
        {actionLabel && onAction && (
          <Button size="sm" onClick={onAction}>
            <Plus className="w-3.5 h-3.5 mr-1" /> {actionLabel}
          </Button>
        )}
      </div>
    </div>
  );
}

// ── badges ─────────────────────────────────────────────────────────────────

const TONE_CLASS = {
  red: "bg-red-100 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900",
  amber: "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900",
  green: "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900",
  blue: "bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900",
  purple: "bg-purple-100 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-900",
  grey: "bg-muted text-muted-foreground border-border",
};

/** One badge vocabulary for the whole module — pass a tone, not a class. */
export function ToneBadge({ tone = "grey", children, className = "", icon: Icon }) {
  return (
    <Badge variant="outline" className={`text-xs font-medium gap-1 ${TONE_CLASS[tone] || TONE_CLASS.grey} ${className}`}>
      {Icon && <Icon className="w-3 h-3" />}
      {children}
    </Badge>
  );
}

// ── form primitives ────────────────────────────────────────────────────────

export function Field({ label, children, className = "", hint }) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground/80">{hint}</p>}
    </div>
  );
}

export function TextField({ label, value, onChange, className, hint, ...rest }) {
  return (
    <Field label={label} className={className} hint={hint}>
      <Input value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...rest} />
    </Field>
  );
}

export function DateField({ label, value, onChange, className, hint }) {
  return (
    <Field label={label} className={className} hint={hint}>
      <Input type="date" value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

export function NumberField({ label, value, onChange, className, step = "0.01", hint, ...rest }) {
  return (
    <Field label={label} className={className} hint={hint}>
      <Input
        type="number"
        step={step}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        {...rest}
      />
    </Field>
  );
}

export function TextAreaField({ label, value, onChange, className, rows = 3, hint, ...rest }) {
  return (
    <Field label={label} className={className} hint={hint}>
      <Textarea rows={rows} value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...rest} />
    </Field>
  );
}

/**
 * Select over a fixed option list. `allowEmpty` adds a "— None —" choice that
 * maps back to "" (which the data layer turns into NULL).
 */
export function SelectField({ label, value, onChange, options, className, placeholder = "Select…", allowEmpty = false, hint }) {
  const NONE = "__none__";
  return (
    <Field label={label} className={className} hint={hint}>
      <Select
        value={value || (allowEmpty ? NONE : undefined)}
        onValueChange={(v) => onChange(v === NONE ? "" : v)}
      >
        <SelectTrigger><SelectValue placeholder={placeholder} /></SelectTrigger>
        <SelectContent>
          {allowEmpty && <SelectItem value={NONE}>— None —</SelectItem>}
          {options.map(o => (
            <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

export function CheckboxField({ label, checked, onChange, hint }) {
  return (
    <label className="flex items-start gap-2 cursor-pointer select-none py-1">
      <input
        type="checkbox"
        className="mt-0.5 h-4 w-4 rounded border-border accent-primary"
        checked={!!checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="text-sm">
        {label}
        {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

/** Label/value pair used inside expanded rows and detail cards. */
export function DetailItem({ label, children, className = "" }) {
  return (
    <div className={className}>
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground/80">{label}</p>
      <div className="text-sm text-foreground break-words">{children}</div>
    </div>
  );
}

/** Destructive-action confirmation. Nothing in this module deletes without it. */
export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel = "Delete", onConfirm, busy }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => { e.preventDefault(); onConfirm(); }}
            disabled={busy}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {busy ? "Working…" : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ExternalLink({ href, children }) {
  if (!href) return <span className="text-muted-foreground">—</span>;
  const url = /^https?:\/\//i.test(href) ? href : `https://${href}`;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline break-all">
      {children || href}
    </a>
  );
}
