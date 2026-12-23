import React from "react";
import { Button } from "@/components/ui/button";

// Phone-only action bar for the overseer forms (Walkthrough today; the Scorecard and the MAR check are meant to
// reuse it). It is pinned ABOVE the mobile bottom tab bar, which is 64px tall plus the home-indicator safe area
// (see MobileBottomTabBar / Layout's mobile shell). The caller renders it only on a phone and adds
// OVERSEER_ACTION_BAR_PAGE_PADDING to its own page so the last item is never hidden behind the bar.

/** Where the bar sits: directly on top of the 64px tab bar. */
export const OVERSEER_ACTION_BAR_BOTTOM = "calc(64px + env(safe-area-inset-bottom))";
/** Extra bottom padding for the page while the bar shows (bar is 48px buttons + 8px top/bottom + border = 65px). */
export const OVERSEER_ACTION_BAR_PAGE_PADDING = "pb-32";

/**
 * @param {object} p
 * @param {() => void} p.onSaveDraft
 * @param {() => void} p.onSubmit
 * @param {boolean} [p.saveDisabled]
 * @param {boolean} [p.submitDisabled]
 * @param {string} [p.saveLabel]
 * @param {string} [p.submitLabel]
 */
export default function OverseerActionBar({
  onSaveDraft, onSubmit, saveDisabled = false, submitDisabled = false, saveLabel = "Save draft", submitLabel = "Submit",
}) {
  return (
    <div
      data-testid="overseer-action-bar"
      className="fixed inset-x-0 z-40 bg-card border-t border-border px-4 py-2 flex gap-3"
      style={{ bottom: OVERSEER_ACTION_BAR_BOTTOM }}
    >
      <Button type="button" variant="outline" className="flex-1 min-h-[48px]" onClick={onSaveDraft} disabled={saveDisabled}>
        {saveLabel}
      </Button>
      <Button type="button" className="flex-1 min-h-[48px]" onClick={onSubmit} disabled={submitDisabled}>
        {submitLabel}
      </Button>
    </div>
  );
}
