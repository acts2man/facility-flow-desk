import React from "react";

/**
 * ErrorBoundary
 *
 * Standard React class component that catches rendering exceptions in its
 * subtree, logs to console.error (so prod observability tools still see
 * the stack), and renders a friendly recovery UI instead of unmounting the
 * whole app into a white screen.
 *
 * Props:
 *   - children: subtree to protect
 *   - onError(error, info): optional callback fired in componentDidCatch
 *   - clearStorageKey: optional localStorage key to remove on catch
 *     (use to evict stale form drafts that caused the crash; prevents the
 *     same bad value from re-poisoning the next mount)
 *   - title, message: optional override for the recovery UI strings
 *
 * Usage:
 *   <ErrorBoundary clearStorageKey={`wizard_draft_${residentId}`}>
 *     <ActivationWizardBody ... />
 *   </ErrorBoundary>
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, componentStack: "" };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    // Log the STACK, not just the error object. A console that collapses the
    // object (or a screenshot of one) otherwise shows a bare message, which is
    // how the Payments crash stayed undiagnosed for two weeks: "Cannot access
    // 'Ce' before initialization" names a minified binding and points at no
    // file. The stack plus the component stack together name the screen and
    // the frame. See docs/PAYMENTS_TDZ_CRASH.md.
    console.error(
      "[ErrorBoundary] caught render error:\n" +
        (error?.stack || `${error?.name || "Error"}: ${error?.message || String(error)}`) +
        "\n\nComponent stack:" +
        (info?.componentStack || "\n  (unavailable)"),
    );
    // Keep the raw pair too, so a devtools session can expand them.
    console.error("[ErrorBoundary] error object:", error, info);

    this.setState({ componentStack: info?.componentStack || "" });

    if (this.props.clearStorageKey) {
      try {
        localStorage.removeItem(this.props.clearStorageKey);
      } catch { /* localStorage may be unavailable */ }
    }
    if (typeof this.props.onError === "function") {
      try { this.props.onError(error, info); } catch { /* swallow */ }
    }
  }

  handleReload = () => {
    if (typeof window !== "undefined") window.location.reload();
  };

  /**
   * Everything a screenshot of the panel should be able to show: what threw,
   * where it threw, and which component was rendering at the time.
   *
   * In a production build the frames are minified — that is expected and still
   * useful: `dist/**` is built with sourcemaps, so a mapped frame resolves to
   * the original file and line, and the component stack names the screen even
   * when the symbol does not.
   */
  detailText() {
    const { error, componentStack } = this.state;
    if (!error && !componentStack) return "";
    const parts = [];
    const head = error?.message ? String(error.message) : String(error ?? "Unknown error");
    parts.push(`${error?.name ? `${error.name}: ` : ""}${head}`);
    if (error?.stack) parts.push("", "Stack:", String(error.stack));
    if (componentStack) parts.push("", "Component stack:", String(componentStack).replace(/^\n/, ""));
    return parts.join("\n");
  }

  handleCopy = () => {
    const text = this.detailText();
    try {
      navigator.clipboard?.writeText(text);
      this.setState({ copied: true });
    } catch {
      /* clipboard unavailable (insecure origin, denied permission) — the text
         is on screen and selectable either way, so this is not worth surfacing */
    }
  };

  render() {
    if (this.state.hasError) {
      const detail = this.detailText();
      const title = this.props.title || "The wizard hit an error.";
      const message =
        this.props.message ||
        (this.props.clearStorageKey
          ? "We've cleared the cached form data so the page can recover. Reload to start over."
          : "Reload the page to recover.");
      return (
        <div className="max-w-xl mx-auto mt-12 p-6 rounded-lg border border-red-200 bg-red-50 text-red-900">
          <h2 className="text-lg font-semibold mb-2">{title}</h2>
          <p className="text-sm mb-4">{message}</p>
          <button
            type="button"
            onClick={this.handleReload}
            className="px-4 py-2 rounded bg-red-600 text-white text-sm font-medium hover:bg-red-700"
          >
            Reload page
          </button>
          {detail && (
            <details className="mt-4 text-xs text-red-700">
              <summary className="cursor-pointer">Technical detail</summary>
              {/* The whole point of this panel is that a SCREENSHOT of it is
                  enough to diagnose the crash — message, stack and the
                  component stack that names the screen. Capped in height so a
                  long stack cannot push the Reload button off the page. */}
              <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-red-100/60 p-2 font-mono leading-relaxed">
                {detail}
              </pre>
              <button
                type="button"
                onClick={this.handleCopy}
                className="mt-2 px-2 py-1 rounded border border-red-300 bg-white text-red-700 hover:bg-red-100"
              >
                {this.state.copied ? "Copied" : "Copy detail"}
              </button>
            </details>
          )}
        </div>
      );
    }
    return this.props.children;
  }
}
