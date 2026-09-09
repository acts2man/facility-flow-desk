// ============================================================================
// PayErrorBoundary — the render-crash net around the family-facing pay pages.
//
// Deliberately NOT src/components/ui/ErrorBoundary: the hosted pages import
// nothing from the CRM tree (see the header of PayPage.jsx), and this one adds
// the single thing they need — reporting the crash to pay-portal's
// `client_error` action so a white screen in a payer's browser shows up in
// pay_portal_client_error instead of vanishing. The string the payer sees is
// the generic one below; the exception itself rides in error_code.
// ============================================================================

import React from 'react';
import { reportClientError } from '@/lib/payPortalClient';

export const RENDER_FAILURE_MESSAGE =
  'Something went wrong loading this page. Please reload it, or contact the billing office.';

export default class PayErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error) {
    try {
      console.error('[PayErrorBoundary] render error:', error);
      reportClientError({
        token: this.props.token,
        payableType: this.props.payableType,
        stage: 'render',
        message: RENDER_FAILURE_MESSAGE,
        errorCode: `${error?.name || 'Error'}: ${error?.message || ''}`.slice(0, 200),
      });
    } catch {
      /* never let reporting break the fallback */
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="min-h-screen bg-slate-50 px-4 py-10">
        <div className="mx-auto max-w-md rounded-lg bg-red-50 p-4 ring-1 ring-red-200">
          <p className="text-sm font-semibold text-red-900">This page could not be shown</p>
          <p className="mt-1 text-sm text-red-800">{RENDER_FAILURE_MESSAGE}</p>
        </div>
      </div>
    );
  }
}
