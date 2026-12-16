import React from "react";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { REQUEST_TYPES, questionsFor } from "@/lib/ticketIntake";

// The structured questions on the new-ticket form. Presentation only: every
// rule lives in src/lib/ticketIntake.js so it can be tested without a DOM.
//
// Problems are shown per field and only once the reporter has touched that
// field (or pressed Submit), so an untouched form is not a wall of red.

function Problem({ text }) {
  if (!text) return null;
  return (
    <p className="flex items-start gap-1.5 text-xs text-destructive">
      <AlertCircle className="w-3.5 h-3.5 mt-px shrink-0" />
      <span>{text}</span>
    </p>
  );
}

function Question({ question, value, problem, onChange, onBlur, disabled }) {
  const id = `intake-${question.id}`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {question.label}
        {question.required ? (
          <span className="text-destructive"> *</span>
        ) : (
          <span className="text-muted-foreground font-normal"> (optional)</span>
        )}
      </Label>
      {question.help && <p className="text-xs text-muted-foreground">{question.help}</p>}

      {question.kind === "choice" ? (
        <Select value={value || ""} onValueChange={(v) => onChange(question.id, v)} disabled={disabled}>
          <SelectTrigger id={id} className="sm:w-72">
            <SelectValue placeholder="Choose one" />
          </SelectTrigger>
          <SelectContent>
            {question.options.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : question.kind === "long" ? (
        <Textarea
          id={id}
          value={value || ""}
          onChange={(e) => onChange(question.id, e.target.value)}
          onBlur={() => onBlur?.(question.id)}
          placeholder={question.placeholder}
          rows={question.rows || 3}
          disabled={disabled}
          aria-invalid={problem ? "true" : undefined}
          className={problem ? "border-destructive focus-visible:ring-destructive" : undefined}
        />
      ) : (
        <Input
          id={id}
          value={value || ""}
          onChange={(e) => onChange(question.id, e.target.value)}
          onBlur={() => onBlur?.(question.id)}
          placeholder={question.placeholder}
          maxLength={300}
          disabled={disabled}
          aria-invalid={problem ? "true" : undefined}
          className={problem ? "border-destructive focus-visible:ring-destructive" : undefined}
        />
      )}
      <Problem text={problem} />
    </div>
  );
}

export default function TicketIntakeFields({
  requestType,
  answers,
  validation,
  showAllProblems,
  touched,
  onRequestTypeChange,
  onAnswerChange,
  onAnswerBlur,
  disabled,
}) {
  const questions = questionsFor(requestType);
  const problemFor = (id) =>
    showAllProblems || touched?.[id] ? validation?.problems?.[id] : undefined;

  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <Label htmlFor="intake-request-type">
          What kind of request is this? <span className="text-destructive">*</span>
        </Label>
        <p className="text-xs text-muted-foreground">
          This decides what we ask next. Pick the closest one — nobody will hold you to it.
        </p>
        <Select value={requestType || ""} onValueChange={onRequestTypeChange} disabled={disabled}>
          <SelectTrigger id="intake-request-type">
            <SelectValue placeholder="Choose one to continue" />
          </SelectTrigger>
          <SelectContent>
            {REQUEST_TYPES.map((t) => (
              <SelectItem key={t.value} value={t.value}>
                <span className="flex flex-col items-start">
                  <span>{t.label}</span>
                  <span className="text-xs text-muted-foreground">{t.hint}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {showAllProblems && validation?.requestTypeMissing && <Problem text="Pick what kind of request this is." />}
      </div>

      {questions.length === 0 ? (
        <p className="text-sm text-muted-foreground border border-dashed border-border rounded-md p-4">
          Pick a request type above and a few short questions will appear. They are what lets the
          problem be diagnosed and fixed without a round of follow-up questions first.
        </p>
      ) : (
        <>
          {questions.map((q) => (
            <Question
              key={q.id}
              question={q}
              value={answers?.[q.id]}
              problem={problemFor(q.id)}
              onChange={onAnswerChange}
              onBlur={onAnswerBlur}
              disabled={disabled}
            />
          ))}

          <div
            className={`flex items-start gap-2 rounded-md border p-3 text-sm ${
              validation?.ok
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-amber-200 bg-amber-50 text-amber-800"
            }`}
          >
            {validation?.ok ? (
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            )}
            <div>
              <p className="font-medium">
                {validation?.ok ? "Ready to submit" : validation?.summary}
              </p>
              <p className="text-xs opacity-90">
                {validation?.answeredRequired ?? 0} of {validation?.totalRequired ?? 0} required
                questions answered.
                {validation?.ok
                  ? " This is enough to diagnose and fix without coming back to you first."
                  : " The more of this you fill in, the less likely anyone has to come back and ask."}
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
