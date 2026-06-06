import React from "react";
import { Reply, ReplyAll, Forward, PanelRight, PanelRightClose } from "lucide-react";

/**
 * Sits between the thread header and the messages scroll area.
 *
 * Reply / Reply All / Forward all open the same pop-out compose window
 * (managed in Communications.jsx). The pop-out applies the correct prefill
 * — see ThreadComposer's actionMode branching.
 *
 * If the parent doesn't pass onReplyAll or onForward (e.g. because the active
 * thread is internal-chat, where those semantics don't apply) those buttons
 * gracefully degrade to disabled stubs.
 */
export default function ReadingPaneActionBar({
  onReply,
  onReplyAll,
  onForward,
  contactPanelOpen,
  onToggleContactPanel,
  disabled = false,
}) {
  const btnBase = {
    display: "inline-flex", alignItems: "center", gap: "0.375rem",
    height: "30px", padding: "0 0.6rem",
    borderRadius: "0.4rem",
    border: "1px solid hsl(var(--border))",
    background: "transparent",
    fontSize: "0.75rem", fontWeight: "600",
    color: "hsl(var(--foreground))",
    cursor: disabled ? "not-allowed" : "pointer",
    transition: "background 120ms ease",
  };

  function makeBtn({ onClick, icon: Icon, label, title }) {
    const enabled = !!onClick && !disabled;
    const style = enabled ? btnBase : { ...btnBase, color: "hsl(var(--muted-foreground)/0.7)", cursor: "not-allowed" };
    return (
      <button
        type="button"
        onClick={enabled ? onClick : undefined}
        disabled={!enabled}
        title={title}
        style={style}
        onMouseEnter={e => { if (enabled) e.currentTarget.style.background = "hsl(var(--muted)/0.6)"; }}
        onMouseLeave={e => { e.currentTarget.style.background = "transparent"; }}
      >
        <Icon style={{ width: "0.875rem", height: "0.875rem" }} /> {label}
      </button>
    );
  }

  return (
    <div style={{
      display: "flex", alignItems: "center", gap: "0.4rem",
      padding: "0.45rem 1rem",
      borderBottom: "1px solid hsl(var(--border))",
      background: "hsl(var(--card))",
      flexShrink: 0,
    }}>
      {makeBtn({ onClick: onReply,    icon: Reply,    label: "Reply",     title: "Reply" })}
      {makeBtn({ onClick: onReplyAll, icon: ReplyAll, label: "Reply All", title: onReplyAll ? "Reply to everyone" : "Not available for this thread" })}
      {makeBtn({ onClick: onForward,  icon: Forward,  label: "Forward",   title: onForward ? "Forward this message" : "Not available for this thread" })}

      <div style={{ flex: 1 }} />

      <button
        type="button"
        onClick={onToggleContactPanel}
        title={contactPanelOpen ? "Hide contact panel" : "Show contact panel"}
        aria-pressed={contactPanelOpen}
        style={{
          ...btnBase,
          color: contactPanelOpen ? "hsl(var(--foreground))" : "hsl(var(--muted-foreground))",
        }}
        onMouseEnter={e => e.currentTarget.style.background = "hsl(var(--muted)/0.6)"}
        onMouseLeave={e => e.currentTarget.style.background = "transparent"}
      >
        {contactPanelOpen
          ? <PanelRightClose style={{ width: "0.875rem", height: "0.875rem" }} />
          : <PanelRight style={{ width: "0.875rem", height: "0.875rem" }} />}
        {contactPanelOpen ? "Hide details" : "Details"}
      </button>
    </div>
  );
}
