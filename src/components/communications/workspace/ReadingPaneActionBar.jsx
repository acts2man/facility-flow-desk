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
  function makeBtn({ onClick, icon: Icon, label, title }) {
    const enabled = !!onClick && !disabled;
    return (
      <button
        type="button"
        onClick={enabled ? onClick : undefined}
        disabled={!enabled}
        title={title}
        className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-border text-xs font-semibold whitespace-nowrap
          transition-colors duration-150 motion-reduce:transition-none
          ${enabled
            ? "text-foreground cursor-pointer hover:bg-muted/60"
            : "text-muted-foreground/70 cursor-not-allowed"}`}
      >
        <Icon className="w-3.5 h-3.5" /> {label}
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1.5 px-4 py-1.5 border-b border-border bg-card shrink-0">
      {makeBtn({ onClick: onReply,    icon: Reply,    label: "Reply",     title: "Reply" })}
      {makeBtn({ onClick: onReplyAll, icon: ReplyAll, label: "Reply All", title: onReplyAll ? "Reply to everyone" : "Not available for this thread" })}
      {makeBtn({ onClick: onForward,  icon: Forward,  label: "Forward",   title: onForward ? "Forward this message" : "Not available for this thread" })}

      <div className="flex-1" />

      {onToggleContactPanel && (
      <button
        type="button"
        onClick={onToggleContactPanel}
        title={contactPanelOpen ? "Close the details panel on the right side" : "Open the details panel on the right side"}
        aria-pressed={contactPanelOpen}
        className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-border text-xs font-semibold cursor-pointer
          transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/60
          ${contactPanelOpen ? "text-foreground" : "text-muted-foreground"}`}
      >
        {contactPanelOpen
          ? <PanelRightClose className="w-3.5 h-3.5" />
          : <PanelRight className="w-3.5 h-3.5" />}
        {contactPanelOpen ? "Hide right panel" : "Show right panel"}
      </button>
      )}
    </div>
  );
}
