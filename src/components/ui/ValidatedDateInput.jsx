import React, { useState, useEffect, useRef } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AlertTriangle, CalendarIcon } from "lucide-react";
import { validateYearInRange } from "@/lib/dateValidation";

/**
 * ValidatedDateInput
 *
 * A smooth MM/DD/YYYY date field that REPLACES the clunky native
 * `<input type="date">` segmented control. Users type month → day → year
 * continuously (slashes auto-insert) and backspace flows back through
 * year → day → month. An optional calendar popover is available for mouse
 * entry.
 *
 * VALUE CONTRACT (unchanged — drop-in for the old native-wrapping version):
 *   - `value` is the canonical ISO date string `YYYY-MM-DD` (or "" when empty).
 *   - `onChange` is called with a synthetic event `{ target: { value } }`
 *     where `value` is `YYYY-MM-DD` once a full valid date is entered, or ""
 *     while incomplete — exactly like the native date input it replaces. This
 *     means callers using `e => setForm({ ...form, x: e.target.value })`
 *     keep working with no changes.
 *
 * Inline year-range validation (warning/error) is preserved from the prior
 * implementation via validateYearInRange(); callers should still gate
 * submission with allDatesPassValidation() in src/lib/dateValidation.js.
 *
 * Props:
 *   value, onChange, className, id, name, disabled — primary contract.
 *   showPicker (default true) — render the calendar popover button.
 *   All other props are spread onto the text Input.
 */

// "2026-05-01" -> "05/01/2026"; anything malformed/partial -> best-effort digits
function isoToDisplay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) return "";
  return `${m[2]}/${m[3]}/${m[1]}`;
}

// "05/01/2026" (or partial) -> "2026-05-01" once 8 digits & ranges valid, else ""
function displayToIso(display) {
  const digits = (display || "").replace(/\D/g, "");
  if (digits.length !== 8) return "";
  const mm = digits.slice(0, 2);
  const dd = digits.slice(2, 4);
  const yyyy = digits.slice(4, 8);
  const mNum = Number(mm);
  const dNum = Number(dd);
  if (mNum < 1 || mNum > 12) return "";
  if (dNum < 1 || dNum > 31) return "";
  return `${yyyy}-${mm}-${dd}`;
}

// Format a raw input string into MM/DD/YYYY. When the user is deleting we do
// NOT re-add a trailing slash, so backspace can flow back through a slash.
function formatMasked(raw, isDeleting) {
  const digits = (raw || "").replace(/\D/g, "").slice(0, 8);
  const mm = digits.slice(0, 2);
  const dd = digits.slice(2, 4);
  const yyyy = digits.slice(4, 8);
  let out = mm;
  if (digits.length > 2 || (!isDeleting && digits.length === 2)) out += "/" + dd;
  if (digits.length > 4 || (!isDeleting && digits.length === 4)) out += "/" + yyyy;
  return out;
}

export default function ValidatedDateInput({
  value,
  onChange,
  className,
  id,
  name,
  disabled,
  showPicker = true,
  // Which validator drives the inline warning/error. Defaults to the strict
  // year-range validator (unchanged for existing callers). Back-datable forms
  // (e.g. the invoice dialog) can pass a soft validator like validateInvoiceDate
  // so an out-of-window year warns instead of hard-erroring.
  validate = validateYearInRange,
  ...rest
}) {
  const [text, setText] = useState(() => isoToDisplay(value));
  const [pickerOpen, setPickerOpen] = useState(false);
  const prevTextRef = useRef(text);

  // Keep the displayed text in sync when `value` changes externally (e.g. a
  // form auto-sets the field, or an edit dialog loads a saved record). Only
  // overwrite when the external value disagrees with what the text already
  // represents, so we never clobber in-progress typing.
  useEffect(() => {
    const canonicalOfText = displayToIso(text);
    if ((value || "") !== (canonicalOfText || "")) {
      const next = isoToDisplay(value);
      setText(next);
      prevTextRef.current = next;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const emit = (iso) => {
    if (onChange) onChange({ target: { value: iso, name, id } });
  };

  const handleTextChange = (e) => {
    const raw = e.target.value;
    const isDeleting = raw.length < prevTextRef.current.length;
    const formatted = formatMasked(raw, isDeleting);
    setText(formatted);
    prevTextRef.current = formatted;
    emit(displayToIso(formatted));
  };

  const handlePick = (date) => {
    if (!date) return;
    const yyyy = date.getFullYear().toString().padStart(4, "0");
    const mm = (date.getMonth() + 1).toString().padStart(2, "0");
    const dd = date.getDate().toString().padStart(2, "0");
    const iso = `${yyyy}-${mm}-${dd}`;
    const display = `${mm}/${dd}/${yyyy}`;
    setText(display);
    prevTextRef.current = display;
    emit(iso);
    setPickerOpen(false);
  };

  // Validate against the canonical ISO value (full dates only).
  const iso = displayToIso(text);
  const validation = validate(iso);
  const showWarning = validation.kind === "warning";
  const showError = validation.kind === "error";

  const selectedDate = iso ? new Date(iso + "T00:00:00") : undefined;

  return (
    <div className="space-y-1">
      <div className="relative">
        <Input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder="MM/DD/YYYY"
          value={text}
          onChange={handleTextChange}
          id={id}
          name={name}
          disabled={disabled}
          className={`${showPicker ? "pr-9" : ""} ${className || ""} ${
            showError
              ? "border-red-500 focus-visible:ring-red-500"
              : showWarning
              ? "border-yellow-500 focus-visible:ring-yellow-500"
              : ""
          }`}
          {...rest}
        />
        {showPicker && (
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={disabled}
                tabIndex={-1}
                className="absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7 text-muted-foreground hover:text-foreground"
                aria-label="Open calendar"
              >
                <CalendarIcon className="w-4 h-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="end">
              <Calendar
                mode="single"
                selected={selectedDate}
                defaultMonth={selectedDate}
                onSelect={handlePick}
              />
            </PopoverContent>
          </Popover>
        )}
      </div>
      {showError && (
        <div className="flex items-start gap-1.5 text-xs text-red-700">
          <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
          <span>{validation.message}</span>
        </div>
      )}
      {showWarning && (
        <div className="flex items-start gap-1.5 text-xs text-yellow-700">
          <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
          <span>{validation.message}</span>
        </div>
      )}
    </div>
  );
}
