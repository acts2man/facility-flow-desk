import { Badge } from "@/components/ui/badge";
import { Clock, Send, AlertCircle, CheckCircle2, Upload } from "lucide-react";

const DELIVERY_STATUS_CONFIG = {
  not_sent: {
    label: "Not Sent",
    className: "bg-gray-100 text-gray-700 border-gray-200",
    icon: null,
  },
  queued: {
    label: "Scheduled",
    className: "bg-blue-50 text-blue-700 border-blue-200",
    icon: Clock,
  },
  sent: {
    label: "Sent",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
    icon: Send,
  },
  failed: {
    label: "Failed",
    className: "bg-red-50 text-red-700 border-red-200",
    icon: AlertCircle,
  },
  portal_required: {
    label: "Portal Upload Required",
    className: "bg-amber-50 text-amber-700 border-amber-200",
    icon: Upload,
  },
  portal_uploaded: {
    label: "Uploaded",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
    icon: CheckCircle2,
  },
};

export default function DeliveryStatusBadge({ status, errorMessage }) {
  if (!status || !DELIVERY_STATUS_CONFIG[status]) {
    return null;
  }

  const config = DELIVERY_STATUS_CONFIG[status];
  const Icon = config.icon;

  // Extract short reason from error message for display
  let shortReason = null;
  if (status === 'failed' && errorMessage) {
    const msg = errorMessage.replace(/^Delivery (failed|error):\s*/i, '').trim();
    // Match on specific known error patterns — avoid false positives from
    // variable names or internal identifiers that happen to contain keywords
    if (/no delivery email|email not set|invalid email address/i.test(msg)) {
      shortReason = 'Missing email';
    } else if (/pdf generation|generateInvoiceDocument|pdf_base64/i.test(msg)) {
      shortReason = 'PDF error';
    } else if (/pingram|email provider|HTTP 4\d\d|HTTP 5\d\d/i.test(msg)) {
      shortReason = 'Delivery error';
    } else if (/attachment/i.test(msg)) {
      shortReason = 'Attachment error';
    } else if (/no delivery email set|Missing email/i.test(msg)) {
      shortReason = 'Missing email';
    } else {
      shortReason = msg.slice(0, 40) + (msg.length > 40 ? '…' : '');
    }
  }

  return (
    <Badge
      variant="outline"
      className={`text-xs ${config.className} flex items-center gap-1 w-fit`}
      title={status === 'failed' && errorMessage ? errorMessage : undefined}
    >
      {Icon && <Icon className="w-3 h-3" />}
      {config.label}{shortReason ? ` – ${shortReason}` : ''}
    </Badge>
  );
}