// The short test, shared by the CRM Trainings page and the emailed-link page. Plain React and inline styles only, so the
// public page keeps its no-CRM-providers isolation. The questions arrive WITHOUT the right answers; grading is in the database.
import React from "react";

export default function QuizForm({ questions, answers, onChange, disabled }) {
  if (!Array.isArray(questions) || questions.length === 0) return null;
  return (
    <div style={{ margin: "12px 0" }}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>Short test</div>
      {questions.map((q, i) => (
        <fieldset key={i} style={{ border: "1px solid #e2e8f0", borderRadius: 6, margin: "0 0 8px", padding: 10 }}>
          <legend style={{ padding: "0 4px", fontSize: 14 }}>{i + 1}. {q.q}</legend>
          {q.options.map((o, k) => (
            <label key={k} style={{ display: "block", padding: "3px 0", fontSize: 14 }}>
              <input type="radio" name={`q${i}`} disabled={disabled} checked={answers[i] === k}
                onChange={() => { const a = [...answers]; a[i] = k; onChange(a); }} /> {o}
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  );
}
