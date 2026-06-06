import React from "react";
import { Input } from "@/components/ui/input";
import { AlertTriangle } from "lucide-react";
import { validateYearInRange } from "@/lib/dateValidation";

/**
 * ValidatedDateInput
 *
 * Drop-in replacement for `<Input type="date">` with inline year-range
 * validation. Renders a warning row if the year is plausible-but-off, and a
 * blocking error row if the year is outside tolerance. Callers should respect
 * the validation kind when gating submission — see allDatesPassValidation()
 * in src/lib/dateValidation.js.
 *
 * Props:
 *   value, onChange, className, id, name, disabled — passed through to Input.
 *   All other Input-type props (placeholder, etc.) are spread through.
 *
 * Validation messages render below the input.
 */
export default function ValidatedDateInput({
  value,
  onChange,
  className,
  id,
  name,
  disabled,
  ...rest
}) {
  const validation = validateYearInRange(value);
  const showWarning = validation.kind === "warning";
  const showError = validation.kind === "error";

  return (
    <div className="space-y-1">
      <Input
        type="date"
        value={value || ""}
        onChange={onChange}
        id={id}
        name={name}
        disabled={disabled}
        className={`${className || ""} ${showError ? "border-red-500 focus-visible:ring-red-500" : showWarning ? "border-yellow-500 focus-visible:ring-yellow-500" : ""}`}
        {...rest}
      />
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
