import React from "react";
import { Lock } from "lucide-react";

/** The "Protected" tick box of both email windows. `state` comes from protectedState() (src/lib/secureEmail.js). */
export default function ProtectedEmailToggle({ state, onChange, disabled = false }) {
  if (!state?.visible) return null;
  return (
    <label style={{
      display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.35rem 1rem", flexShrink: 0, flexWrap: "wrap",
      fontSize: "0.75rem", borderBottom: "1px solid hsl(var(--border)/0.6)",
      background: state.on ? "hsl(var(--primary)/0.08)" : "transparent",
      cursor: state.locked || disabled ? "default" : "pointer",
    }}>
      <input
        type="checkbox"
        checked={state.on}
        disabled={state.locked || disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <Lock size={13} aria-hidden="true" />
      <span style={{ fontWeight: 600, color: "hsl(var(--foreground))" }}>Protected</span>
      <span style={{ color: "hsl(var(--muted-foreground))" }}>{state.note}</span>
    </label>
  );
}

/** Shown on a sent or received email that used a protected address. */
export function ProtectedBadge() {
  return (
    <span
      title="This email went through the protected email service."
      className="inline-flex items-center gap-1 shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-foreground"
    >
      <Lock size={11} aria-hidden="true" />
      Protected
    </span>
  );
}
