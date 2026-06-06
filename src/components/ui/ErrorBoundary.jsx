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
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    console.error("[ErrorBoundary] caught render error:", error, info);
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

  render() {
    if (this.state.hasError) {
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
          {this.state.error?.message && (
            <details className="mt-4 text-xs text-red-700">
              <summary className="cursor-pointer">Technical detail</summary>
              <pre className="mt-2 whitespace-pre-wrap break-words">{String(this.state.error.message)}</pre>
            </details>
          )}
        </div>
      );
    }
    return this.props.children;
  }
}
